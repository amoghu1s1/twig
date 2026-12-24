"use client";

/**
 * The hover-reveal corner copy affordance, extracted from md-blocks.tsx so
 * shared components (artifacts/inline-svg-figure.tsx) can use it without a
 * circular import through md-blocks. md-blocks re-exports it for existing
 * importers.
 */

import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { blurAfterPointerClick } from "@/components/focus-hygiene";

/** Clipboard write with a fallback: navigator.clipboard needs the
 *  `clipboard-sanitized-write` permission, which Electron's deny-by-default
 *  handler (electron/main.cjs) must grant from the loopback origin — and
 *  browsers with a stale/absent API reject too. The hidden-textarea
 *  execCommand path is the belt under that: a failed write would otherwise
 *  be a silent no-op, which is exactly what the owner saw. Returns whether
 *  the copy landed (drives the Copied pill). */
async function copyText(text: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		/* fall through to the legacy path */
	}
	try {
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.setAttribute("readonly", "");
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand("copy");
		ta.remove();
		return ok;
	} catch {
		return false;
	}
}

/** Corner-action visibility on touch devices (no hover): partly visible by
 *  default, hover-revealed from `sm` up — the same treatment the figure
 *  corner actions use, so a figure's six controls are uniformly discoverable. */
export const CORNER_BUTTON_TOUCH_CLASS =
	"flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-60 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-within:opacity-100 sm:opacity-0 sm:group-hover/md:opacity-100";

const CORNER_BUTTON_CLASS =
	"flex size-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100";

/** A small muted copy icon for a block's top-right corner. The CONSUMER'S
 *  wrapper carries `group/md relative` (a NAMED group — the message container
 *  is also a `group`, and an unnamed group-hover would light EVERY corner in
 *  the message at once, the all-at-once the owner saw) and positions this
 *  via className; the icon self-hides until hover (opacity-0 →
 *  group-hover/md:opacity-100). Copies getText() on click; the icon flips
 *  to a check for a beat — enough feedback on its own (a "Copied" pill was
 *  tried and removed by owner ask, 2026-09-19). */
export function CopyCorner({
	getText,
	label,
	className,
	touchVisible = false,
}: {
	getText: () => string;
	label: string;
	className?: string;
	/** Stay partly visible on touch-sized viewports (see CORNER_BUTTON_TOUCH_CLASS). */
	touchVisible?: boolean;
}) {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | undefined>(undefined);
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			window.clearTimeout(timerRef.current);
		};
	}, []);
	return (
		<span className={cn("relative inline-flex", className)}>
			<button
				type="button"
				aria-label={label}
				data-testid="md-copy"
				className={touchVisible ? CORNER_BUTTON_TOUCH_CLASS : CORNER_BUTTON_CLASS}
				onClick={(e) => {
					blurAfterPointerClick(e);
					let text: string;
					try {
						text = getText();
					} catch {
						return;
					}
					void copyText(text).then((ok) => {
						if (!ok || !mountedRef.current) return;
						setCopied(true);
						window.clearTimeout(timerRef.current);
						timerRef.current = window.setTimeout(() => {
							if (mountedRef.current) setCopied(false);
						}, 1500);
					});
				}}
			>
				{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
			</button>
		</span>
	);
}
