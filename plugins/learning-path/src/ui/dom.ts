/** Shared DOM helpers, typed RPC bridge, and Twig semantic token metadata. */
import type { PluginFrontendContextV2 } from "learnharness-plugin-api";
import type {
	ErrorCategory,
	NodeType,
	PathNode,
	ProgressionState,
} from "../core/schema.ts";
import type { RpcInput, RpcName, RpcOutput } from "../core/rpc-contract.ts";

export interface HubTarget {
	readonly pathId: string;
	readonly nodeId?: string;
}

let pendingTarget: HubTarget | null = null;
export const requestHubTarget = (target: HubTarget): void => { pendingTarget = target; };
export const peekHubTarget = (): HubTarget | null => pendingTarget;
export const consumeHubTarget = (): HubTarget | null => { const t = pendingTarget; pendingTarget = null; return t; };

export const NODE_TYPE_META: Record<NodeType, { label: string; short: string; colorVar: string }> = {
	holistic: { label: "Holistic", short: "HOL", colorVar: "var(--lh-ink-italic)" },
	concept: { label: "Concept", short: "CON", colorVar: "var(--foreground)" },
	contrast: { label: "Contrast", short: "CTR", colorVar: "var(--lh-warning)" },
	skill: { label: "Skill", short: "SKL", colorVar: "var(--lh-ink-code)" },
	checkpoint: { label: "Checkpoint", short: "CHK", colorVar: "var(--lh-success)" },
	bridge: { label: "Bridge", short: "BRG", colorVar: "var(--lh-error)" },
};

export const PROGRESSION_META: Record<ProgressionState, { label: string; colorVar: string }> = {
	unstarted: { label: "Unstarted", colorVar: "var(--muted-foreground)" },
	in_progress: { label: "In progress", colorVar: "var(--lh-warning)" },
	consolidated: { label: "Consolidated", colorVar: "var(--lh-success)" },
};

export const ERROR_CATEGORY_META: Record<ErrorCategory, string> = {
	misconception: "Misconception",
	discrimination_error: "Discrimination error",
	prerequisite_gap: "Prerequisite gap",
	procedural_slip: "Procedural slip",
	cue_failure: "Cue failure",
};

export const ICONS = {
	path: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="3.5" cy="4" r="1.75"/><circle cx="12.5" cy="4" r="1.75"/><circle cx="8" cy="12" r="1.75"/><path d="M5.25 4h5.5M4.5 5.5 7 10.5M11.5 5.5 9 10.5"/></svg>`,
	back: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 5.5 8 10 12.5"/></svg>`,
	plus: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>`,
	upload: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10.5V3M5 5.5 8 2.5l3 3M2.5 11.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1"/></svg>`,
	trash: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/></svg>`,
	folder: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5a1 1 0 0 1 1-1H6l1.5 1.5h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/></svg>`,
	external: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5h4v4M13.5 2.5 7 9M6.5 4H3.5a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1H11a1 1 0 0 0 1-1v-3"/></svg>`,
	book: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3.2A1.2 1.2 0 0 1 4.2 2H13v11.2H4.2A1.2 1.2 0 0 0 3 14.4V3.2Z"/><path d="M3 12.2h10"/></svg>`,
	note: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.5h6l3 3v8H4z"/><path d="M10 2.5v3h3M6.5 8h4M6.5 10.5h3"/></svg>`,
	spark: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 9.4 6l3.8 1.4-3.8 1.4L8 12.6 6.6 8.8 2.8 7.4 6.6 6Z"/></svg>`,
	close: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
} as const;

export function el<K extends keyof HTMLElementTagNameMap>(
	doc: Document,
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = doc.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

export function iconSpan(doc: Document, svgMarkup: string, className = "lp-icon"): HTMLSpanElement {
	const span = el(doc, "span", className);
	span.setAttribute("aria-hidden", "true");
	span.innerHTML = svgMarkup;
	return span;
}

export function btn(
	doc: Document,
	label: string,
	onClick: () => void,
	opts: { variant?: "primary" | "outline" | "ghost" | "danger"; size?: "xs" | "sm"; icon?: string; title?: string; disabled?: boolean; className?: string } = {},
): HTMLButtonElement {
	const cls = ["lp-btn", `lp-btn-${opts.variant ?? "outline"}`, opts.size ? `lp-btn-${opts.size}` : "", opts.className ?? ""].filter(Boolean).join(" ");
	const b = el(doc, "button", cls);
	b.type = "button";
	if (opts.icon) b.append(iconSpan(doc, opts.icon));
	if (label) b.append(el(doc, "span", "", label));
	if (opts.title) b.title = opts.title;
	if (opts.disabled) b.disabled = true;
	b.addEventListener("click", onClick);
	return b;
}

export function segmentedControl<T extends string>(
	doc: Document,
	ariaLabel: string,
	options: ReadonlyArray<{ value: T; label: string }>,
	current: T,
	onSelect: (value: T) => void,
): HTMLElement {
	const wrap = el(doc, "div", "lp-segmented");
	wrap.setAttribute("role", "group");
	wrap.setAttribute("aria-label", ariaLabel);
	for (const opt of options) {
		const b = el(doc, "button", `lp-seg-btn${opt.value === current ? " is-active" : ""}`, opt.label);
		b.type = "button";
		b.setAttribute("aria-pressed", String(opt.value === current));
		b.addEventListener("click", () => { if (opt.value !== current) onSelect(opt.value); });
		wrap.append(b);
	}
	return wrap;
}

export function chipButton(
	doc: Document,
	label: string,
	active: boolean,
	onClick: () => void,
	count?: number,
): HTMLButtonElement {
	const b = el(doc, "button", `lp-chip${active ? " is-active" : ""}`);
	b.type = "button";
	b.setAttribute("aria-pressed", String(active));
	b.append(el(doc, "span", "", label));
	if (count !== undefined) b.append(el(doc, "span", "lp-chip-count", String(count)));
	b.addEventListener("click", onClick);
	return b;
}

export function pill(doc: Document, text: string, toneClass: string): HTMLSpanElement {
	return el(doc, "span", `lp-pill ${toneClass}`, text);
}

export function nodeStateCounts(nodes: readonly PathNode[]): Record<ProgressionState, number> {
	const counts: Record<ProgressionState, number> = { unstarted: 0, in_progress: 0, consolidated: 0 };
	for (const n of nodes) counts[n.progression]++;
	return counts;
}

export function rpcCall<K extends RpcName>(
	ctx: PluginFrontendContextV2,
	name: K,
	input: RpcInput<K>,
): Promise<RpcOutput<K>> {
	return ctx.call<RpcOutput<K>>(name, input);
}

export function downloadText(doc: Document, filename: string, content: string, mimeType: string): void {
	const blob = new Blob([content], { type: mimeType });
	const url = URL.createObjectURL(blob);
	const a = doc.createElement("a");
	a.href = url;
	a.download = filename;
	a.style.display = "none";
	doc.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function describeError(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}
