/** Path Studio Canvas — Wave 3 Dot-Grid Topology Map (recorded interleaving + bridge edges) & Module Lanes. */
import { formatSourceAnchor, type LearningPath, type PathNode } from "../core/schema.ts";
import { NODE_TYPE_META, PROGRESSION_META, el, pill } from "./dom.ts";

export type StudioViewMode = "topology" | "lanes";

export interface TopologyMapHandle {
	render(path: LearningPath, mode: StudioViewMode, selectedNodeId: string | null): void;
	setSelected(nodeId: string | null): void;
	dispose(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function createTopologyMap(
	container: HTMLElement,
	signal: AbortSignal,
	onSelectNode: (nodeId: string) => void,
): TopologyMapHandle {
	const doc = container.ownerDocument;
	let currentPath: LearningPath | null = null;
	let currentMode: StudioViewMode = "topology";
	let selectedId: string | null = null;
	let hoveredId: string | null = null;
	let focusedId: string | null = null;
	let resizeObserver: ResizeObserver | null = null;
	let rafId: number | null = null;
	let disposed = false;

	let cardEls = new Map<string, HTMLButtonElement>();
	let edgePaths: Array<{ from: string; to: string; kind: "interleave" | "bridge"; el: SVGPathElement }> = [];
	let svgEl: SVGSVGElement | null = null;
	let canvasEl: HTMLElement | null = null;

	const collectRecordedEdges = (p: LearningPath): Array<{ from: string; to: string; kind: "interleave" | "bridge" }> => {
		const edges: Array<{ from: string; to: string; kind: "interleave" | "bridge" }> = [];
		const seen = new Set<string>();
		const allNodes = p.modules.flatMap((m) => m.nodes);
		const nodeSet = new Set(allNodes.map((n) => n.id));
		for (const node of allNodes) {
			for (const priorId of node.interleavesNodeIds) {
				if (!nodeSet.has(priorId) || priorId === node.id) continue;
				const key = `${priorId}->${node.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				edges.push({ from: priorId, to: node.id, kind: node.type === "bridge" ? "bridge" : "interleave" });
			}
			for (const piv of node.pivotSuggestions) {
				if (piv.status === "accepted" && piv.insertedNodeId && nodeSet.has(piv.insertedNodeId)) {
					const key = `${node.id}->${piv.insertedNodeId}`;
					if (!seen.has(key)) {
						seen.add(key);
						edges.push({ from: node.id, to: piv.insertedNodeId, kind: "bridge" });
					}
				}
			}
		}
		return edges;
	};

	const applyNeighborhoodFocus = () => {
		const focusId = hoveredId ?? focusedId;
		if (!focusId || !currentPath || currentMode !== "topology") {
			for (const card of cardEls.values()) {
				card.classList.remove("is-dimmed", "is-neighbor");
			}
			for (const edge of edgePaths) {
				edge.el.classList.remove("is-dimmed", "is-active");
			}
			return;
		}
		const neighbors = new Set<string>([focusId]);
		for (const edge of edgePaths) {
			const touches = edge.from === focusId || edge.to === focusId;
			edge.el.classList.toggle("is-active", touches);
			edge.el.classList.toggle("is-dimmed", !touches);
			if (touches) {
				neighbors.add(edge.from);
				neighbors.add(edge.to);
			}
		}
		for (const [id, card] of cardEls.entries()) {
			card.classList.toggle("is-neighbor", id !== focusId && neighbors.has(id));
			card.classList.toggle("is-dimmed", !neighbors.has(id));
		}
	};

	const drawEdges = () => {
		if (disposed || !svgEl || !canvasEl || currentMode !== "topology" || !currentPath) return;
		const base = canvasEl.getBoundingClientRect();
		const width = Math.max(canvasEl.scrollWidth, base.width);
		const height = Math.max(canvasEl.scrollHeight, base.height);
		svgEl.setAttribute("viewBox", `0 0 ${Math.max(1, width)} ${Math.max(1, height)}`);
		svgEl.setAttribute("width", String(width));
		svgEl.setAttribute("height", String(height));

		for (const edge of edgePaths) {
			const fromCard = cardEls.get(edge.from);
			const toCard = cardEls.get(edge.to);
			if (!fromCard || !toCard) continue;
			const a = fromCard.getBoundingClientRect();
			const b = toCard.getBoundingClientRect();
			if (a.width === 0 && b.width === 0) continue;

			const ax = a.left - base.left - canvasEl.clientLeft + canvasEl.scrollLeft;
			const ay = a.top - base.top - canvasEl.clientTop + canvasEl.scrollTop;
			const bx = b.left - base.left - canvasEl.clientLeft + canvasEl.scrollLeft;
			const by = b.top - base.top - canvasEl.clientTop + canvasEl.scrollTop;

			const sameColumn = Math.abs(ax - bx) < 40;
			let d: string;
			if (sameColumn) {
				// Compact right-side arc between cards in the same module column (stays inside 24px gap)
				const x1 = ax + a.width;
				const y1 = ay + a.height * 0.5;
				const x2 = bx + b.width;
				const y2 = by + b.height * 0.5;
				const maxRight = Math.max(0, width - x1 - 4);
				const bulge = Math.min(18, maxRight, Math.max(12, Math.abs(y2 - y1) * 0.16));
				d = `M ${x1} ${y1} C ${x1 + bulge} ${y1}, ${x2 + bulge} ${y2}, ${x2} ${y2}`;
			} else {
				const leftToRight = ax < bx;
				const x1 = leftToRight ? ax + a.width : ax;
				const y1 = ay + a.height * 0.5;
				const x2 = leftToRight ? bx : bx + b.width;
				const y2 = by + b.height * 0.5;
				const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
				const c1x = leftToRight ? x1 + dx : x1 - dx;
				const c2x = leftToRight ? x2 - dx : x2 + dx;
				d = `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
			}
			edge.el.setAttribute("d", d);
		}
	};

	const scheduleDraw = () => {
		if (disposed || !svgEl || !canvasEl || currentMode !== "topology") return;
		if (typeof requestAnimationFrame !== "function") {
			drawEdges();
			return;
		}
		if (rafId !== null) return;
		rafId = requestAnimationFrame(() => {
			rafId = null;
			drawEdges();
		});
	};

	const buildNodeCard = (node: PathNode, colIdx: number, rowIdx: number, gridIds: string[][]): HTMLButtonElement => {
		const isSelected = node.id === selectedId;
		const unresolved = node.errors.filter((e) => !e.resolved).length;
		const pendingPivots = node.pivotSuggestions.filter((p) => p.status === "pending").length;
		const card = el(doc, "button", `lp-node-card lp-type-${node.type}${isSelected ? " is-selected" : ""}${pendingPivots > 0 ? " has-pivot" : ""}`);
		card.type = "button";
		card.dataset.nodeId = node.id;
		card.setAttribute("aria-pressed", String(isSelected));

		const head = el(doc, "div", "lp-node-card-head");
		head.append(
			pill(doc, NODE_TYPE_META[node.type].label, `lp-pill-type-${node.type}`),
			el(doc, "span", `lp-prog-dot is-${node.progression}`, PROGRESSION_META[node.progression].label),
		);
		card.append(head);
		card.append(el(doc, "div", "lp-node-card-title", node.title));
		card.append(el(doc, "div", "lp-node-card-anchor lp-mono", formatSourceAnchor(node.sourceAnchor)));

		const foot = el(doc, "div", "lp-node-card-foot");
		if (node.childSessions.length > 0) {
			foot.append(el(doc, "span", "lp-mono lp-muted", `${node.childSessions.length} chat${node.childSessions.length === 1 ? "" : "s"}`));
		}
		if (node.readingId || node.sourceAnchor.readingId) {
			foot.append(pill(doc, "Reading", "lp-pill-subtle"));
		}
		if (node.graphConceptLinks?.length) {
			foot.append(pill(doc, `${node.graphConceptLinks.length} graph`, "lp-pill-subtle"));
		}
		if (unresolved > 0) {
			foot.append(pill(doc, `${unresolved} watchpoint`, "lp-pill-error"));
		}
		if (pendingPivots > 0) {
			foot.append(pill(doc, "Pivot", "lp-pill-warning"));
		}
		if (foot.children.length > 0) card.append(foot);

		card.addEventListener("click", () => {
			if (!disposed && !signal.aborted) onSelectNode(node.id);
		});
		card.addEventListener("mouseenter", () => { hoveredId = node.id; applyNeighborhoodFocus(); });
		card.addEventListener("mouseleave", () => { if (hoveredId === node.id) { hoveredId = null; applyNeighborhoodFocus(); } });
		card.addEventListener("focus", () => { focusedId = node.id; applyNeighborhoodFocus(); });
		card.addEventListener("blur", () => { if (focusedId === node.id) { focusedId = null; applyNeighborhoodFocus(); } });
		card.addEventListener("keydown", (e) => {
			const col = gridIds[colIdx] ?? [];
			if (e.key === "ArrowDown") {
				e.preventDefault();
				const nextId = col[(rowIdx + 1) % col.length];
				if (nextId) cardEls.get(nextId)?.focus();
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				const prevId = col[(rowIdx - 1 + col.length) % col.length];
				if (prevId) cardEls.get(prevId)?.focus();
			} else if (e.key === "ArrowRight") {
				e.preventDefault();
				const nextCol = gridIds[(colIdx + 1) % gridIds.length];
				const nextId = nextCol?.[Math.min(rowIdx, nextCol.length - 1)];
				if (nextId) cardEls.get(nextId)?.focus();
			} else if (e.key === "ArrowLeft") {
				e.preventDefault();
				const prevCol = gridIds[(colIdx - 1 + gridIds.length) % gridIds.length];
				const prevId = prevCol?.[Math.min(rowIdx, prevCol.length - 1)];
				if (prevId) cardEls.get(prevId)?.focus();
			}
		});
		return card;
	};

	const cleanupObservers = () => {
		resizeObserver?.disconnect();
		resizeObserver = null;
		if (rafId !== null && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(rafId);
			rafId = null;
		}
	};

	const render = (p: LearningPath, mode: StudioViewMode, selId: string | null) => {
		if (disposed || signal.aborted) return;
		cleanupObservers();
		currentPath = p;
		currentMode = mode;
		selectedId = selId;
		hoveredId = null;
		focusedId = null;
		cardEls = new Map();
		edgePaths = [];
		svgEl = null;
		canvasEl = null;
		container.replaceChildren();

		const gridIds = p.modules.map((m) => m.nodes.map((n) => n.id));
		const surface = el(doc, "div", mode === "topology" ? "lp-topology-canvas" : "lp-lanes-board");
		surface.setAttribute("aria-label", mode === "topology" ? "Path topology map" : "Path module lanes");
		canvasEl = surface;

		if (mode === "topology") {
			const svg = doc.createElementNS(SVG_NS, "svg") as unknown as SVGSVGElement;
			svg.setAttribute("class", "lp-topology-edges");
			svg.setAttribute("aria-hidden", "true");
			const recorded = collectRecordedEdges(p);
			for (const edge of recorded) {
				const pathEl = doc.createElementNS(SVG_NS, "path") as unknown as SVGPathElement;
				pathEl.setAttribute("class", `lp-edge lp-edge-${edge.kind}`);
				pathEl.setAttribute("fill", "none");
				svg.append(pathEl);
				edgePaths.push({ ...edge, el: pathEl });
			}
			svgEl = svg;
			surface.append(svg);
		}

		const columns = el(doc, "div", mode === "topology" ? "lp-topology-columns" : "lp-lanes-stack");
		p.modules.forEach((mod, modIdx) => {
			const section = el(doc, "section", mode === "topology" ? "lp-module-col" : "lp-lane");
			section.setAttribute("aria-label", mod.title);
			const modHeader = el(doc, "header", "lp-module-header");
			const consolidated = mod.nodes.filter((n) => n.progression === "consolidated").length;
			modHeader.append(
				el(doc, "span", "lp-mono lp-module-idx", `M${modIdx + 1}`),
				el(doc, "h3", "lp-module-title", mod.title),
				el(doc, "span", "lp-mono lp-muted", `${consolidated}/${mod.nodes.length}`),
			);
			section.append(modHeader);
			if (mod.goal && mode === "lanes") {
				section.append(el(doc, "p", "lp-muted lp-module-goal", mod.goal));
			}

			const list = el(doc, "div", mode === "topology" ? "lp-module-nodes" : "lp-lane-grid");
			mod.nodes.forEach((node, rowIdx) => {
				const card = buildNodeCard(node, modIdx, rowIdx, gridIds);
				cardEls.set(node.id, card);
				list.append(card);
			});
			section.append(list);
			columns.append(section);
		});

		surface.append(columns);
		container.append(surface);

		if (mode === "topology") {
			scheduleDraw();
			if (typeof ResizeObserver === "function") {
				resizeObserver = new ResizeObserver(() => scheduleDraw());
				resizeObserver.observe(surface);
				resizeObserver.observe(columns);
				for (const colEl of columns.children) resizeObserver.observe(colEl);
			}
			const fonts = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
			if (fonts?.ready) void fonts.ready.then(() => { if (!disposed) scheduleDraw(); });
		}
	};

	const setSelected = (nodeId: string | null) => {
		selectedId = nodeId;
		for (const [id, card] of cardEls.entries()) {
			const sel = id === nodeId;
			card.classList.toggle("is-selected", sel);
			card.setAttribute("aria-pressed", String(sel));
		}
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		cleanupObservers();
		container.replaceChildren();
	};
	signal.addEventListener("abort", dispose, { once: true });

	return { render, setSelected, dispose };
}
