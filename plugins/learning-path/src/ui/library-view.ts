/** Level 1 — Paths Library (editorial Twig cards, ChipButton filters, Sort SegmentedControl). */
import type { PluginFrontendContextV2, PluginWidgetHandle } from "learnharness-plugin-api";
import type { LearningPath } from "../core/schema.ts";
import {
	ICONS, btn, chipButton, describeError, downloadText, el, nodeStateCounts, pill, rpcCall, segmentedControl,
} from "./dom.ts";

export interface LibraryViewCallbacks {
	readonly onOpenPath: (pathId: string) => void;
	readonly onNewPath: () => void;
	readonly onPathsChanged: () => void;
	readonly onError: (msg: string | null) => void;
}

export interface LibraryViewHandle {
	render(paths: readonly LearningPath[]): void;
	dispose(): void;
}

type SortKey = "updated" | "title";
const UNFILED = "__unfiled__";

export function createLibraryView(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
	cb: LibraryViewCallbacks,
): LibraryViewHandle {
	const doc = container.ownerDocument;
	let latestPaths: readonly LearningPath[] = [];
	let searchQuery = "";
	let activeFolder = "";
	let activeTag: string | null = null;
	let sortKey: SortKey = "updated";
	let dialogHandles: PluginWidgetHandle<unknown>[] = [];
	let disposed = false;

	const closeDialogs = () => {
		for (const h of dialogHandles.reverse()) h.dispose();
		dialogHandles = [];
	};

	const openFilingDialog = (p: LearningPath) => {
		if (disposed || signal.aborted) return;
		let handle: PluginWidgetHandle<unknown> | null = null;
		handle = ctx.ui.openDialog({
			title: `Organize "${p.title}"`,
			content: (body, dSig) => {
				const dDoc = body.ownerDocument;
				const form = el(dDoc, "div", "lp-dialog-stack");
				form.append(el(dDoc, "p", "lp-muted", "Folders and tags are learner filing only — the Architect never modifies them."));
				const fField = el(dDoc, "label", "lp-field");
				fField.append(el(dDoc, "span", "lp-field-label", "Folder (e.g. cs/systems)"));
				const fInput = el(dDoc, "input", "lp-input");
				fInput.value = p.folder ?? "";
				fInput.placeholder = "Leave empty for unfiled";
				fField.append(fInput);

				const tField = el(dDoc, "label", "lp-field");
				tField.append(el(dDoc, "span", "lp-field-label", "Tags (comma-separated, up to 8)"));
				const tInput = el(dDoc, "input", "lp-input");
				tInput.value = (p.tags ?? []).join(", ");
				tInput.placeholder = "systems, exam:os";
				tField.append(tInput);

				const errEl = el(dDoc, "p", "lp-inline-error");
				errEl.hidden = true;
				const actions = el(dDoc, "div", "lp-dialog-actions");
				actions.append(
					btn(dDoc, "Cancel", () => handle?.dispose(), { variant: "ghost", size: "sm" }),
					btn(dDoc, "Save filing", async () => {
						if (dSig.aborted) return;
						const tags = tInput.value.split(",").map((s) => s.trim()).filter(Boolean);
						const folder = fInput.value.trim() || null;
						try {
							await rpcCall(ctx, "paths.updateMeta", { pathId: p.id, tags, folder });
							handle?.dispose();
							cb.onPathsChanged();
						} catch (e) {
							errEl.textContent = describeError(e);
							errEl.hidden = false;
						}
					}, { variant: "primary", size: "sm" }),
				);
				form.append(fField, tField, errEl, actions);
				body.append(form);
			},
		}, { signal });
		dialogHandles.push(handle);
	};

	const openDeleteDialog = (p: LearningPath) => {
		if (disposed || signal.aborted) return;
		let handle: PluginWidgetHandle<unknown> | null = null;
		handle = ctx.ui.openDialog({
			title: `Delete "${p.title}"`,
			content: (body, dSig) => {
				const dDoc = body.ownerDocument;
				const box = el(dDoc, "div", "lp-dialog-stack");
				box.append(
					el(dDoc, "p", "", "This permanently removes the learning path record and its path workspace notes."),
					el(dDoc, "p", "lp-muted", "Your native Teaching & Practice chats, Twig Readings, Mistakes, and Knowledge Graph records are never touched."),
				);
				const errEl = el(dDoc, "p", "lp-inline-error");
				errEl.hidden = true;
				const actions = el(dDoc, "div", "lp-dialog-actions");
				let busy = false;
				const delBtn = btn(dDoc, "Delete path", async () => {
					if (dSig.aborted || busy) return;
					busy = true;
					delBtn.disabled = true;
					try {
						await rpcCall(ctx, "paths.delete", { pathId: p.id });
						handle?.dispose();
						cb.onPathsChanged();
					} catch (e) {
						errEl.textContent = describeError(e);
						errEl.hidden = false;
					} finally {
						busy = false;
						delBtn.disabled = false;
					}
				}, { variant: "danger", size: "sm" });
				actions.append(
					btn(dDoc, "Cancel", () => handle?.dispose(), { variant: "ghost", size: "sm" }),
					delBtn,
				);
				box.append(errEl, actions);
				body.append(box);
			},
		}, { signal });
		dialogHandles.push(handle);
	};

	const spineLabel = (p: LearningPath): string => {
		if (p.sourceSpine.mode === "canonical") return `Canon · ${p.sourceSpine.references[0]?.title ?? "Reference"}`;
		if (p.sourceSpine.mode === "uploaded") return `Uploaded · ${p.sourceSpine.sources[0]?.name ?? "Corpus"}`;
		return `Reading · ${p.sourceSpine.readings[0]?.title ?? "Twig Reading"}`;
	};

	let chipRowEl: HTMLElement | null = null;
	let gridHostEl: HTMLElement | null = null;
	let sortWrapEl: HTMLElement | null = null;
	let shellMounted = false;

	const renderChipsAndGrid = () => {
		if (!chipRowEl || !gridHostEl || !sortWrapEl || disposed || signal.aborted) return;
		const paths = latestPaths;

		sortWrapEl.replaceChildren(
			segmentedControl<SortKey>(
				doc,
				"Sort learning paths",
				[{ value: "updated", label: "Recently updated" }, { value: "title", label: "Title A–Z" }],
				sortKey,
				(next) => { sortKey = next; renderChipsAndGrid(); },
			),
		);

		// Folder & tag chips
		const folders = new Map<string, number>();
		let unfiledCount = 0;
		const tags = new Map<string, { label: string; count: number }>();
		for (const p of paths) {
			if (p.folder) folders.set(p.folder, (folders.get(p.folder) ?? 0) + 1);
			else unfiledCount++;
			for (const t of p.tags ?? []) {
				const key = t.toLowerCase();
				const cur = tags.get(key);
				tags.set(key, { label: cur?.label ?? t, count: (cur?.count ?? 0) + 1 });
			}
		}

		chipRowEl.replaceChildren();
		const hasActiveFilter = activeFolder !== "" || activeTag !== null;
		if (folders.size > 0 || tags.size > 0 || hasActiveFilter) {
			chipRowEl.hidden = false;
			chipRowEl.append(chipButton(doc, "All paths", !hasActiveFilter, () => { activeFolder = ""; activeTag = null; renderChipsAndGrid(); }, paths.length));
			for (const [f, count] of [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
				chipRowEl.append(chipButton(doc, f, activeFolder === f, () => { activeFolder = activeFolder === f ? "" : f; renderChipsAndGrid(); }, count));
			}
			if (folders.size > 0 && unfiledCount > 0) {
				chipRowEl.append(chipButton(doc, "Unfiled", activeFolder === UNFILED, () => { activeFolder = activeFolder === UNFILED ? "" : UNFILED; renderChipsAndGrid(); }, unfiledCount));
			}
			for (const [key, info] of [...tags.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label))) {
				chipRowEl.append(chipButton(doc, `#${info.label}`, activeTag === key, () => { activeTag = activeTag === key ? null : key; renderChipsAndGrid(); }, info.count));
			}
		} else {
			chipRowEl.hidden = true;
		}

		const gridHost = gridHostEl;
		gridHost.replaceChildren();
			const q = searchQuery.trim().toLowerCase();
			const filtered = paths.filter((p) => {
				if (activeFolder === UNFILED && p.folder) return false;
				if (activeFolder && activeFolder !== UNFILED && p.folder !== activeFolder) return false;
				if (activeTag && !(p.tags ?? []).some((t) => t.toLowerCase() === activeTag)) return false;
				if (!q) return true;
				return (
					p.title.toLowerCase().includes(q)
					|| p.goal.toLowerCase().includes(q)
					|| spineLabel(p).toLowerCase().includes(q)
					|| (p.tags ?? []).some((t) => t.toLowerCase().includes(q))
				);
			}).sort((a, b) => sortKey === "title"
				? a.title.localeCompare(b.title)
				: b.updatedAt.localeCompare(a.updatedAt));

			if (paths.length === 0) {
				const empty = el(doc, "div", "lp-empty-card lh-enter-rise");
				empty.append(
					el(doc, "h2", "lp-empty-title", "Design your first source-grounded learning path"),
					el(doc, "p", "lp-muted", "Anchor a curriculum to a canonical textbook, uploaded PDF, or Twig Reading."),
					btn(doc, "Open Path Architect", () => cb.onNewPath(), { variant: "primary", size: "sm", icon: ICONS.spark }),
				);
				gridHost.append(empty);
				return;
			}

			if (filtered.length === 0) {
				gridHost.append(el(doc, "p", "lp-muted lp-empty-filter", "No learning paths match this filter."));
				return;
			}

			const grid = el(doc, "div", "lp-card-grid");
			for (const p of filtered) {
				const nodes = p.modules.flatMap((m) => m.nodes);
				const counts = nodeStateCounts(nodes);
				const unresolved = nodes.reduce((acc, n) => acc + n.errors.filter((e) => !e.resolved).length, 0);
				const pendingPivots = nodes.reduce((acc, n) => acc + n.pivotSuggestions.filter((ps) => ps.status === "pending").length, 0);
				const total = Math.max(1, nodes.length);

				const card = el(doc, "article", "lp-path-card lh-enter-rise");
				const mainClick = el(doc, "button", "lp-path-card-main");
				mainClick.type = "button";
				mainClick.addEventListener("click", () => cb.onOpenPath(p.id));

				const topRow = el(doc, "div", "lp-card-top");
				topRow.append(pill(doc, spineLabel(p), "lp-pill-neutral"));
				if (p.folder) topRow.append(pill(doc, p.folder, "lp-pill-subtle"));
				mainClick.append(topRow);

				mainClick.append(
					el(doc, "h2", "lp-card-title", p.title),
					el(doc, "p", "lp-card-goal", p.goal),
				);

				// Honest segmented inventory bar + explicit counts (never percentage pressure)
				const strip = el(doc, "div", "lp-dist-strip");
				strip.setAttribute("aria-label", `${counts.consolidated} consolidated, ${counts.in_progress} in progress, ${counts.unstarted} unstarted`);
				if (counts.consolidated > 0) {
					const seg = el(doc, "span", "lp-dist-seg is-consolidated");
					seg.style.width = `${(counts.consolidated / total) * 100}%`;
					strip.append(seg);
				}
				if (counts.in_progress > 0) {
					const seg = el(doc, "span", "lp-dist-seg is-progress");
					seg.style.width = `${(counts.in_progress / total) * 100}%`;
					strip.append(seg);
				}
				if (counts.unstarted > 0) {
					const seg = el(doc, "span", "lp-dist-seg is-unstarted");
					seg.style.width = `${(counts.unstarted / total) * 100}%`;
					strip.append(seg);
				}
				mainClick.append(strip);

				const metaRow = el(doc, "div", "lp-card-meta");
				metaRow.append(
					el(doc, "span", "lp-mono", `${counts.consolidated}/${nodes.length} consolidated · ${p.modules.length} mod`),
				);
				if (unresolved > 0) metaRow.append(pill(doc, `${unresolved} watchpoint${unresolved === 1 ? "" : "s"}`, "lp-pill-error"));
				if (pendingPivots > 0) metaRow.append(pill(doc, `${pendingPivots} pivot${pendingPivots === 1 ? "" : "s"}`, "lp-pill-warning"));
				mainClick.append(metaRow);

				if (p.tags?.length) {
					const tagRow = el(doc, "div", "lp-card-tags");
					for (const t of p.tags) tagRow.append(el(doc, "span", "lp-tag", `#${t}`));
					mainClick.append(tagRow);
				}

				const foot = el(doc, "footer", "lp-card-foot");
				foot.append(
					btn(doc, "Organize", () => openFilingDialog(p), { variant: "ghost", size: "xs", icon: ICONS.folder }),
					btn(doc, "Export JSON", async () => {
						try {
							const exp = await rpcCall(ctx, "paths.export", { pathId: p.id, format: "json" });
							downloadText(doc, exp.filename, exp.content, exp.mimeType);
						} catch (e) { cb.onError(describeError(e)); }
					}, { variant: "ghost", size: "xs" }),
					btn(doc, "Export MD", async () => {
						try {
							const exp = await rpcCall(ctx, "paths.export", { pathId: p.id, format: "markdown" });
							downloadText(doc, exp.filename, exp.content, exp.mimeType);
						} catch (e) { cb.onError(describeError(e)); }
					}, { variant: "ghost", size: "xs" }),
					btn(doc, "Delete", () => openDeleteDialog(p), { variant: "ghost", size: "xs", icon: ICONS.trash }),
				);

				card.append(mainClick, foot);
				grid.append(card);
			}
			gridHost.append(grid);
	};

	const render = (paths: readonly LearningPath[]) => {
		latestPaths = paths;
		if (disposed || signal.aborted) return;
		if (!shellMounted) {
			shellMounted = true;
			container.replaceChildren();
			const root = el(doc, "div", "lp-library");
			const header = el(doc, "header", "lp-lib-header");
			const titleCol = el(doc, "div", "lp-lib-title-col");
			titleCol.append(
				el(doc, "h1", "lp-editorial-title", "Learning Paths"),
				el(doc, "p", "lp-muted", "Source-grounded curricula with ungated mastery, error watchpoints, and interactive generative artifacts."),
			);
			const actions = el(doc, "div", "lp-lib-actions");
			actions.append(btn(doc, "New Path", () => cb.onNewPath(), { variant: "primary", size: "sm", icon: ICONS.plus }));
			header.append(titleCol, actions);
			root.append(header);

			const toolbar = el(doc, "div", "lp-lib-toolbar");
			const search = el(doc, "input", "lp-input lp-search-input");
			search.type = "search";
			search.placeholder = "Filter paths by title, goal, source, or tag…";
			search.value = searchQuery;
			search.setAttribute("aria-label", "Filter learning paths");
			search.addEventListener("input", () => {
				searchQuery = search.value;
				renderChipsAndGrid();
			});
			sortWrapEl = el(doc, "div", "lp-sort-wrap");
			toolbar.append(search, sortWrapEl);
			root.append(toolbar);

			chipRowEl = el(doc, "div", "lp-chip-row");
			root.append(chipRowEl);

			gridHostEl = el(doc, "div", "lp-lib-grid-host");
			root.append(gridHostEl);
			container.append(root);
		}
		renderChipsAndGrid();
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		closeDialogs();
		container.replaceChildren();
	};
	signal.addEventListener("abort", dispose, { once: true });

	return { render, dispose };
}
