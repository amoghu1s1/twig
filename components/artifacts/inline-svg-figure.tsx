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
import { CopyCorner } from "@/components/copy-corner";
import { Hint } from "@/components/ui/hint";
import { ChatActionsContext } from "@/components/chat";

const CORNER_BUTTON =
	"flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100";
/** Newer actions stay partly visible on touch (no hover): spec WS4. */
const CORNER_BUTTON_TOUCH =
	"flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-60 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-within:opacity-100 sm:opacity-0 sm:group-hover/md:opacity-100";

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
	const overlay = useSessionMermaid();
	const actions = useContext(ChatActionsContext);
	// The svg the browser refused to draw (a new source gets a fresh try).
	const [refused, setRefused] = useState<string | null>(null);
	// Display-only invert (local state): rescues figures with hardcoded
	// light/dark fills that clash with the theme/stage. Same filter the
	// visual card rides; never written back to the stored source.
	const [inverted, setInverted] = useState(false);
	// Inside a button or link (a quiz option), the figure is part of that
	// control: no corner buttons nested in it, a click goes to the control.
	const [inControl, setInControl] = useState(false);
	useEffect(() => {
		setInControl(!!holderRef.current?.closest("button, a, [role='button']"));
	}, []);
	const svg = useMemo(() => (incomplete || ink === null ? null : prepareSvgFigure(source, ink)), [incomplete, ink, source]);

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
	return (
		<div data-testid="md-svg" className={cn("group/md relative my-4", className)}>
			<div
				ref={holderRef}
				className="mx-auto flex w-full justify-center"
				style={{
					...(svg ? { maxWidth: `${figureDisplayWidth(chartSize(svg).w)}px` } : undefined),
					...(inverted ? { filter: "invert(1) hue-rotate(180deg)" } : undefined),
				}}
			>
				{svg ? (
					<SvgImage svg={svg} className="block h-auto w-full" onError={() => setRefused(svg)} />
				) : (
					<span aria-busy="true" className="my-4 inline-block size-4 animate-spin rounded-full border border-current border-b-2 text-muted-foreground" />
				)}
			</div>
			{svg && showControls && !inControl && (
				<div className="absolute top-0 right-0 flex items-start gap-0.5">
					<CopyCorner getText={() => source} label="Copy figure source" />
					{overlay && (
						<Hint label="Open full-screen" side="bottom">
							<button
								type="button"
								aria-label="Expand figure"
								data-testid="md-svg-expand"
								className={CORNER_BUTTON}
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
								void svgToPng(svgImageSource(staged))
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
										actions.sendText("The inline figure above has a visual/geometry issue—please fix it or rebuild it with visual.");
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
										actions.sendText("Can you build an interactive demo for the inline figure above so I can sweep its parameters?");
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
