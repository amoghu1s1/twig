"use client";
/**
 * Thin settings primitives (settings-app wave): the control kit the
 * settings dialog needs. Sections → groups → rows; everything SSRs clean
 * (render tests pin the sections' markup).
 *
 * The dependency graying (owner, 2026-09-20) follows the graph viewer's
 * render-panel convention: the WHOLE row dims (opacity-40, label and
 * control together) and the control itself locks — the row owns the dim.
 */

import { useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { ChevronDownIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

/** A section block: calm title, optional hint, and measure-capped content. */
export function SettingsSection({
	title,
	hint,
	action,
	children,
	testid,
}: {
	title: string;
	/** One quiet line under the header — only where it earns its place. */
	hint?: string;
	/** Optional right-side header action or breadcrumb. */
	action?: ReactNode;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<section data-testid={testid} className="mx-auto max-w-2xl px-6 py-5">
			<div className="flex items-start justify-between gap-4">
				<div className="min-w-0">
					<h2 className="font-ui text-base font-semibold tracking-tight text-foreground">{title}</h2>
					{hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
				</div>
				{action}
			</div>
			<div className="mt-4 flex flex-col gap-4">{children}</div>
		</section>
	);
}

/** A hairline-bordered tonal card grouping related settings rows. */
export function SettingsCard({
	children,
	className,
	testid,
}: {
	children: React.ReactNode;
	className?: string;
	testid?: string;
}) {
	return (
		<div
			data-testid={testid}
			className={cn(
				"lh-surface-sunken divide-y divide-(--lh-border-subtle) overflow-hidden rounded-lg border border-(--lh-border-subtle) px-3.5",
				className,
			)}
		>
			{children}
		</div>
	);
}

/** A labeled sub-group inside a section. */
export function SettingsGroup({
	label,
	hint,
	action,
	card = false,
	children,
	testid,
}: {
	label: string;
	hint?: string;
	action?: ReactNode;
	/** Wrap children in a subtle hairline-bordered tonal card. */
	card?: boolean;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<div data-testid={testid} className="mt-3 first:mt-0">
			{hint || action ? (
				<div className="mb-2 flex items-baseline justify-between gap-3">
					<div className="min-w-0">
						<p className="font-ui text-xs font-medium text-muted-foreground">{label}</p>
						{hint && <p className="text-xs text-muted-foreground">{hint}</p>}
					</div>
					{action}
				</div>
			) : (
				<p className="mb-2 font-ui text-xs font-medium text-muted-foreground">{label}</p>
			)}
			{card ? <SettingsCard>{children}</SettingsCard> : <div className="flex flex-col gap-2.5">{children}</div>}
		</div>
	);
}

/** One label + one control. Label left (locked to font-ui so reading-prose
 *  overrides never bloat settings chrome), control right. */
export function SettingsRow({
	label,
	hint,
	children,
	testid,
	dimmed,
}: {
	label: string;
	hint?: ReactNode;
	children: React.ReactNode;
	testid?: string;
	/** Dependency graying, graph-view style: the whole row dims when the
	 *  control is inert (parent off, no file yet, …). */
	dimmed?: boolean;
}) {
	return (
		<div data-testid={testid} className={cn("flex items-center justify-between gap-4 py-2", dimmed && "opacity-40")}>
			<span className="min-w-0">
				<span className="block font-ui text-sm font-medium text-foreground">{label}</span>
				{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
			</span>
			{children}
		</div>
	);
}

/** The shared collapsed-menu trigger. */
export function SettingsMenuTrigger({
	value, unavailable, disabled, className, ...props
}: Omit<ComponentPropsWithRef<"button">, "value" | "children"> & {
	value: string;
	unavailable?: boolean;
}) {
	return <button
		type="button"
		{...props}
		disabled={disabled}
		className={cn(
			"flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 font-ui text-xs text-foreground transition-colors",
			disabled || unavailable ? "cursor-not-allowed opacity-50" : "hover:border-muted-foreground/60 hover:bg-accent/40",
			className,
		)}
	>
		<span className="min-w-0 flex-1 truncate">{value}</span>
		<ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
	</button>;
}

/** The on/off switch — a plain button in the switch role. */
export function Toggle({
	checked,
	disabled,
	onChange,
	label,
	discIcon,
	title,
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (next: boolean) => void;
	/** Accessible name for the switch role. */
	label: string;
	/** Optional icon disc (owner round, 2026-10-07): the figure cards' invert
	 *  toggle renders the half-filled contrast circle AS the disc — the icon
	 *  carries the meaning; plain toggles keep the plain disc. */
	discIcon?: ReactNode;
	/** Optional native tooltip on the switch. */
	title?: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			{...(title ? { title } : {})}
			disabled={disabled}
			data-testid={`toggle-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
			onClick={() => onChange(!checked)}
			className={cn(
				"relative h-4.5 w-8 shrink-0 rounded-full border border-border transition-colors",
				// Owner (2026-09-20): on is a gray track with a WHITE disc (a full-white
				// track was too loud); off stays the muted track. Theme wave: the on
				// track is the theme accent (Default's accent IS that gray).
				checked ? "bg-(--lh-accent)" : "bg-muted",
				disabled && "cursor-not-allowed",
			)}
		>
			{discIcon ? (
				// The icon IS the disc: same size, same slide, same state colors —
				// only the knob's face changes (the invert affordance).
				<span
					className={cn(
						"absolute left-0 top-0.5 flex size-3 items-center justify-center rounded-full transition-transform",
						checked ? "translate-x-4 text-background" : "translate-x-0.5 text-muted-foreground",
					)}
				>
					{discIcon}
				</span>
			) : (
				<span
					className={cn(
						"absolute left-0 top-0.5 size-3 rounded-full transition-transform",
						// 2px inset from each inner edge, both states. Checked disc uses
						// --background so contrast clears WCAG 3:1 across all 11 presets.
						checked ? "translate-x-4 bg-background shadow-xs" : "translate-x-0.5 bg-muted-foreground",
					)}
				/>
			)}
		</button>
	);
}

/** A thin select — native element, options as given. */
export function ThinSelect({
	value,
	onChange,
	children,
	ariaLabel,
	testid,
	disabled,
}: {
	value: string;
	onChange: (next: string) => void;
	children: React.ReactNode;
	ariaLabel: string;
	testid?: string;
	disabled?: boolean;
}) {
	return (
		<select
			value={value}
			aria-label={ariaLabel}
			data-testid={testid}
			disabled={disabled}
			onChange={(e) => onChange(e.target.value)}
			className={cn(
				"h-7 max-w-[15rem] rounded-md border border-border bg-background px-2 font-ui text-xs leading-normal text-foreground outline-none transition-colors hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40",
				disabled && "cursor-not-allowed opacity-50",
			)}
		>
			{children}
		</select>
	);
}

/** Shared graph/settings range control; the label and value stay paired. */
export function SettingsSlider({ label, min, max, step, value, display, onChange, disabled, showLabel = true }: {
	label: string;
	min?: number;
	max?: number;
	step?: number;
	value: number;
	display?: string;
	/** SettingsRow supplies the visible label when false. */
	showLabel?: boolean;
	onChange: (value: number) => void;
	disabled?: boolean;
}) {
	return <label className={`flex flex-col gap-1${disabled ? " opacity-40" : ""}`}>
		<span className="flex items-center justify-between text-xs text-muted-foreground">
			{showLabel && label}<span className="font-mono tabular-nums">{display ?? value}</span>
		</span>
		<input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled}
			onChange={(e) => onChange(Number(e.target.value))} className="h-1.5 w-full accent-primary" />
	</label>;
}

/** Internal acknowledgement: false retains a rejected/unsaved draft. */
export type SettingsCommitResult = boolean | Promise<boolean>;

/** A thin hex/text input committing on blur + Enter (settings pace, not
 *  typing pace — every commit is a section PUT). */
export function CommitInput({
	value,
	placeholder,
	onCommit,
	ariaLabel,
	testid,
	type = "text",
	disabled,
	min,
	max,
	step,
	unit,
	className,
}: {
	/** "" = unset (the factory default). Mirrors the STORED record —
	 *  after a clamped/normalized commit this flows back and the field
	 *  snaps to the stored truth. */
	value: string;
	placeholder?: string;
	onCommit: (next: string) => SettingsCommitResult;
	ariaLabel: string;
	testid?: string;
	type?: "text" | "number";
	disabled?: boolean;
	min?: number;
	max?: number;
	step?: number;
	/** Optional compact suffix adornment (e.g. "px", "rem", "tok", "em"). */
	unit?: string;
	className?: string;
}) {
	// Keep the native editing buffer: number inputs can display an incomplete
	// token while exposing value="" and badInput=true. Writing a controlled
	// value back on blur/render would erase text we cannot reconstruct.
	const [initialValue] = useState(value);
	const [, renderAcknowledgement] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const dirty = useRef(false);
	// Escape discards (Twig ruling): blur follows, and the blur handler must
	// not commit the cancelled draft.
	const cancelled = useRef(false);
	const revision = useRef(0);
	const latestCommit = useRef(0);
	const pending = useRef(new Set<number>());
	useLayoutEffect(() => {
		if (!dirty.current && input.current && input.current.value !== value) {
			input.current.value = value;
		}
	});

	const commit = async (element: HTMLInputElement) => {
		if (cancelled.current) {
			cancelled.current = false;
			dirty.current = false;
			element.value = value;
			renderAcknowledgement((n) => n + 1);
			return;
		}
		if (disabled || !dirty.current || element.validity?.badInput) return;
		const version = revision.current;
		if (pending.current.has(version)) return;
		const next = element.value.trim();
		if (next === value && pending.current.size === 0) {
			dirty.current = false;
			renderAcknowledgement((n) => n + 1);
			return;
		}
		const ticket = ++latestCommit.current;
		pending.current.add(version);
		try {
			const accepted = await onCommit(next);
			if (accepted && input.current === element && revision.current === version && latestCommit.current === ticket) {
				dirty.current = false;
				// Reconcile even when normalization accepted the old canonical value.
				renderAcknowledgement((n) => n + 1);
			}
		} catch {
			// Domain adapters own error presentation; a rejected save keeps text.
		} finally {
			pending.current.delete(version);
		}
	};
	const inputEl = (
		<input
			ref={input}
			type={type}
			defaultValue={initialValue}
			placeholder={placeholder}
			aria-label={ariaLabel}
			data-testid={testid}
			disabled={disabled}
			min={min}
			max={max}
			step={step}
			onInput={() => {
				cancelled.current = false;
				dirty.current = true;
				revision.current++;
			}}
			onBlur={(e) => { void commit(e.currentTarget); }}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				if (e.key === "Escape") {
					cancelled.current = true;
					e.preventDefault();
					e.stopPropagation();
					e.currentTarget.blur();
				}
			}}
			className={cn(
				"h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40",
				unit ? "w-24 pr-8" : "w-36",
				className,
			)}
		/>
	);
	if (!unit) return inputEl;
	return (
		<span className="relative inline-flex shrink-0 items-center">
			{inputEl}
			<span aria-hidden="true" className="pointer-events-none absolute right-2 font-ui text-xs text-muted-foreground">
				{unit}
			</span>
		</span>
	);
}