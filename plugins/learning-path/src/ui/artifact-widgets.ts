/**
 * Interactive In-Session Generative Artifact Widgets for Learning Paths v2.
 * Pure DOM + Twig CSS design tokens (.lp-widget-*), zero external runtime deps.
 * Registers 5 structured artifact types for both Teaching (Question) and Practice (Problem).
 */

import {
	ARTIFACT_PROBLEM_DEFINITIONS,
	ARTIFACT_QUESTION_DEFINITIONS,
	ARTIFACT_WIDGET_IDS,
	WIDGET_SPECS,
	type ArtifactWidgetId,
} from "../core/artifact-definitions.ts";
import {
	createMicroCodeEditor,
	renderMicroCodeRunOutput,
	runMicroCodeViaPlugin,
	type MicroCodeEditorHandle,
} from "./micro-code-editor.ts";
export { ARTIFACT_PROBLEM_DEFINITIONS, ARTIFACT_QUESTION_DEFINITIONS, ARTIFACT_WIDGET_IDS, WIDGET_SPECS, type ArtifactWidgetId };
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type WidgetAnswerState = { status: "empty" } | { status: "unready" | "ready"; value: JsonValue };
export type WidgetEditorKey = "Tab" | "Enter" | "Shift+Enter" | "Escape";
export interface ArtifactSavePayload { artifactType: ArtifactWidgetId; title: string; markdown: string; chatId?: string; itemId?: string }
export interface RegisterArtifactWidgetsOptions {
	onSaveArtifact?: (payload: ArtifactSavePayload) => boolean | void | Promise<boolean | void>;
	isLinkedSession?: (chatId: string) => boolean;
	autoSaveOnSubmit?: boolean;
}
export interface RelationalMapEdge { from: string; relation: string; to: string }
export interface RelationalMapValue { nodes: string[]; edges: RelationalMapEdge[]; mermaid: string; markdown: string }
export interface ContrastRow { dimension: string; a: string; b: string }
export type EncodingContrastValue =
	| { mode: "contrast_matrix"; conceptA: string; conceptB: string; rows: ContrastRow[]; markdown: string }
	| { mode: "blank_page"; explanation: string; hintsHidden: boolean; markdown: string };
export interface DerivationStep { claim: string; justification: string }
export interface DerivationTraceValue { steps: DerivationStep[]; markdown: string }
export interface RetrievalCueCard { prompt: string; recall: string; trap: string }
export interface RetrievalCueValue { cards: RetrievalCueCard[]; markdown: string }
export interface MicroCodeCase { input: string; expected: string }
export interface MicroCodeValue { language: string; code: string; cases: MicroCodeCase[]; markdown: string }
export type ArtifactValue = RelationalMapValue | EncodingContrastValue | DerivationTraceValue | RetrievalCueValue | MicroCodeValue;

export interface WidgetMountContext {
	readonly input: { payload: JsonValue; question?: string; statement?: string };
	readonly chatId: string;
	readonly questionId?: string;
	readonly problemId?: string;
	readonly contractVersion: number;
	readonly signal: AbortSignal;
}
export interface WidgetQuestionEditorHandle {
	update(props: { answer: WidgetAnswerState; active: boolean }): void;
	focus(): void;
	handleKeyDown?(key: WidgetEditorKey): "handled" | "pass";
	dispose(): void;
}
export interface WidgetProblemEditorHandle {
	update(props: { submission: WidgetAnswerState; active: boolean }): void;
	focus(): void;
	handleKeyDown?(key: WidgetEditorKey): "handled" | "pass";
	dispose(): void;
}
export interface WidgetQuestionRenderer {
	id: string;
	supportedContractVersions: number[];
	mountAnswerEditor(container: HTMLElement, context: WidgetMountContext & { readonly active: boolean; readonly answer: WidgetAnswerState; onChange(answer: WidgetAnswerState): void }): WidgetQuestionEditorHandle;
	mountAnswered(container: HTMLElement, context: WidgetMountContext & { readonly answer: JsonValue; readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement }): () => void;
}
export interface WidgetProblemRenderer {
	id: string;
	supportedContractVersions: number[];
	mountSubmissionEditor(container: HTMLElement, context: WidgetMountContext & { readonly active: boolean; readonly submission: WidgetAnswerState; onChange(submission: WidgetAnswerState): void }): WidgetProblemEditorHandle;
	mountSubmitted(container: HTMLElement, context: WidgetMountContext & { readonly submission: JsonValue; readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement }): () => void;
}
export interface ArtifactWidgetRegistrationContext {
	registerQuestionType?(definition: any): () => void;
	registerProblemType?(definition: any): () => void;
	registerQuestionRenderer?(renderer: any): () => void;
	registerProblemRenderer?(renderer: any): () => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, fb = ""): string => (typeof v === "string" ? v : fb);
const arr = (a: unknown, b?: unknown, fb: unknown[] = []): unknown[] => (Array.isArray(a) && a.length ? a : Array.isArray(b) && b.length ? b : fb);
const escCell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
const escMermaid = (s: string): string => s.replace(/"/g, "'").replace(/\|/g, "/").replace(/\r?\n/g, " ").trim();

export function buildRelationalMermaid(nodes: readonly string[], edges: readonly RelationalMapEdge[]): string {
	const uniq = [...new Set(nodes.map(n => n.trim()).filter(Boolean))];
	const idOf = new Map<string, string>(uniq.map((n, i) => [n, `N${i}`]));
	for (const e of edges) for (const end of [e.from.trim(), e.to.trim()]) if (end && !idOf.has(end)) { idOf.set(end, `N${idOf.size}`); uniq.push(end); }
	const lines = ["flowchart LR", ...uniq.map(n => `  ${idOf.get(n)}["${escMermaid(n)}"]`)];
	for (const e of edges) {
		const f = idOf.get(e.from.trim()), t = idOf.get(e.to.trim()), rel = escMermaid(e.relation);
		if (f && t) lines.push(rel ? `  ${f} -->|${rel}| ${t}` : `  ${f} --> ${t}`);
	}
	return lines.join("\n");
}

export function serializeArtifact(typeId: ArtifactWidgetId, value: ArtifactValue, payload?: JsonValue): { title: string; markdown: string; mermaid?: string } {
	const title = str(rec(payload).title).trim() || WIDGET_SPECS[typeId].label;
	if (typeId === "lp_relational_map") {
		const v = value as RelationalMapValue, mermaid = buildRelationalMermaid(v.nodes, v.edges);
		const nodes = v.nodes.map(n => n.trim()).filter(Boolean), edges = v.edges.filter(e => e.from.trim() && e.to.trim());
		const parts = [`## ${title}`, "", "```mermaid", mermaid, "```"];
		if (nodes.length) parts.push("", `**Concepts:** ${nodes.join(", ")}`);
		if (edges.length) parts.push("", "### Relationships", ...edges.map(e => `- **${e.from.trim()}** — *${e.relation.trim() || "relates to"}* → **${e.to.trim()}**`));
		return { title, mermaid, markdown: parts.join("\n") };
	}
	if (typeId === "lp_encoding_contrast") {
		const v = value as EncodingContrastValue;
		if (v.mode === "blank_page") return { title, markdown: `## ${title}\n\n${v.explanation.trim()}` };
		const rows = v.rows.filter(r => r.dimension.trim() || r.a.trim() || r.b.trim());
		return { title, markdown: [`## ${title}`, "", `| Dimension | ${escCell(v.conceptA || "Concept A")} | ${escCell(v.conceptB || "Concept B")} |`, "| --- | --- | --- |", ...rows.map(r => `| ${escCell(r.dimension)} | ${escCell(r.a)} | ${escCell(r.b)} |`)].join("\n") };
	}
	if (typeId === "lp_derivation_trace") {
		const rows = (value as DerivationTraceValue).steps.filter(s => s.claim.trim() || s.justification.trim());
		return { title, markdown: [`## ${title}`, "", "| # | Claim / Step | Justification / Rule |", "| --- | --- | --- |", ...rows.map((s, i) => `| ${i + 1} | ${escCell(s.claim)} | ${escCell(s.justification)} |`)].join("\n") };
	}
	if (typeId === "lp_retrieval_cue") {
		const cards = (value as RetrievalCueValue).cards.filter(c => c.prompt.trim() || c.recall.trim() || c.trap.trim());
		return { title, markdown: [`## ${title}`, ...cards.map((c, i) => [`### Cue ${i + 1}`, `- **Prompt / Trigger:** ${c.prompt.trim()}`, `- **Target Recall:** ${c.recall.trim()}`, ...(c.trap.trim() ? [`- **Boundary / Trap:** ${c.trap.trim()}`] : [])].join("\n"))].join("\n\n") };
	}
	const v = value as MicroCodeValue, cases = v.cases.filter(c => c.input.trim() || c.expected.trim());
	const lines = [`## ${title}`, "", "```" + (v.language.trim() || "text"), v.code.replace(/\r\n?/g, "\n"), "```"];
	if (cases.length) lines.push("", "### Edge-Case Checks", "| Input | Expected |", "| --- | --- |", ...cases.map(c => `| ${escCell(c.input)} | ${escCell(c.expected)} |`));
	return { title, markdown: lines.join("\n") };
}

function finalizeValue(typeId: ArtifactWidgetId, raw: ArtifactValue, payload?: JsonValue): ArtifactValue {
	const ser = serializeArtifact(typeId, raw, payload);
	if (typeId === "lp_relational_map") { const v = raw as RelationalMapValue; return { nodes: v.nodes.map(String), edges: v.edges.map(e => ({ from: String(e.from), relation: String(e.relation), to: String(e.to) })), mermaid: ser.mermaid ?? "", markdown: ser.markdown }; }
	if (typeId === "lp_encoding_contrast") { const v = raw as EncodingContrastValue; return v.mode === "blank_page" ? { mode: "blank_page", explanation: String(v.explanation), hintsHidden: Boolean(v.hintsHidden), markdown: ser.markdown } : { mode: "contrast_matrix", conceptA: String(v.conceptA), conceptB: String(v.conceptB), rows: v.rows.map(r => ({ dimension: String(r.dimension), a: String(r.a), b: String(r.b) })), markdown: ser.markdown }; }
	if (typeId === "lp_derivation_trace") return { steps: (raw as DerivationTraceValue).steps.map(s => ({ claim: String(s.claim), justification: String(s.justification) })), markdown: ser.markdown };
	if (typeId === "lp_retrieval_cue") return { cards: (raw as RetrievalCueValue).cards.map(c => ({ prompt: String(c.prompt), recall: String(c.recall), trap: String(c.trap) })), markdown: ser.markdown };
	const v = raw as MicroCodeValue; return { language: String(v.language), code: String(v.code), cases: v.cases.map(c => ({ input: String(c.input), expected: String(c.expected) })), markdown: ser.markdown };
}

function normalizeValue(typeId: ArtifactWidgetId, state: WidgetAnswerState | JsonValue, payload?: JsonValue): ArtifactValue {
	const p = rec(payload);
	const raw = state && typeof state === "object" && !Array.isArray(state) && "status" in state
		? (state.status === "empty" || !("value" in state) ? null : rec(state.value)) : (state && typeof state === "object" && !Array.isArray(state) ? rec(state) : null);
	if (typeId === "lp_relational_map") {
		const nodes = (Array.isArray(raw?.nodes) ? raw.nodes : Array.isArray(p.seedNodes) ? p.seedNodes : []).map(x => str(x));
		const edges = (Array.isArray(raw?.edges) ? raw.edges : Array.isArray(p.seedEdges) ? p.seedEdges : []).map(e => { const o = rec(e); return { from: str(o.from), relation: str(o.relation), to: str(o.to) }; });
		return finalizeValue(typeId, { nodes, edges, mermaid: "", markdown: "" }, payload);
	}
	if (typeId === "lp_encoding_contrast") {
		const mode = raw?.mode === "blank_page" || (!raw?.mode && p.mode === "blank_page") ? "blank_page" : "contrast_matrix";
		if (mode === "blank_page") return finalizeValue(typeId, { mode, explanation: str(raw?.explanation), hintsHidden: Boolean(raw?.hintsHidden), markdown: "" }, payload);
		const rows = Array.isArray(raw?.rows) && raw.rows.length ? raw.rows.map(r => { const o = rec(r); return { dimension: str(o.dimension), a: str(o.a), b: str(o.b) }; })
			: Array.isArray(p.seedDimensions) && p.seedDimensions.length ? p.seedDimensions.map(d => ({ dimension: str(d), a: "", b: "" })) : [{ dimension: "", a: "", b: "" }];
		return finalizeValue(typeId, { mode, conceptA: str(raw?.conceptA, str(p.conceptA, "Concept A")), conceptB: str(raw?.conceptB, str(p.conceptB, "Concept B")), rows, markdown: "" }, payload);
	}
	if (typeId === "lp_derivation_trace") return finalizeValue(typeId, { steps: arr(raw?.steps, p.seedSteps, [{ claim: "", justification: "" }]).map(s => { const o = rec(s); return { claim: str(o.claim), justification: str(o.justification) }; }), markdown: "" }, payload);
	if (typeId === "lp_retrieval_cue") return finalizeValue(typeId, { cards: arr(raw?.cards, p.seedCards, [{ prompt: "", recall: "", trap: "" }]).map(c => { const o = rec(c); return { prompt: str(o.prompt), recall: str(o.recall), trap: str(o.trap) }; }), markdown: "" }, payload);
	const cases = (Array.isArray(raw?.cases) ? raw.cases : Array.isArray(p.seedCases) ? p.seedCases : [{ input: "", expected: "" }]).map(c => { const o = rec(c); return { input: str(o.input), expected: str(o.expected) }; });
	return finalizeValue(typeId, { language: str(raw?.language, str(p.language, "typescript")), code: raw && "code" in raw ? str(raw.code) : str(p.starterCode), cases, markdown: "" }, payload);
}

export function isArtifactReady(typeId: ArtifactWidgetId, value: ArtifactValue): boolean {
	if (typeId === "lp_relational_map") { const v = value as RelationalMapValue; return v.nodes.some(n => n.trim().length > 0) && v.edges.some(e => e.from.trim() && e.relation.trim() && e.to.trim()); }
	if (typeId === "lp_encoding_contrast") { const v = value as EncodingContrastValue; return v.mode === "blank_page" ? v.explanation.trim().length > 0 : v.rows.some(r => r.dimension.trim().length > 0 && (r.a.trim().length > 0 || r.b.trim().length > 0)); }
	if (typeId === "lp_derivation_trace") return (value as DerivationTraceValue).steps.some(s => s.claim.trim().length > 0 && s.justification.trim().length > 0);
	if (typeId === "lp_retrieval_cue") return (value as RetrievalCueValue).cards.some(c => c.prompt.trim().length > 0 && c.recall.trim().length > 0);
	return (value as MicroCodeValue).code.trim().length > 0;
}

let svgMarkerSeq = 0;
const svgEl = <K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number>, text?: string): SVGElementTagNameMap[K] => {
	const node = doc.createElementNS(SVG_NS, tag);
	for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
	if (text !== undefined) node.textContent = text;
	return node;
};

export function renderRelationalMapSvg(doc: Document, nodesInput: readonly string[], edgesInput: readonly RelationalMapEdge[]): SVGSVGElement {
	const svg = svgEl(doc, "svg", { class: "lp-widget-svg", role: "img", "aria-label": "Relational map diagram preview", style: "display:block;width:100%;height:auto;border-radius:8px;background:var(--lh-surface-sunken);border:1px solid var(--lh-border-subtle);" });
	const nodes = [...new Set(nodesInput.map(n => n.trim()).filter(Boolean))];
	for (const e of edgesInput) for (const end of [e.from.trim(), e.to.trim()]) if (end && !nodes.includes(end)) nodes.push(end);
	if (!nodes.length) {
		svg.setAttribute("viewBox", "0 0 480 120");
		svg.append(svgEl(doc, "text", { x: 240, y: 64, "text-anchor": "middle", fill: "var(--muted-foreground)", "font-size": 12 }, "Add concepts and directed links to preview the relational map"));
		return svg;
	}
	const validEdges = edgesInput.filter(e => e.from.trim() && e.to.trim()), boxW = 128, boxH = 34;
	const indeg = new Map(nodes.map(n => [n, 0])), adj = new Map<string, string[]>(nodes.map(n => [n, []]));
	for (const e of validEdges) { const f = e.from.trim(), t = e.to.trim(); if (f !== t) { adj.get(f)?.push(t); indeg.set(t, (indeg.get(t) ?? 0) + 1); } }
	const roots = nodes.filter(n => (indeg.get(n) ?? 0) === 0), pos = new Map<string, { x: number; y: number }>();
	let width = 480, height = 200;
	if (validEdges.length > 0 && roots.length > 0 && nodes.length > 1) {
		const layer = new Map(roots.map(r => [r, 0])), q = [...roots], cols = new Map<number, string[]>();
		for (let i = 0; i < q.length; i++) {
			const cur = q[i]!, nl = Math.min(nodes.length - 1, (layer.get(cur) ?? 0) + 1);
			for (const nxt of adj.get(cur) ?? []) if ((layer.get(nxt) ?? -1) < nl) { layer.set(nxt, nl); q.push(nxt); }
		}
		const maxL = Math.max(0, ...layer.values());
		for (const n of nodes) { const l = layer.get(n) ?? maxL + 1; (cols.get(l) ?? cols.set(l, []).get(l)!).push(n); }
		const keys = [...cols.keys()].sort((a, b) => a - b);
		width = Math.max(480, keys.length * 188 + 48); height = Math.max(176, Math.max(1, ...[...cols.values()].map(c => c.length)) * 76 + 48);
		keys.forEach((k, ci) => cols.get(k)!.forEach((n, ri, l) => pos.set(n, { x: 96 + ci * 184, y: Math.round((height / (l.length + 1)) * (ri + 1)) })));
	} else {
		const r = nodes.length === 1 ? 0 : Math.max(76, Math.min(136, nodes.length * 24));
		width = Math.max(480, r * 2 + boxW + 64); height = Math.max(200, r * 2 + boxH + 64);
		nodes.forEach((n, i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / nodes.length; pos.set(n, { x: Math.round(width / 2 + r * Math.cos(a)), y: Math.round(height / 2 + r * Math.sin(a)) }); });
	}
	svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
	const markerId = `lp-arrow-${++svgMarkerSeq}`, defs = svgEl(doc, "defs", {});
	const marker = svgEl(doc, "marker", { id: markerId, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto-start-reverse" });
	marker.append(svgEl(doc, "path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "var(--lh-accent)" }));
	defs.append(marker); svg.append(defs);
	for (const e of validEdges) {
		const a = pos.get(e.from.trim()), b = pos.get(e.to.trim());
		if (!a || !b) continue;
		let mx = a.x, my = a.y - boxH / 2 - 14;
		if (e.from.trim() === e.to.trim()) {
			svg.append(svgEl(doc, "path", { d: `M ${a.x - 16} ${a.y - boxH / 2} C ${a.x - 32} ${a.y - boxH - 18}, ${a.x + 32} ${a.y - boxH - 18}, ${a.x + 16} ${a.y - boxH / 2}`, fill: "none", stroke: "var(--border)", "stroke-width": 1.5, "marker-end": `url(#${markerId})` }));
		} else {
			const dx = b.x - a.x, dy = b.y - a.y, s = Math.max(Math.abs(dx) / (boxW / 2 + 4), Math.abs(dy) / (boxH / 2 + 4), 1);
			const x1 = Math.round(a.x + dx / s), y1 = Math.round(a.y + dy / s), x2 = Math.round(b.x - dx / s), y2 = Math.round(b.y - dy / s);
			svg.append(svgEl(doc, "line", { x1, y1, x2, y2, stroke: "var(--border)", "stroke-width": 1.5, "marker-end": `url(#${markerId})` }));
			mx = Math.round((x1 + x2) / 2); my = Math.round((y1 + y2) / 2);
		}
		const rel = e.relation.trim();
		if (rel) {
			const lbl = rel.length > 22 ? `${rel.slice(0, 21)}…` : rel, pw = Math.max(36, lbl.length * 6.5 + 12);
			svg.append(svgEl(doc, "rect", { x: mx - pw / 2, y: my - 9, width: pw, height: 18, rx: 4, fill: "var(--card)", stroke: "var(--lh-border-subtle)" }), svgEl(doc, "text", { x: mx, y: my + 3.5, "text-anchor": "middle", fill: "var(--muted-foreground)", "font-size": 11 }, lbl));
		}
	}
	for (const n of nodes) {
		const p = pos.get(n)!, g = svgEl(doc, "g", { "data-node": n });
		g.append(svgEl(doc, "rect", { x: p.x - boxW / 2, y: p.y - boxH / 2, width: boxW, height: boxH, rx: 8, fill: "var(--card)", stroke: "var(--lh-accent)", "stroke-width": 1.5 }), svgEl(doc, "text", { x: p.x, y: p.y + 4, "text-anchor": "middle", fill: "var(--foreground)", "font-size": 12, "font-weight": 500 }, n.length > 18 ? `${n.slice(0, 17)}…` : n));
		svg.append(g);
	}
	return svg;
}

const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls: string, attrs?: Record<string, string>, text?: string): HTMLElementTagNameMap[K] => {
	const node = doc.createElement(tag);
	if (cls) node.className = cls;
	if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
	if (text !== undefined) node.textContent = text;
	return node;
};
const S = {
	frame: "display:flex;flex-direction:column;gap:12px;padding:12px;border-radius:16px;border:1px solid var(--lh-border-subtle);background:var(--card);color:var(--foreground);font-family:var(--font-ui);",
	well: "display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:8px;border:1px solid var(--lh-border-subtle);background:var(--lh-surface-sunken);",
	input: "width:100%;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--foreground);font-family:inherit;font-size:12.5px;",
	mono: "width:100%;min-height:112px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--lh-surface-sunken);color:var(--foreground);font-family:var(--font-mono);font-size:12.5px;line-height:1.5;",
	btn: "padding:4px 8px;border-radius:4px;border:1px solid var(--border);background:var(--card);color:var(--foreground);font-size:11px;cursor:pointer;",
	muted: "color:var(--muted-foreground);font-size:11px;margin:0;",
} as const;
const mkInput = (doc: Document, value: string, placeholder: string, aria: string, onInput: (v: string) => void, extra = "") => {
	const i = el(doc, "input", "lp-widget-input", { type: "text", placeholder, "aria-label": aria, style: `${S.input}${extra}` });
	i.value = value; i.addEventListener("input", () => onInput(i.value)); return i;
};
const mkBtn = (doc: Document, label: string, aria: string, onClick: () => void, disabled = false) => {
	const b = el(doc, "button", "lp-widget-btn", { type: "button", "aria-label": aria, style: S.btn }, label);
	if (disabled) b.dataset.lpDisabled = "true";
	b.addEventListener("click", onClick); return b;
};
const gridRow = (doc: Document, cols: string, ...children: Node[]) => {
	const r = el(doc, "div", "lp-widget-row", { style: `display:grid;grid-template-columns:${cols};gap:8px;align-items:center;` });
	r.append(...children); return r;
};
const mkWell = (doc: Document, label?: string) => {
	const w = el(doc, "div", "lp-widget-well", { style: S.well });
	if (label) w.append(el(doc, "span", "lp-widget-label", { style: S.muted }, label));
	return w;
};
const mkTable = (doc: Document, headers: string[], rows: string[][], mono = false) => {
	const table = el(doc, "table", "lp-widget-table", { style: `width:100%;border-collapse:collapse;font-size:${mono ? "12px;font-family:var(--font-mono);" : "13px;"}` });
	const trH = el(doc, "tr", "");
	for (const h of headers) trH.append(el(doc, "th", "", { style: "text-align:left;padding:8px;border-bottom:1px solid var(--border);color:var(--muted-foreground);" }, h));
	table.append(trH);
	for (const cells of rows) { const tr = el(doc, "tr", ""); for (const c of cells) tr.append(el(doc, "td", "", { style: "padding:8px;border-bottom:1px solid var(--lh-border-subtle);" }, c)); table.append(tr); }
	return table;
};

function mountSaveControl(
	doc: Document,
	target: HTMLElement,
	getPayload: () => ArtifactSavePayload,
	options: RegisterArtifactWidgetsOptions | undefined,
	signal: AbortSignal,
	canSave?: () => boolean,
	savedKeys?: Set<string>,
	saveKey?: string,
) {
	if (!options?.onSaveArtifact) return { refresh() {}, remove() {} };
	const initialPayload = getPayload();
	if (options.isLinkedSession && initialPayload.chatId && !options.isLinkedSession(initialPayload.chatId)) {
		return { refresh() {}, remove() {} };
	}
	const wrap = el(doc, "div", "lp-widget-footer", { style: "display:flex;align-items:center;gap:8px;margin-top:8px;" });
	const alreadySaved = Boolean(saveKey && savedKeys?.has(saveKey));
	const btn = el(doc, "button", "lp-widget-btn lp-widget-save", { type: "button", style: S.btn, "aria-label": "Save artifact to Workspace" }, alreadySaved ? "Saved to Workspace" : "Save to Workspace");
	const status = el(doc, "span", "lp-widget-status", { role: "status", style: S.muted }, alreadySaved ? "Saved to Workspace" : "");
	let busy = false;
	let saved = alreadySaved;
	const refresh = () => {
		const isDisabled = busy || saved || (canSave ? !canSave() : false);
		btn.disabled = isDisabled;
		btn.style.opacity = isDisabled ? "0.45" : "";
		btn.style.cursor = isDisabled ? "not-allowed" : "pointer";
	};
	btn.addEventListener("click", async () => {
		if (busy || saved || signal.aborted) return;
		busy = true; refresh(); status.textContent = "Saving…";
		try {
			const res = await options.onSaveArtifact!(getPayload());
			if (signal.aborted) return;
			if (res === false) {
				status.textContent = "Not linked to a Learning Path";
				return;
			}
			saved = true;
			if (saveKey && savedKeys) savedKeys.add(saveKey);
			btn.textContent = "Saved to Workspace";
			status.textContent = "Saved to Workspace";
		} catch (err) {
			if (!signal.aborted) status.textContent = err instanceof Error ? err.message : "Could not save";
		} finally {
			busy = false;
			if (!signal.aborted) refresh();
		}
	}, { signal });
	refresh(); wrap.append(btn, status); target.append(wrap);
	return { refresh, remove() { wrap.remove(); } };
}

function createKeyHandler(root: HTMLElement, onSpecialEnter?: (el: HTMLElement) => boolean): (key: WidgetEditorKey) => "handled" | "pass" {
	return key => {
		const doc = root.ownerDocument, active = doc.activeElement as HTMLElement | null;
		if (key === "Enter" && active && root.contains(active)) {
			if (onSpecialEnter?.(active)) return "handled";
			if (active.tagName === "TEXTAREA") {
				const ta = active as HTMLTextAreaElement, st = ta.selectionStart ?? ta.value.length, en = ta.selectionEnd ?? ta.value.length;
				ta.value = `${ta.value.slice(0, st)}\n${ta.value.slice(en)}`; ta.selectionStart = ta.selectionEnd = st + 1;
				const Ev = typeof Event !== "undefined" ? Event : doc.defaultView?.Event;
				if (Ev) ta.dispatchEvent(new Ev("input", { bubbles: true }));
				return "handled";
			}
		}
		if (key === "Tab") {
			const list = [...root.querySelectorAll<HTMLElement>("input:not([disabled]),textarea:not([disabled]),select:not([disabled]),button:not([disabled])")];
			const idx = active ? list.indexOf(active) : -1;
			if (idx >= 0 && idx + 1 < list.length) { list[idx + 1]!.focus(); return "handled"; }
		}
		return "pass";
	};
}

function mountEditorBase(typeId: ArtifactWidgetId, container: HTMLElement, context: WidgetMountContext & { readonly active: boolean; readonly initial: WidgetAnswerState; onChange(s: WidgetAnswerState): void }, options?: RegisterArtifactWidgetsOptions, savedIds?: Set<string>) {
	const doc = container.ownerDocument, p = rec(context.input.payload), title = str(p.title).trim() || WIDGET_SPECS[typeId].label;
	const root = el(doc, "div", `lp-widget lp-widget--${typeId}`, { role: "region", "aria-label": WIDGET_SPECS[typeId].label, style: S.frame });
	root.append(gridRow(doc, "1fr auto", el(doc, "span", "lp-widget-title", { style: "font-weight:600;font-size:12.5px;" }, title), el(doc, "span", "lp-widget-badge", { style: S.muted }, WIDGET_SPECS[typeId].label)));
	if (str(p.prompt).trim()) root.append(el(doc, "p", "lp-widget-prompt", { style: S.muted }, str(p.prompt).trim()));
	const body = el(doc, "div", "lp-widget-body", { style: "display:flex;flex-direction:column;gap:12px;" }), footerHost = el(doc, "div", "lp-widget-footer-host");
	root.append(body, footerHost); container.append(root);

	let disposed = false, active = context.active, lastJson = "", value = normalizeValue(typeId, context.initial, context.input.payload);
	let onSpecialEnter: ((f: HTMLElement) => boolean) | undefined;
	let activeCodeEditor: MicroCodeEditorHandle | null = null;
	let runAbort: AbortController | null = null;
	const disposeCodeEditor = () => {
		runAbort?.abort(); runAbort = null;
		activeCodeEditor?.dispose(); activeCodeEditor = null;
	};
	const blurred = new Set<HTMLElement>();
	const clearBlur = () => { for (const h of blurred) { h.classList.remove("lp-widget-hints-blurred"); h.style.filter = ""; } blurred.clear(); };
	const itemId = context.questionId ?? context.problemId;
	const saveKey = `${context.chatId}:${itemId ?? typeId}`;
	const saveCtl = mountSaveControl(doc, footerHost, () => ({ artifactType: typeId, title, markdown: serializeArtifact(typeId, value, context.input.payload).markdown, chatId: context.chatId, itemId }), options, context.signal, () => active && isArtifactReady(typeId, value), savedIds, saveKey);
	const publish = (next: ArtifactValue) => {
		if (disposed || context.signal.aborted) return;
		value = finalizeValue(typeId, next, context.input.payload); lastJson = JSON.stringify(value); saveCtl.refresh();
		context.onChange({ status: isArtifactReady(typeId, value) ? "ready" : "unready", value: value as unknown as JsonValue });
	};
	const syncDisabled = () => {
		for (const c of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>("input,textarea,select,button")) {
			if (!c.classList.contains("lp-widget-save")) c.disabled = !active || c.dataset.lpDisabled === "true";
		}
		saveCtl.refresh();
	};

	const renderBody = () => {
		disposeCodeEditor();
		body.replaceChildren(); onSpecialEnter = undefined; clearBlur();
		if (typeId === "lp_relational_map") {
			const v = value as RelationalMapValue, svgWrap = el(doc, "div", "lp-widget-svg-wrap");
			const refreshSvg = () => svgWrap.replaceChildren(renderRelationalMapSvg(doc, v.nodes, v.edges));
			refreshSvg();
			const nodesWell = mkWell(doc, "Concepts"), nodeInput = el(doc, "input", "lp-widget-input", { type: "text", placeholder: "Add concept node…", "aria-label": "New concept node", style: S.input });
			const commitNode = () => {
				const lbl = nodeInput.value.trim();
				if (!lbl || v.nodes.includes(lbl)) return false;
				v.nodes = [...v.nodes, lbl];
				nodeInput.value = "";
				publish(v);
				renderBody();
				body.querySelector<HTMLInputElement>('input[aria-label="New concept node"]')?.focus();
				return true;
			};
			onSpecialEnter = f => f === nodeInput && commitNode();
			const chips = el(doc, "div", "lp-widget-chips", { style: "display:flex;flex-wrap:wrap;gap:4px;" });
			v.nodes.forEach((n, idx) => {
				const chip = el(doc, "span", "lp-widget-chip", { style: "display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border-radius:4px;border:1px solid var(--border);background:var(--card);font-size:12px;" });
				chip.append(el(doc, "span", "", undefined, n), mkBtn(doc, "×", `Remove concept ${n}`, () => { v.nodes = v.nodes.filter((_, i) => i !== idx); v.edges = v.edges.filter(e => e.from !== n && e.to !== n); publish(v); renderBody(); }));
				chips.append(chip);
			});
			nodesWell.append(gridRow(doc, "1fr auto", nodeInput, mkBtn(doc, "Add concept", "Add concept node", () => { commitNode(); })), chips);
			const edgesWell = mkWell(doc, "Directed edges (From → [relation] → To)");
			v.edges.forEach((edge, idx) => {
				const mkSel = (cur: string, aria: string, set: (val: string) => void) => {
					const sel = el(doc, "select", "lp-widget-input", { "aria-label": aria, style: S.input });
					const makeOpt = (val: string, label: string) => {
						const o = el(doc, "option", "", { value: val }, label) as HTMLOptionElement;
						if (val === cur) { o.selected = true; o.setAttribute("selected", ""); }
						return o;
					};
					sel.append(makeOpt("", aria), ...v.nodes.map(opt => makeOpt(opt, opt)));
					if (cur && !v.nodes.includes(cur)) sel.append(makeOpt(cur, cur));
					try { sel.value = cur; } catch { /* linkedom lacks HTMLSelectElement.value setter */ }
					sel.addEventListener("change", () => { set(sel.value); refreshSvg(); publish(v); });
					return sel;
				};
				edgesWell.append(gridRow(doc, "1fr 1fr 1fr auto", mkSel(edge.from, "From concept", val => { edge.from = val; }), mkInput(doc, edge.relation, "relation", `Edge ${idx + 1} relation`, val => { edge.relation = val; refreshSvg(); publish(v); }), mkSel(edge.to, "To concept", val => { edge.to = val; }), mkBtn(doc, "×", `Remove edge ${idx + 1}`, () => { v.edges = v.edges.filter((_, i) => i !== idx); publish(v); renderBody(); })));
			});
			edgesWell.append(mkBtn(doc, "+ Add edge", "Add directed edge", () => { v.edges = [...v.edges, { from: v.nodes[0] ?? "", relation: "", to: v.nodes[1] ?? v.nodes[0] ?? "" }]; publish(v); renderBody(); }));
			body.append(svgWrap, nodesWell, edgesWell);
		} else if (typeId === "lp_encoding_contrast") {
			const v = value as EncodingContrastValue;
			if (v.mode === "blank_page") {
				const hints = Array.isArray(p.hints) ? p.hints.map(h => str(h)).filter(Boolean) : [];
				const toggle = el(doc, "button", "lp-widget-btn lp-widget-focus-toggle", { type: "button", "aria-pressed": String(v.hintsHidden), style: S.btn }, v.hintsHidden ? "Show prior hints" : "Hide prior hints");
				const hintBox = hints.length ? mkWell(doc, "Prior hints") : null;
				if (hintBox) hintBox.append(...hints.map(h => el(doc, "p", "", { style: "margin:0;font-size:13px;" }, h)));
				const applyBlur = () => {
					root.dataset.focusBlur = String(v.hintsHidden); toggle.setAttribute("aria-pressed", String(v.hintsHidden));
					toggle.textContent = v.hintsHidden ? "Show prior hints" : "Hide prior hints";
					if (hintBox) { hintBox.classList.toggle("lp-widget-hints-blurred", v.hintsHidden); hintBox.style.filter = v.hintsHidden ? "blur(6px)" : ""; hintBox.setAttribute("aria-hidden", String(v.hintsHidden)); }
					clearBlur();
					if (v.hintsHidden) {
						const scope: ParentNode = root.closest("main, [role='main']") ?? doc;
						for (const ext of scope.querySelectorAll<HTMLElement>("[data-lp-hint]")) {
							if (!root.contains(ext)) {
								ext.classList.add("lp-widget-hints-blurred");
								ext.style.filter = "blur(6px)";
								blurred.add(ext);
							}
						}
					}
				};
				toggle.addEventListener("click", () => { v.hintsHidden = !v.hintsHidden; applyBlur(); publish(v); });
				const ta = el(doc, "textarea", "lp-widget-textarea", { rows: "6", placeholder: "Explain the concept from a blank page in your own words…", "aria-label": "Feynman explanation", style: `${S.input}min-height:128px;line-height:1.5;` });
				ta.value = v.explanation; ta.addEventListener("input", () => { v.explanation = ta.value; publish(v); });
				applyBlur(); body.append(gridRow(doc, "1fr auto", el(doc, "span", "lp-widget-label", { style: S.muted }, "Blank-Page Feynman Explanation"), toggle), ...(hintBox ? [hintBox] : []), ta);
			} else {
				const well = mkWell(doc);
				well.append(gridRow(doc, "1fr 1fr 1fr auto", el(doc, "span", "", { style: S.muted }, "Dimension"), mkInput(doc, v.conceptA, "Concept A", "Concept A name", val => { v.conceptA = val; publish(v); }), mkInput(doc, v.conceptB, "Concept B", "Concept B name", val => { v.conceptB = val; publish(v); }), el(doc, "span", "", { style: "width:28px;" })));
				v.rows.forEach((r, idx) => well.append(gridRow(doc, "1fr 1fr 1fr auto", mkInput(doc, r.dimension, "Dimension", `Row ${idx + 1} dimension`, val => { r.dimension = val; publish(v); }), mkInput(doc, r.a, v.conceptA || "Concept A", `Row ${idx + 1} concept A`, val => { r.a = val; publish(v); }), mkInput(doc, r.b, v.conceptB || "Concept B", `Row ${idx + 1} concept B`, val => { r.b = val; publish(v); }), mkBtn(doc, "×", `Remove row ${idx + 1}`, () => { if (v.rows.length > 1) { v.rows = v.rows.filter((_, i) => i !== idx); publish(v); renderBody(); } }, v.rows.length <= 1))));
				well.append(mkBtn(doc, "+ Add comparison row", "Add comparison row", () => { v.rows = [...v.rows, { dimension: "", a: "", b: "" }]; publish(v); renderBody(); }));
				body.append(well);
			}
		} else if (typeId === "lp_derivation_trace") {
			const v = value as DerivationTraceValue, well = mkWell(doc);
			v.steps.forEach((step, idx) => {
				const swap = (a: number, b: number) => { const list = [...v.steps]; [list[a], list[b]] = [list[b]!, list[a]!]; v.steps = list; publish(v); renderBody(); };
				const acts = el(doc, "div", "", { style: "display:flex;gap:4px;" });
				acts.append(mkBtn(doc, "↑", `Move step ${idx + 1} up`, () => { if (idx > 0) swap(idx - 1, idx); }, idx === 0), mkBtn(doc, "↓", `Move step ${idx + 1} down`, () => { if (idx + 1 < v.steps.length) swap(idx, idx + 1); }, idx === v.steps.length - 1), mkBtn(doc, "×", `Remove step ${idx + 1}`, () => { if (v.steps.length > 1) { v.steps = v.steps.filter((_, i) => i !== idx); publish(v); renderBody(); } }, v.steps.length <= 1));
				well.append(gridRow(doc, "28px 1fr 1fr auto", el(doc, "span", "", { style: S.muted }, `${idx + 1}.`), mkInput(doc, step.claim, "Claim / Step", `Step ${idx + 1} claim`, val => { step.claim = val; publish(v); }), mkInput(doc, step.justification, "Justification / Rule", `Step ${idx + 1} justification`, val => { step.justification = val; publish(v); }), acts));
			});
			well.append(mkBtn(doc, "+ Add step", "Add derivation step", () => { v.steps = [...v.steps, { claim: "", justification: "" }]; publish(v); renderBody(); }));
			body.append(well);
		} else if (typeId === "lp_retrieval_cue") {
			const v = value as RetrievalCueValue;
			v.cards.forEach((card, idx) => {
				const box = el(doc, "div", "lp-widget-card", { style: S.well });
				box.append(gridRow(doc, "1fr auto", el(doc, "span", "", { style: S.muted }, `Cue ${idx + 1}`), mkBtn(doc, "Remove", `Remove cue ${idx + 1}`, () => { if (v.cards.length > 1) { v.cards = v.cards.filter((_, i) => i !== idx); publish(v); renderBody(); } }, v.cards.length <= 1)), mkInput(doc, card.prompt, "Prompt / Trigger", `Cue ${idx + 1} prompt`, val => { card.prompt = val; publish(v); }), mkInput(doc, card.recall, "Target Recall", `Cue ${idx + 1} target recall`, val => { card.recall = val; publish(v); }), mkInput(doc, card.trap, "Boundary / Trap (optional)", `Cue ${idx + 1} boundary or trap`, val => { card.trap = val; publish(v); }));
				body.append(box);
			});
			body.append(mkBtn(doc, "+ Add cue card", "Add cue card", () => { v.cards = [...v.cards, { prompt: "", recall: "", trap: "" }]; publish(v); renderBody(); }));
		} else {
			const v = value as MicroCodeValue;
			const editor = createMicroCodeEditor(doc, {
				language: v.language || "c23",
				value: v.code,
				editable: active,
				onChange: (nextCode) => { v.code = nextCode; publish(v); },
			});
			activeCodeEditor = editor;

			const runBar = el(doc, "div", "lp-widget-runbar", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;" });
			const runBtn = mkBtn(doc, "Run", "Run code", () => {});
			const checkBtn = mkBtn(doc, "Check cases", "Run code against edge cases", () => {});
			const runStatus = el(doc, "span", "lp-widget-status", { role: "status", style: S.muted }, "");
			const runOutput = el(doc, "div", "lp-widget-well", { style: `${S.well}margin-top:4px;` });
			runOutput.hidden = true;

			const executeRun = async (withCases: boolean) => {
				if (disposed || !active) return;
				const currentCode = editor.getValue();
				if (!currentCode.trim()) {
					renderMicroCodeRunOutput(doc, runOutput, {
						status: "error", language: v.language || "c23", exitCode: null,
						stdout: "", stderr: "", timedOut: false, durationMs: 0,
						message: "Write some code first.",
					});
					return;
				}
				const validCases = withCases ? v.cases.filter((tc) => tc.input.trim() || tc.expected.trim()) : [];
				if (withCases && validCases.length === 0) {
					renderMicroCodeRunOutput(doc, runOutput, {
						status: "error", language: v.language || "c23", exitCode: null,
						stdout: "", stderr: "", timedOut: false, durationMs: 0,
						message: "Add at least one edge-case row with input or expected output.",
					});
					return;
				}
				runAbort?.abort();
				const ctrl = new AbortController();
				runAbort = ctrl;
				runBtn.disabled = true; checkBtn.disabled = true;
				runStatus.textContent = "Running…";
				try {
					const res = await runMicroCodeViaPlugin({
						language: v.language || "c23",
						code: currentCode,
						cases: withCases ? validCases : undefined,
						signal: ctrl.signal,
					});
					if (disposed || ctrl.signal.aborted) return;
					renderMicroCodeRunOutput(doc, runOutput, res);
					runStatus.textContent = "";
				} catch (err) {
					if (disposed || ctrl.signal.aborted) return;
					runStatus.textContent = err instanceof Error ? err.message : "Could not run code.";
				} finally {
					if (!disposed && active) { runBtn.disabled = false; checkBtn.disabled = false; }
				}
			};
			runBtn.addEventListener("click", () => { void executeRun(false); });
			checkBtn.addEventListener("click", () => { void executeRun(true); });
			runBar.append(runBtn, checkBtn, runStatus);

			const well = mkWell(doc, "Edge-case tests (Input → Expected)");
			v.cases.forEach((tc, idx) => well.append(gridRow(doc, "1fr 1fr auto", mkInput(doc, tc.input, "Input", `Case ${idx + 1} input`, val => { tc.input = val; publish(v); }, "font-family:var(--font-mono);"), mkInput(doc, tc.expected, "Expected", `Case ${idx + 1} expected`, val => { tc.expected = val; publish(v); }, "font-family:var(--font-mono);"), mkBtn(doc, "×", `Remove test case ${idx + 1}`, () => { v.cases = v.cases.filter((_, i) => i !== idx); publish(v); renderBody(); }))));
			well.append(mkBtn(doc, "+ Add test case", "Add test case", () => { v.cases = [...v.cases, { input: "", expected: "" }]; publish(v); renderBody(); }));
			body.append(editor.element, runBar, runOutput, well);
		}
		syncDisabled();
	};

	const dispose = () => { if (disposed) return; disposed = true; disposeCodeEditor(); clearBlur(); context.signal.removeEventListener("abort", dispose); root.remove(); };
	if (context.signal.aborted) dispose();
	else { context.signal.addEventListener("abort", dispose, { once: true }); renderBody(); publish(value); }

	const keyHandler = createKeyHandler(root, f => onSpecialEnter?.(f) ?? false);
	return {
		update(incoming: WidgetAnswerState, nextActive: boolean) {
			if (disposed) return;
			active = nextActive;
			const normalized = normalizeValue(typeId, incoming, context.input.payload), nextJson = JSON.stringify(normalized);
			if (nextJson !== lastJson) { value = normalized; lastJson = nextJson; renderBody(); return; }
			syncDisabled();
		},
		focus() { if (!disposed && active) root.querySelector<HTMLElement>("input:not([disabled]),textarea:not([disabled]),select:not([disabled])")?.focus(); },
		handleKeyDown(key: WidgetEditorKey) {
			if (disposed || !active || context.signal.aborted) return "pass";
			if (activeCodeEditor && doc.activeElement && activeCodeEditor.element.contains(doc.activeElement)) {
				if (key === "Tab") { activeCodeEditor.indent(); return "handled"; }
				if (key === "Enter" || key === "Shift+Enter") { activeCodeEditor.newlineAndIndent(); return "handled"; }
			}
			return keyHandler(key);
		},
		dispose,
	};
}

function mountReadOnlyBase(typeId: ArtifactWidgetId, container: HTMLElement, context: WidgetMountContext & { readonly value: JsonValue; readonly headerContainer?: HTMLElement; readonly footerContainer?: HTMLElement }, options: RegisterArtifactWidgetsOptions | undefined, autoSavedIds: Set<string>, savedIds: Set<string>): () => void {
	if (context.signal.aborted) return () => {};
	const doc = container.ownerDocument, value = normalizeValue(typeId, context.value, context.input.payload), ser = serializeArtifact(typeId, value, context.input.payload);
	const root = el(doc, "div", `lp-widget lp-widget--readonly lp-widget--${typeId}`, { role: "region", "aria-label": `${ser.title} (submitted)`, style: S.frame });
	const badge = context.headerContainer ? el(doc, "span", "lp-widget-badge", { style: "padding:4px 8px;border-radius:4px;border:1px solid var(--lh-border-subtle);color:var(--muted-foreground);font-size:11px;" }, WIDGET_SPECS[typeId].label) : undefined;
	if (badge && context.headerContainer) context.headerContainer.append(badge);
	let roCodeEditor: MicroCodeEditorHandle | null = null;
	if (typeId === "lp_relational_map") {
		const v = value as RelationalMapValue;
		root.append(renderRelationalMapSvg(doc, v.nodes, v.edges), el(doc, "pre", "lp-widget-mermaid", { style: `${S.mono}min-height:0;margin:0;white-space:pre-wrap;` }, v.mermaid));
	} else if (typeId === "lp_encoding_contrast") {
		const v = value as EncodingContrastValue;
		root.append(v.mode === "blank_page" ? el(doc, "div", "lp-widget-well", { style: `${S.well}white-space:pre-wrap;font-size:14px;line-height:1.6;` }, v.explanation) : mkTable(doc, ["Dimension", v.conceptA || "Concept A", v.conceptB || "Concept B"], v.rows.map(r => [r.dimension, r.a, r.b])));
	} else if (typeId === "lp_derivation_trace") {
		root.append(mkTable(doc, ["#", "Claim / Step", "Justification / Rule"], (value as DerivationTraceValue).steps.map((s, i) => [String(i + 1), s.claim, s.justification])));
	} else if (typeId === "lp_retrieval_cue") {
		(value as RetrievalCueValue).cards.forEach((c, i) => {
			const box = el(doc, "div", "lp-widget-card", { style: S.well });
			box.append(el(doc, "strong", "", { style: "font-size:13px;" }, `Cue ${i + 1}: ${c.prompt}`), el(doc, "p", "", { style: "margin:0;font-size:13px;" }, c.recall), ...(c.trap.trim() ? [el(doc, "p", "", { style: S.muted }, `Trap: ${c.trap}`)] : []));
			root.append(box);
		});
	} else {
		const v = value as MicroCodeValue;
		roCodeEditor = createMicroCodeEditor(doc, {
			language: v.language || "c23",
			value: v.code,
			editable: false,
		});
		root.append(roCodeEditor.element);
		const cases = v.cases.filter(c => c.input.trim() || c.expected.trim());
		if (cases.length) root.append(mkTable(doc, ["Input", "Expected"], cases.map(c => [c.input, c.expected]), true));
	}
	const itemId = context.questionId ?? context.problemId, saveKey = `${context.chatId}:${itemId ?? typeId}`, savePayload: ArtifactSavePayload = { artifactType: typeId, title: ser.title, markdown: ser.markdown, chatId: context.chatId, itemId };
	const saveCtl = mountSaveControl(doc, context.footerContainer ?? root, () => savePayload, options, context.signal, undefined, savedIds, saveKey);
	if (options?.onSaveArtifact && options.autoSaveOnSubmit && options.isLinkedSession?.(context.chatId)) {
		if (!autoSavedIds.has(saveKey) && !savedIds.has(saveKey)) {
			autoSavedIds.add(saveKey);
			void Promise.resolve(options.onSaveArtifact(savePayload)).then((res) => { if (res !== false) savedIds.add(saveKey); }).catch(() => {});
		}
	}
	container.append(root);
	let disposed = false;
	const dispose = () => { if (disposed) return; disposed = true; roCodeEditor?.dispose(); roCodeEditor = null; context.signal.removeEventListener("abort", dispose); saveCtl.remove(); badge?.remove(); root.remove(); };
	context.signal.addEventListener("abort", dispose, { once: true });
	return dispose;
}

export function registerArtifactWidgets(ctx: ArtifactWidgetRegistrationContext, options?: RegisterArtifactWidgetsOptions): () => void {
	const cleanups: Array<() => void> = [], autoSavedIds = new Set<string>(), savedIds = new Set<string>();
	if (ctx.registerQuestionType) for (const def of ARTIFACT_QUESTION_DEFINITIONS) cleanups.push(ctx.registerQuestionType(def));
	if (ctx.registerProblemType) for (const def of ARTIFACT_PROBLEM_DEFINITIONS) cleanups.push(ctx.registerProblemType(def));
	if (ctx.registerQuestionRenderer) {
		for (const id of ARTIFACT_WIDGET_IDS) cleanups.push(ctx.registerQuestionRenderer({
			id, supportedContractVersions: [1],
			mountAnswerEditor: (container: HTMLElement, props: any) => { const ed = mountEditorBase(id, container, { ...props, initial: props.answer }, options, savedIds); return { update: (next: any) => ed.update(next.answer, next.active), focus: ed.focus, handleKeyDown: ed.handleKeyDown, dispose: ed.dispose }; },
			mountAnswered: (container: HTMLElement, props: any) => mountReadOnlyBase(id, container, { ...props, value: props.answer }, options, autoSavedIds, savedIds),
		}));
	}
	if (ctx.registerProblemRenderer) {
		for (const id of ARTIFACT_WIDGET_IDS) cleanups.push(ctx.registerProblemRenderer({
			id, supportedContractVersions: [1],
			mountSubmissionEditor: (container: HTMLElement, props: any) => { const ed = mountEditorBase(id, container, { ...props, initial: props.submission }, options, savedIds); return { update: (next: any) => ed.update(next.submission, next.active), focus: ed.focus, handleKeyDown: ed.handleKeyDown, dispose: ed.dispose }; },
			mountSubmitted: (container: HTMLElement, props: any) => mountReadOnlyBase(id, container, { ...props, value: props.submission }, options, autoSavedIds, savedIds),
		}));
	}
	let disposed = false;
	return () => { if (disposed) return; disposed = true; for (let i = cleanups.length - 1; i >= 0; i--) { try { cleanups[i]!(); } catch {} } };
}
