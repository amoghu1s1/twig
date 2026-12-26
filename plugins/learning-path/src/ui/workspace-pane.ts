/** Docked Tab 2 — Path Workspace Ledger (verbatim learner notes, scoped file drop/pick, linked node inventory). */
import type { PluginFrontendContextV2, PluginWidgetHandle } from "learnharness-plugin-api";
import type { LearningPath, PathNode, WorkspaceItem, WorkspaceManifest } from "../core/schema.ts";
import { ICONS, btn, describeError, el, iconSpan, pill, rpcCall } from "./dom.ts";

export interface WorkspacePaneCallbacks {
	readonly onWorkspaceChanged: () => void;
	readonly onError: (msg: string | null) => void;
}

export interface WorkspacePaneHandle {
	render(path: LearningPath, activeNode: PathNode | null, manifest: WorkspaceManifest | null): void;
	invalidatePreview(itemId?: string): void;
	dispose(): void;
}

const CONVERTIBLE_RE = /\.(pdf|md|markdown|txt)$/i;

export function createWorkspacePane(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
	cb: WorkspacePaneCallbacks,
): WorkspacePaneHandle {
	const doc = container.ownerDocument;
	let handles: PluginWidgetHandle<unknown>[] = [];
	const expanded = new Set<string>();
	const previewCache = new Map<string, string | null>();
	let disposed = false;

	const clearHandles = () => {
		for (const h of handles.reverse()) h.dispose();
		handles = [];
	};

	const buildNodeCheckboxes = (dDoc: Document, path: LearningPath, checked: ReadonlySet<string>) => {
		const wrap = el(dDoc, "div", "lp-node-checks");
		const inputs: Array<{ id: string; box: HTMLInputElement }> = [];
		for (const mod of path.modules) {
			for (const n of mod.nodes) {
				const lbl = el(dDoc, "label", "lp-check-row");
				const box = el(dDoc, "input");
				box.type = "checkbox";
				box.checked = checked.has(n.id);
				lbl.append(box, el(dDoc, "span", "", `${n.title}`));
				wrap.append(lbl);
				inputs.push({ id: n.id, box });
			}
		}
		return { root: wrap, selected: () => inputs.filter((i) => i.box.checked).map((i) => i.id) };
	};

	const openAddNoteDialog = (path: LearningPath, activeNode: PathNode | null) => {
		let dlg: PluginWidgetHandle<unknown> | null = null;
		dlg = ctx.ui.openDialog({
			title: "Add Workspace Note",
			content: (body, dSig) => {
				const dDoc = body.ownerDocument;
				const stack = el(dDoc, "div", "lp-dialog-stack");
				stack.append(el(dDoc, "p", "lp-muted", "Stored verbatim as Markdown. Agents can only read notes linked to their active node."));
				const titleIn = el(dDoc, "input", "lp-input");
				titleIn.placeholder = "Note title";
				titleIn.setAttribute("aria-label", "Note title");
				const bodyIn = el(dDoc, "textarea", "lp-textarea");
				bodyIn.rows = 9;
				bodyIn.placeholder = "Write or paste Markdown verbatim…";
				bodyIn.setAttribute("aria-label", "Note Markdown content");
				const picker = buildNodeCheckboxes(dDoc, path, new Set(activeNode ? [activeNode.id] : []));
				const errEl = el(dDoc, "p", "lp-inline-error");
				errEl.hidden = true;
				const acts = el(dDoc, "div", "lp-dialog-actions");
				acts.append(
					btn(dDoc, "Cancel", () => dlg?.dispose(), { variant: "ghost", size: "sm" }),
					btn(dDoc, "Save Note", async () => {
						if (dSig.aborted) return;
						const title = titleIn.value.trim();
						const content = bodyIn.value;
						if (!title || !content.trim()) {
							errEl.textContent = "Provide both a title and Markdown content.";
							errEl.hidden = false;
							return;
						}
						try {
							const links = picker.selected().map((to) => ({ to, rel: "informs" as const }));
							await rpcCall(ctx, "workspace.saveNote", { pathId: path.id, title, content, links });
							dlg?.dispose();
							cb.onWorkspaceChanged();
						} catch (e) {
							errEl.textContent = describeError(e);
							errEl.hidden = false;
						}
					}, { variant: "primary", size: "sm" }),
				);
				stack.append(titleIn, bodyIn, el(dDoc, "span", "lp-field-label", "Link to nodes"), picker.root, errEl, acts);
				body.append(stack);
			},
		}, { signal });
		handles.push(dlg);
	};

	const openEditLinksDialog = (path: LearningPath, item: WorkspaceItem) => {
		let dlg: PluginWidgetHandle<unknown> | null = null;
		dlg = ctx.ui.openDialog({
			title: `Link "${item.title}"`,
			content: (body, dSig) => {
				const dDoc = body.ownerDocument;
				const stack = el(dDoc, "div", "lp-dialog-stack");
				const existingRelByTarget = new Map(item.links.map((l) => [l.to, l.rel] as const));
				const picker = buildNodeCheckboxes(dDoc, path, new Set(item.links.map((l) => l.to)));
				const defaultRel = item.kind === "source" ? "grounds" : item.kind === "session_artifact" ? "produced_by" : "informs";
				const errEl = el(dDoc, "p", "lp-inline-error");
				errEl.hidden = true;
				const acts = el(dDoc, "div", "lp-dialog-actions");
				acts.append(
					btn(dDoc, "Cancel", () => dlg?.dispose(), { variant: "ghost", size: "sm" }),
					btn(dDoc, "Update links", async () => {
						if (dSig.aborted) return;
						try {
							const links = picker.selected().map((to) => ({ to, rel: (existingRelByTarget.get(to) ?? defaultRel) as "grounds" | "informs" | "produced_by" }));
							await rpcCall(ctx, "workspace.setLinks", { pathId: path.id, itemId: item.id, links });
							dlg?.dispose();
							cb.onWorkspaceChanged();
						} catch (e) {
							errEl.textContent = describeError(e);
							errEl.hidden = false;
						}
					}, { variant: "primary", size: "sm" }),
				);
				stack.append(picker.root, errEl, acts);
				body.append(stack);
			},
		}, { signal });
		handles.push(dlg);
	};

	let ingestBusy = false;
	let ingestStatusText = "";
	const ingestFile = async (path: LearningPath, activeNode: PathNode | null, file: File, statusEl?: HTMLElement) => {
		if (ingestBusy) return;
		if (!CONVERTIBLE_RE.test(file.name)) {
			cb.onError("Only PDF, Markdown, or UTF-8 text files can be filed into the workspace.");
			return;
		}
		ingestBusy = true;
		ingestStatusText = `Converting ${file.name}…`;
		if (statusEl) statusEl.textContent = ingestStatusText;
		try {
			cb.onError(null);
			const converted = await ctx.documents.toMarkdown(file, { signal });
			const uploaded = await rpcCall(ctx, "sources.upload", { name: file.name, markdown: converted.markdown });
			const links = activeNode ? [{ to: activeNode.id, rel: "grounds" as const }] : [];
			await rpcCall(ctx, "workspace.saveSource", { pathId: path.id, sourceId: uploaded.reference.sourceId, title: file.name, links });
			if (converted.notices?.length) {
				ingestStatusText = `Filed "${file.name}" (${converted.notices.join("; ")})`;
			} else {
				ingestStatusText = `Filed "${file.name}"`;
			}
			if (statusEl) statusEl.textContent = ingestStatusText;
			cb.onWorkspaceChanged();
		} catch (e) {
			ingestStatusText = "";
			if (statusEl) statusEl.textContent = "Drop PDF or Markdown here to file into workspace";
			cb.onError(`File conversion failed: ${describeError(e)}`);
		} finally {
			ingestBusy = false;
		}
	};

	const render = (path: LearningPath, activeNode: PathNode | null, manifest: WorkspaceManifest | null) => {
		if (disposed || signal.aborted) return;
		clearHandles();
		container.replaceChildren();

		const root = el(doc, "div", "lp-workspace");
		const items = manifest?.items ?? [];
		const nodeTitles = new Map(path.modules.flatMap((m) => m.nodes.map((n) => [n.id, n.title])));

		// Header actions
		const head = el(doc, "div", "lp-list-row");
		head.append(
			el(doc, "span", "lp-mono lp-muted", `${items.length} item${items.length === 1 ? "" : "s"}`),
			btn(doc, "Add Note", () => openAddNoteDialog(path, activeNode), { variant: "primary", size: "xs", icon: ICONS.plus }),
			btn(doc, "Open Folder", () => {
				void rpcCall(ctx, "workspace.openExternal", { pathId: path.id })
					.then((res) => { if (!res.opened) cb.onError(res.error ?? "Could not open workspace folder."); })
					.catch((e) => cb.onError(describeError(e)));
			}, { variant: "ghost", size: "xs", icon: ICONS.folder }),
		);
		root.append(head);

		// Scoped filing strip (only this strip accepts file drops)
		const drop = el(doc, "div", "lp-drop-strip");
		const dropLabel = el(doc, "span", "lp-muted", ingestStatusText || "Drop PDF or Markdown here to file into workspace");
		const fileIn = el(doc, "input", "lp-sr-only");
		fileIn.type = "file";
		fileIn.accept = ".pdf,.md,.markdown,.txt,text/plain,text/markdown,application/pdf";
		fileIn.setAttribute("aria-label", "File PDF or Markdown into workspace");
		fileIn.addEventListener("change", () => {
			const f = fileIn.files?.[0];
			if (f) void ingestFile(path, activeNode, f, dropLabel);
			fileIn.value = "";
		});
		drop.append(
			iconSpan(doc, ICONS.upload),
			dropLabel,
			fileIn,
			btn(doc, "Select file…", () => fileIn.click(), { variant: "outline", size: "xs", disabled: ingestBusy }),
		);
		drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("is-armed"); });
		drop.addEventListener("dragleave", (e) => {
			const related = e.relatedTarget as Node | null;
			if (related && drop.contains(related)) return;
			drop.classList.remove("is-armed");
		});
		drop.addEventListener("drop", (e) => {
			e.preventDefault();
			drop.classList.remove("is-armed");
			const f = e.dataTransfer?.files?.[0];
			if (f) void ingestFile(path, activeNode, f, dropLabel);
		});
		root.append(drop);

		if (items.length === 0) {
			root.append(el(doc, "p", "lp-muted lp-empty-filter", "No workspace material yet. Add a Markdown note, file a PDF, or save an artifact from a study session."));
			container.append(root);
			return;
		}

		const list = el(doc, "div", "lp-ws-list");
		for (const item of items) {
			const isOpen = expanded.has(item.id);
			const row = el(doc, "article", "lp-ws-item");
			const top = el(doc, "div", "lp-ws-item-head");
			const toggle = el(doc, "button", "lp-ws-toggle");
			toggle.type = "button";
			toggle.setAttribute("aria-expanded", String(isOpen));
			const iconSvg = item.kind === "source" ? ICONS.book : item.kind === "session_artifact" ? ICONS.spark : ICONS.note;
			toggle.append(iconSpan(doc, iconSvg), el(doc, "span", "lp-ws-title", item.title));
			toggle.addEventListener("click", () => {
				if (expanded.has(item.id)) expanded.delete(item.id);
				else expanded.add(item.id);
				render(path, activeNode, manifest);
			});

			const acts = el(doc, "div", "lp-row-actions");
			acts.append(
				pill(doc, item.kind.replace("_", " "), "lp-pill-subtle"),
				btn(doc, "Links", () => openEditLinksDialog(path, item), { variant: "ghost", size: "xs" }),
			);
			if (item.kind !== "source") {
				acts.append(btn(doc, "Editor", () => {
					void rpcCall(ctx, "workspace.openExternal", { pathId: path.id, itemId: item.id })
						.then((res) => { if (!res.opened) cb.onError(res.error ?? "Could not open item externally."); })
						.catch((e) => cb.onError(describeError(e)));
				}, { variant: "ghost", size: "xs", icon: ICONS.external }));
			}
			acts.append(btn(doc, "Delete", () => {
				void rpcCall(ctx, "workspace.deleteItem", { pathId: path.id, itemId: item.id })
					.then(() => { previewCache.delete(item.id); cb.onWorkspaceChanged(); })
					.catch((e) => cb.onError(describeError(e)));
			}, { variant: "ghost", size: "xs", icon: ICONS.trash }));

			top.append(toggle, acts);
			row.append(top);

			if (item.links.length > 0) {
				const linkRow = el(doc, "div", "lp-card-tags");
				for (const l of item.links) {
					linkRow.append(el(doc, "span", "lp-tag", `${l.rel}: ${nodeTitles.get(l.to) ?? l.to}`));
				}
				row.append(linkRow);
			}

			if (isOpen) {
				const preview = el(doc, "div", "lp-ws-preview");
				const mountContent = (md: string | null) => {
					preview.replaceChildren();
					if (!md) {
						preview.append(el(doc, "p", "lp-muted", "No readable content available."));
						return;
					}
					try {
						handles.push(ctx.ui.mountMarkdown(preview, { text: md }, { signal }));
					} catch {
						preview.append(el(doc, "pre", "lp-mono", md));
					}
				};
				if (previewCache.has(item.id)) {
					mountContent(previewCache.get(item.id) ?? null);
				} else {
					preview.append(el(doc, "p", "lp-muted", "Loading…"));
					void rpcCall(ctx, "workspace.readItem", { pathId: path.id, itemId: item.id }).then(({ content }) => {
						if (disposed || signal.aborted) return;
						previewCache.set(item.id, content);
						mountContent(content);
					}).catch((e) => { if (!disposed && !signal.aborted) preview.textContent = describeError(e); });
				}
				row.append(preview);
			}

			list.append(row);
		}
		root.append(list);
		container.append(root);
	};

	const invalidatePreview = (itemId?: string) => {
		if (itemId) previewCache.delete(itemId);
		else previewCache.clear();
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		clearHandles();
		container.replaceChildren();
	};
	signal.addEventListener("abort", dispose, { once: true });

	return { render, invalidatePreview, dispose };
}
