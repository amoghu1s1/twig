"use client";

/**
 * THE shared inline-SVG figure (spec: twig_inline_svg_improvement_spec.md WS1):
 * a hand-drawn ```svg figure in themed ink, at natural width, inert inside
 * SvgImage, with hover corner actions (copy source, full-screen, invert,
 * PNG download, and — chat-context only — escalate to the teacher).
 *
 * Used by md-blocks' SvgFigure (in-message fences, with the streaming
 * `incomplete` seam and the CodeFence source fallback injected) and by the
 * practice check card/dock (which previously rendered a raw, unthemed
 * <SvgImage> that broke on dark themes). Display-only: `prepareSvgFigure`
 * and the invert filter never mutate the stored source; the fallback shows
 * the source untouched when the figure cannot be drawn.
 *
 * Seams that used to be private to md-blocks' SvgFigure:
 * - `incomplete` (streaming fence): spinner, no source leak mid-stream.
 * - `renderFallback`: the caller's source view (md-blocks injects CodeFence;
 *   practice uses a plain <pre>).
 * - `allowEscalation`: Fix/Demo buttons render only when the caller allows
 *   them AND ChatActionsContext is present (real chat surfaces; never the
 *   practice dock, where sendText would no-op behind an active problem).
 * - `inControl` is detected from the DOM: inside a <button>/<a> (quiz
 *   option) every corner action is suppressed and clicks pass to the control.
 */

import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckIcon, DownloadIcon, MaximizeIcon, SlidersHorizontalIcon, WrenchIcon } from "@/components/icons";
import { BrailleSpinner } from "@/components/braille-spinner";
import { cn } from "@/lib/utils";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { chartSize, useSessionMermaid } from "@/components/session-mermaid";
import { SvgImage, svgImageSource } from "@/components/artifacts/svg-image";
import { downloadFile, svgToPng } from "@/components/artifacts/download";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { FIGURE_LIGHT_INK, FIGURE_STAGE_INK, figureDisplayWidth, figureExportSize, prepareSvgFigure, useThemeInk } from "@/components/svg-figure";
import { CopyCorner, CORNER_BUTTON_TOUCH_CLASS } from "@/components/copy-corner";
import { Hint } from "@/components/ui/hint";
import { useAppearance } from "@/components/settings/appearance";
import { ChatActionsContext } from "@/components/chat";
import { useSidePassage } from "@/components/side-chat";
import { SvgEscalationContext, type SvgEscalationState } from "@/components/svg-escalation";

/** All six corner controls share the touch-visible treatment
 *  (CORNER_BUTTON_TOUCH_CLASS from copy-corner): partly visible on touch
 *  viewports, hover-revealed from `sm` up — never a mix of visible/invisible. */
const CORNER_BUTTON_TOUCH = CORNER_BUTTON_TOUCH_CLASS;

const ESCALATION_COOLDOWN_MS = 1500;
const REPAIR_SUCCESS_BADGE_MS = 2000;
const FALLBACK_ESCALATION: SvgEscalationState = {
	canSendText: true,
	hasVisualTool: true,
	hasDemoTool: true,
};

function decodeNumericCodePoint(match: string, raw: string, radix: number): string {
	const cp = Number.parseInt(raw, radix);
	return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
}

/** A short human hint identifying this figure for the teacher, extracted from
 *  the SVG itself: its `<title>` if present, else the first few `<text>`
 *  strings. Collapsed/truncated to ~60 chars, entities decoded, quotes
 *  stripped. Anchors the Fix/Demo escalation prompts so the teacher knows
 *  WHICH figure (not just "the one above") in a long session. Pure. */
export function figureHint(source: string): string | null {
	const decode = (s: string) =>
		s
			.replace(/&#x([0-9a-fA-F]+);/g, (match, hex: string) => decodeNumericCodePoint(match, hex, 16))
			.replace(/&#(\d+);/g, (match, dec: string) => decodeNumericCodePoint(match, dec, 10))
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&quot;/g, '"')
			.replace(/&apos;/g, "'")
			.replace(/&amp;/g, "&");
	const clean = (raw: string) =>
		decode(raw.replace(/<[^>]+>/g, ""))
			.replace(/\s+/g, " ")
			.replace(/["“”]/g, "")
			.trim();
	const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1];
	if (title) {
		const t = clean(title);
		if (t) return t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t;
	}
	const texts: string[] = [];
	for (const m of source.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)) {
		const t = clean(m[1] ?? "");
		if (t) texts.push(t);
		if (texts.length >= 3) break;
	}
	if (!texts.length) return null;
	const joined = texts.join(", ");
	return joined.length > 60 ? `${joined.slice(0, 57).trimEnd()}…` : joined;
}

export function InlineSvgFigure({
	source,
	incomplete = false,
	showControls = true,
	allowEscalation = false,
	renderFallback,
	className,
}: {
	source: string;
	/** A still-streaming fence: show the spinner, never the source. */
	incomplete?: boolean;
	/** Corner actions master switch (inControl still wins). */
	showControls?: boolean;
	/** Fix/Demo escalation buttons, gated again on ChatActionsContext. */
	allowEscalation?: boolean;
	/** Source view for the couldn't-draw fallback; defaults to plain <pre>. */
	renderFallback?: (source: string) => ReactNode;
	className?: string;
}) {
	const holderRef = useRef<HTMLDivElement>(null);
	const ink = useThemeInk(holderRef);
	const { resolvedMode } = useAppearance();
	const overlay = useSessionMermaid();
	const actions = useContext(ChatActionsContext);
	const passage = useSidePassage();
	const escalationCtx = useContext(SvgEscalationContext);
	// Silent in-place repair state: swaps the SVG locally the instant the
	// backend finishes patching the persisted message, then clears once the
	// synced prop catches up.
	const [repairedSource, setRepairedSource] = useState<string | null>(null);
	const [repairStatus, setRepairStatus] = useState<"idle" | "repairing" | "fixed" | "error">("idle");
	const [repairError, setRepairError] = useState<string | null>(null);
	const [repairNeedsSetup, setRepairNeedsSetup] = useState(false);
	const repairAbortRef = useRef<AbortController | null>(null);
	const repairTimerRef = useRef<number | undefined>(undefined);
	useEffect(() => {
		setRepairedSource(null);
	}, [source]);
	const activeSource = repairedSource ?? source;
	// The svg the browser refused to draw (a new source gets a fresh try).
	const [refused, setRefused] = useState<string | null>(null);
	// Display-only invert (local state): rescues figures with hardcoded
	// light/dark fills by flipping the backing surface AND re-preparing ink
	// without a CSS filter (dark theme: bg-white + dark ink rescues #000;
	// light theme: bg-neutral-950 + light ink rescues #fff).
	// Never written back to the stored source.
	const [inverted, setInverted] = useState(false);
	const [sentDemo, setSentDemo] = useState(false);
	const demoTimerRef = useRef<number | undefined>(undefined);
	useEffect(() => () => {
		repairAbortRef.current?.abort();
		window.clearTimeout(repairTimerRef.current);
		window.clearTimeout(demoTimerRef.current);
	}, []);
	// Inside a button or link (a quiz option), the figure is part of that
	// control: no corner buttons nested in it, a click goes to the control.
	const [inControl, setInControl] = useState(false);
	const displayInk = ink === null ? null : inverted ? (resolvedMode === "light" ? FIGURE_LIGHT_INK : FIGURE_STAGE_INK) : ink;
	const svg = useMemo(() => (incomplete || displayInk === null ? null : prepareSvgFigure(activeSource, displayInk)), [incomplete, displayInk, activeSource]);
	const naturalSize = useMemo(() => (svg ? chartSize(svg) : null), [svg]);
	useEffect(() => {
		setInControl(!!holderRef.current?.closest("button, a, [role='button']"));
	}, [svg !== null]);
	// Anchor the demo escalation prompt to THIS figure (title/first text labels),
	// so a click on an older diagram in a long session still identifies it.
	const hint = useMemo(() => figureHint(activeSource), [activeSource]);

	const showEscalation = allowEscalation && !!actions && escalationCtx !== null;
	const escalation = escalationCtx ?? FALLBACK_ESCALATION;
	const demoBlocked = !escalation.canSendText;
	const blockedLabel = escalation.blockedReason ?? "Unavailable right now";
	const passageStreaming = passage !== null && !passage.enabled;
	const fixDisabled = repairStatus === "repairing" || passageStreaming;
	const fixLabel =
		repairStatus === "repairing"
			? "Fixing figure…"
			: repairStatus === "fixed"
				? "Figure fixed"
				: passageStreaming
					? "Wait for this response to finish first"
					: "Fix figure in place";
	const hintSuffix = hint ? ` ("${hint}")` : "";
	const demoPrompt = `Can you build an interactive demo for the inline figure above${hintSuffix} so I can sweep its parameters?`;

	const triggerSilentFix = () => {
		if (!actions?.chatId || fixDisabled) return;
		repairAbortRef.current?.abort();
		const controller = new AbortController();
		repairAbortRef.current = controller;
		window.clearTimeout(repairTimerRef.current);
		setRepairStatus("repairing");
		setRepairError(null);
		setRepairNeedsSetup(false);
		void fetch(`/api/chats/${encodeURIComponent(actions.chatId)}/repair-svg`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				input: {
					source: activeSource,
					...(passage?.messageId ? { messageId: passage.messageId } : {}),
					...(passage?.partId ? { partId: passage.partId } : {}),
				},
			}),
			signal: controller.signal,
		})
			.then(async (res) => {
				const data = (await res.json().catch(() => null)) as
					| { ok?: boolean; svg?: string; error?: string; code?: string }
					| null;
				if (controller.signal.aborted) return;
				if (!res.ok || !data?.ok || typeof data.svg !== "string" || !data.svg.trim()) {
					const needsSetup = data?.code === "models_not_configured" || data?.code === "provider_key_missing";
					setRepairNeedsSetup(needsSetup);
					setRepairError(data?.error || `Could not fix figure (HTTP ${res.status}).`);
					setRepairStatus("error");
					return;
				}
				setRefused(null);
				setRepairedSource(data.svg);
				setRepairStatus("fixed");
				repairTimerRef.current = window.setTimeout(() => {
					setRepairStatus((curr) => (curr === "fixed" ? "idle" : curr));
				}, REPAIR_SUCCESS_BADGE_MS);
			})
			.catch((err) => {
				if (controller.signal.aborted) return;
				setRepairError(err instanceof Error ? err.message : "Could not fix figure.");
				setRepairStatus("error");
			});
	};

	const triggerDemoEscalation = () => {
		if (!actions || demoBlocked || sentDemo) return;
		actions.sendText(demoPrompt);
		setSentDemo(true);
		window.clearTimeout(demoTimerRef.current);
		demoTimerRef.current = window.setTimeout(() => {
			setSentDemo(false);
		}, ESCALATION_COOLDOWN_MS);
	};

	if (!incomplete && ink !== null && (svg === null || refused === svg)) {
		return (
			<div data-testid="md-svg-source" className={className}>
				<div className="mb-1 flex items-center justify-between gap-2">
					<p className="text-xs text-muted-foreground">This figure couldn&apos;t be drawn. Its source:</p>
					{showEscalation && (
						<button
							type="button"
							data-testid="md-svg-fix"
							aria-label={fixLabel}
							disabled={fixDisabled}
							onClick={(e) => {
								blurAfterPointerClick(e);
								triggerSilentFix();
							}}
							className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background/60 px-2 py-0.5 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
						>
							{repairStatus === "repairing" ? (
								<>
									<BrailleSpinner label="Fixing figure" />
									<span>Fixing…</span>
								</>
							) : (
								<>
									<WrenchIcon className="size-3" />
									<span>Fix figure</span>
								</>
							)}
						</button>
					)}
				</div>
				{repairError && (
					<div data-testid="md-svg-repair-error" role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 font-ui text-xs text-foreground">
						<span className="min-w-0 flex-1">{repairError}</span>
						{repairNeedsSetup && actions && (
							<button type="button" onClick={actions.openSetup} className="shrink-0 font-medium underline underline-offset-2">
								Configure models
							</button>
						)}
					</div>
				)}
				{renderFallback ? (
					renderFallback(activeSource)
				) : (
					<pre className="overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">{activeSource}</pre>
				)}
			</div>
		);
	}
	const invertBacking = resolvedMode === "light" ? "rounded-lg bg-neutral-950 p-2" : "rounded-lg bg-white p-2";
	return (
		<div data-testid="md-svg" className={cn("group/md relative my-4", className)}>
			<div
				className={cn("relative mx-auto w-full", inverted && invertBacking)}
				style={naturalSize ? { maxWidth: `${figureDisplayWidth(naturalSize.w)}px` } : undefined}
			>
				<div
					ref={holderRef}
					className={cn(
						"flex w-full justify-center transition-opacity duration-200",
						repairStatus === "repairing" && "opacity-45",
					)}
				>
					{svg ? (
						<SvgImage svg={svg} className="block h-auto w-full" onError={() => setRefused(svg)} />
					) : (
						<div className="my-4 flex justify-center" aria-busy="true">
							<BrailleSpinner label="Rendering figure" className="text-muted-foreground" />
						</div>
					)}
				</div>
				{repairStatus === "repairing" && (
					<div
						data-testid="md-svg-repairing"
						role="status"
						aria-live="polite"
						className="pointer-events-none absolute inset-0 flex items-center justify-center"
					>
						<span className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-background/90 px-3 py-1 font-ui text-xs font-medium text-foreground shadow-sm backdrop-blur-sm">
							<BrailleSpinner label="Fixing figure" />
							<span>Fixing figure…</span>
						</span>
					</div>
				)}
			</div>
			{svg && showControls && !inControl && (
				<div data-testid="md-svg-actions" className="mt-1.5 flex items-center justify-end gap-0.5">
					<CopyCorner getText={() => activeSource} label="Copy figure source" touchVisible />
					{overlay && (
						<Hint label="Open full-screen" side="bottom">
							<button
								type="button"
								aria-label="Expand figure"
								data-testid="md-svg-expand"
								className={CORNER_BUTTON_TOUCH}
								onClick={(e) => {
									blurAfterPointerClick(e);
									// The full-screen stage is white: dark ink there; the
									// invert state rides along like the visual card's.
									const staged = prepareSvgFigure(activeSource, FIGURE_STAGE_INK);
									if (staged) overlay.openFigure(staged, inverted);
								}}
							>
								<MaximizeIcon className="size-3.5" />
							</button>
						</Hint>
					)}
					<Hint label="Invert figure colors" side="bottom">
						<button
							type="button"
							aria-label="Invert figure brightness"
							aria-pressed={inverted}
							data-testid="md-svg-invert"
							className={CORNER_BUTTON_TOUCH}
							onClick={(e) => {
								blurAfterPointerClick(e);
								setInverted((v) => !v);
							}}
						>
							<InvertDiscIcon className="size-3.5" />
						</button>
					</Hint>
					<Hint label="Download as PNG" side="bottom">
						<button
							type="button"
							aria-label="Download figure as PNG"
							data-testid="md-svg-download"
							className={CORNER_BUTTON_TOUCH}
							onClick={(e) => {
								blurAfterPointerClick(e);
								// Export on the white stage ink so the PNG reads the same
								// in every theme; svgImageSource applies the same
								// display-only repairs SvgImage uses (xmlns/bare &).
								const staged = prepareSvgFigure(activeSource, FIGURE_STAGE_INK);
								if (!staged) return;
								void svgToPng(svgImageSource(staged), 2, figureExportSize(naturalSize))
									.then((blob) => downloadFile("figure.png", blob, "image/png"))
									.catch(() => {
										/* rasterizing failed; the figure still readable inline */
									});
							}}
						>
							<DownloadIcon className="size-3.5" />
						</button>
					</Hint>
					{showEscalation && (
						<>
							<Hint label={fixLabel} side="bottom">
								<button
									type="button"
									aria-label={fixLabel}
									data-testid="md-svg-fix"
									disabled={fixDisabled}
									className={cn(CORNER_BUTTON_TOUCH, "disabled:cursor-not-allowed disabled:opacity-40")}
									onClick={(e) => {
										blurAfterPointerClick(e);
										triggerSilentFix();
									}}
								>
									{repairStatus === "repairing" ? (
										<BrailleSpinner label="Fixing figure" className="text-foreground" />
									) : repairStatus === "fixed" ? (
										<CheckIcon className="size-3.5" />
									) : (
										<WrenchIcon className="size-3.5" />
									)}
								</button>
							</Hint>
							{escalation.hasDemoTool && (
								<Hint label={demoBlocked ? blockedLabel : sentDemo ? "Sent to teacher" : "Explore as interactive demo"} side="bottom">
									<button
										type="button"
										aria-label="Explore as interactive demo"
										data-testid="md-svg-demo"
										disabled={demoBlocked || sentDemo}
										className={cn(CORNER_BUTTON_TOUCH, "disabled:cursor-not-allowed disabled:opacity-40")}
										onClick={(e) => {
											blurAfterPointerClick(e);
											triggerDemoEscalation();
										}}
									>
										{sentDemo ? <CheckIcon className="size-3.5" /> : <SlidersHorizontalIcon className="size-3.5" />}
									</button>
								</Hint>
							)}
						</>
					)}
				</div>
			)}
			{repairError && (
				<div
					data-testid="md-svg-repair-error"
					role="alert"
					className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 font-ui text-xs text-foreground"
				>
					<span className="min-w-0 flex-1">{repairError}</span>
					<div className="flex shrink-0 items-center gap-2">
						{repairNeedsSetup && actions && (
							<button type="button" onClick={actions.openSetup} className="font-medium underline underline-offset-2">
								Configure models
							</button>
						)}
						<button
							type="button"
							aria-label="Dismiss figure repair error"
							onClick={() => {
								setRepairError(null);
								setRepairNeedsSetup(false);
								setRepairStatus("idle");
							}}
							className="text-muted-foreground hover:text-foreground"
						>
							Dismiss
						</button>
					</div>
				</div>
			)}
		</div>
	);
}
