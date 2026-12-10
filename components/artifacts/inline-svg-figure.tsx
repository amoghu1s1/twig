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
import { DownloadIcon, MaximizeIcon, SlidersHorizontalIcon, WrenchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { blurAfterPointerClick } from "@/components/focus-hygiene";
import { chartSize, useSessionMermaid } from "@/components/session-overlay";
import { SvgImage, svgImageSource } from "@/components/artifacts/svg-image";
import { downloadFile, svgToPng } from "@/components/artifacts/download";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import { FIGURE_STAGE_INK, figureDisplayWidth, prepareSvgFigure, useThemeInk } from "@/components/svg-figure";
import { CopyCorner, CORNER_BUTTON_TOUCH_CLASS } from "@/components/copy-corner";
import { Hint } from "@/components/ui/hint";
import { useAppearance } from "@/components/settings/appearance";
import { ChatActionsContext } from "@/components/chat";

/** All six corner controls share the touch-visible treatment
 *  (CORNER_BUTTON_TOUCH_CLASS from copy-corner): partly visible on touch
 *  viewports, hover-revealed from `sm` up — never a mix of visible/invisible. */
const CORNER_BUTTON_TOUCH = CORNER_BUTTON_TOUCH_CLASS;

/** A short human hint identifying this figure for the teacher, extracted from
 *  the SVG itself: its `<title>` if present, else the first few `<text>`
 *  strings. Collapsed/truncated to ~60 chars, entities decoded, quotes
 *  stripped. Anchors the Fix/Demo escalation prompts so the teacher knows
 *  WHICH figure (not just "the one above") in a long session. Pure. */
export function figureHint(source: string): string | null {
	const decode = (s: string) =>
		s
			.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
			.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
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
	// The svg the browser refused to draw (a new source gets a fresh try).
	const [refused, setRefused] = useState<string | null>(null);
	// Display-only invert (local state): rescues figures with hardcoded
	// light/dark fills that clash with the theme/stage. The backing surface
	// contrasts with the inverted theme ink (white on dark themes, dark on
	// light themes) so currentColor figures never vanish into the backing.
	// Never written back to the stored source.
	const [inverted, setInverted] = useState(false);
	// Inside a button or link (a quiz option), the figure is part of that
	// control: no corner buttons nested in it, a click goes to the control.
	const [inControl, setInControl] = useState(false);
	const svg = useMemo(() => (incomplete || ink === null ? null : prepareSvgFigure(source, ink)), [incomplete, ink, source]);
	const naturalSize = useMemo(() => (svg ? chartSize(svg) : null), [svg]);
	useEffect(() => {
		setInControl(!!holderRef.current?.closest("button, a, [role='button']"));
	}, [svg !== null]);
	// Anchor the escalation prompts to THIS figure (title/first text labels),
	// so a click on an older diagram in a long session still identifies it.
	const hint = useMemo(() => figureHint(source), [source]);

	if (!incomplete && ink !== null && (svg === null || refused === svg)) {
		return (
			<div data-testid="md-svg-source" className={className}>
				<p className="mb-1 text-xs text-muted-foreground">This figure couldn&apos;t be drawn. Its source:</p>
				{renderFallback ? (
					renderFallback(source)
				) : (
					<pre className="overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">{source}</pre>
				)}
			</div>
		);
	}
	const showEscalation = allowEscalation && !!actions;
	const hintSuffix = hint ? ` ("${hint}")` : "";
	const invertBacking = resolvedMode === "light" ? "rounded-lg bg-neutral-950 p-2" : "rounded-lg bg-white p-2";
	return (
		<div data-testid="md-svg" className={cn("group/md relative my-4", className)}>
			<div
				className={cn("mx-auto w-full", inverted && invertBacking)}
				style={naturalSize ? { maxWidth: `${figureDisplayWidth(naturalSize.w)}px` } : undefined}
			>
				<div
					ref={holderRef}
					className="flex w-full justify-center"
					style={inverted ? { filter: "invert(1) hue-rotate(180deg)" } : undefined}
				>
					{svg ? (
						<SvgImage svg={svg} className="block h-auto w-full" onError={() => setRefused(svg)} />
					) : (
						<span aria-busy="true" className="my-4 inline-block size-4 animate-spin rounded-full border border-current border-b-2 text-muted-foreground" />
					)}
				</div>
			</div>
			{svg && showControls && !inControl && (
				<div className="absolute top-0 right-0 flex items-start gap-0.5">
					<CopyCorner getText={() => source} label="Copy figure source" touchVisible />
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
									const staged = prepareSvgFigure(source, FIGURE_STAGE_INK);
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
								const staged = prepareSvgFigure(source, FIGURE_STAGE_INK);
								if (!staged) return;
								void svgToPng(svgImageSource(staged), 2, naturalSize ?? undefined)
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
							<Hint label="Ask teacher to fix figure" side="bottom">
								<button
									type="button"
									aria-label="Ask teacher to fix figure"
									data-testid="md-svg-fix"
									className={CORNER_BUTTON_TOUCH}
									onClick={(e) => {
										blurAfterPointerClick(e);
										actions.sendText(`The inline figure above${hintSuffix} has a visual/geometry issue—please fix it or rebuild it with visual.`);
									}}
								>
									<WrenchIcon className="size-3.5" />
								</button>
							</Hint>
							<Hint label="Explore as interactive demo" side="bottom">
								<button
									type="button"
									aria-label="Explore as interactive demo"
									data-testid="md-svg-demo"
									className={CORNER_BUTTON_TOUCH}
									onClick={(e) => {
										blurAfterPointerClick(e);
										actions.sendText(`Can you build an interactive demo for the inline figure above${hintSuffix} so I can sweep its parameters?`);
									}}
								>
									<SlidersHorizontalIcon className="size-3.5" />
								</button>
							</Hint>
						</>
					)}
				</div>
			)}
		</div>
	);
}
