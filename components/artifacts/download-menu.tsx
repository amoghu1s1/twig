"use client";

/**
 * The artifact download menu (security review, ported from the
 * jacobderechin fork, 2026-11-08): the SAFE export first — a sandboxed demo
 * viewer / a PNG figure, which keep their protections outside the app — and
 * the raw generated source second, labeled as untrusted code (opened on its
 * own it runs without the app's CSP and iframe sandbox). Inline dropdown
 * (not portaled) so the click-outside dismissal sees the items as inside.
 */

import { useCallback, useRef, useState } from "react";
import { DownloadIcon } from "@/components/icons";
import { usePopoverDismiss } from "@/components/popover-dismiss";

export interface DownloadChoice {
	label: string;
	hint: string;
	testid: string;
	run: () => void | Promise<void>;
}

export function DownloadMenu({
	ariaLabel,
	testid,
	safe,
	source,
}: {
	ariaLabel: string;
	testid: string;
	safe: DownloadChoice;
	source: DownloadChoice;
}) {
	const [open, setOpen] = useState(false);
	const [exportError, setExportError] = useState<string | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	usePopoverDismiss(rootRef, open, close);
	const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
		const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
		if (items.length === 0) return;
		event.preventDefault();
		const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
		let nextIdx = 0;
		if (event.key === "Home") nextIdx = 0;
		else if (event.key === "End") nextIdx = items.length - 1;
		else if (event.key === "ArrowDown") nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length;
		else nextIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
		items[nextIdx]?.focus();
	};
	const item = (choice: DownloadChoice, warn: boolean) => (
		<button
			type="button"
			role="menuitem"
			data-testid={choice.testid}
			onClick={() => {
				close();
				setExportError(null);
				Promise.resolve()
					.then(() => choice.run())
					.catch(() => {
						setExportError("Export failed — try downloading the source file.");
					});
			}}
			className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-accent"
		>
			<span className={warn ? "text-xs font-medium text-destructive" : "text-xs font-medium text-foreground"}>{choice.label}</span>
			<span className="text-[11px] text-muted-foreground">{choice.hint}</span>
		</button>
	);
	return (
		<div ref={rootRef} className="relative">
			<button
				type="button"
				aria-label={ariaLabel}
				aria-haspopup="menu"
				aria-expanded={open}
				title={ariaLabel}
				onClick={() => {
					setExportError(null);
					setOpen((v) => !v);
				}}
				data-testid={testid}
				className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<DownloadIcon className="size-3.5" />
			</button>
			{open && (
				<div
					role="menu"
					data-testid={`${testid}-menu`}
					onKeyDown={onMenuKeyDown}
					className="absolute right-0 top-full z-50 mt-1 flex w-64 flex-col gap-0.5 rounded-xl border border-border bg-card p-1.5 shadow-xl"
				>
					{item(safe, false)}
					{item(source, true)}
				</div>
			)}
			{exportError && (
				<div role="alert" data-testid={`${testid}-error`} className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-destructive/40 bg-card px-2.5 py-1.5 text-[11px] text-destructive shadow-lg">
					{exportError}
				</div>
			)}
		</div>
	);
}
