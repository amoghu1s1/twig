/** Docked Tab 1 — Node Inspector (Progression, Pivots, Sessions, Readings, Knowledge Graph, Artifacts, Errors & Twig Mistakes). */
import type { PluginFrontendContextV2, PluginWidgetHandle } from "learnharness-plugin-api";
import {
	ARTIFACT_CATALOG,
	ERROR_CATEGORIES,
	PROGRESSION_STATES,
	artifactCatalogEntry,
	formatSourceAnchor,
	type ArtifactType,
	type ChildSessionKind,
	type ErrorCategory,
	type LearningPath,
	type PathNode,
	type PivotSuggestion,
	type PluginConfig,
	type WorkspaceManifest,
} from "../core/schema.ts";
import { resolveNodeArtifact } from "../core/framework.ts";
import type { BridgeMistakeSummary, BridgeReadingSummary } from "../core/rpc-contract.ts";
import {
	ERROR_CATEGORY_META, ICONS, NODE_TYPE_META, PROGRESSION_META,
	btn, describeError, el, pill, rpcCall, segmentedControl,
} from "./dom.ts";

export interface NodeInspectorCallbacks {
	readonly onSelectNode: (nodeId: string) => void;
	readonly onDiscussPivot: (pivot: PivotSuggestion, node: PathNode) => void;
	readonly onDataChanged: () => void;
	readonly onError: (msg: string | null) => void;
}

export interface NodeInspectorHandle {
	render(path: LearningPath, node: PathNode | null, workspace: WorkspaceManifest | null, config: PluginConfig): void;
	dispose(): void;
}

export function createNodeInspector(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
	cb: NodeInspectorCallbacks,
): NodeInspectorHandle {
	const doc = container.ownerDocument;
	let widgetHandles: PluginWidgetHandle<unknown>[] = [];
	let disposed = false;
	let renderSeq = 0;
	let sessionBusy = false;
	let pickerHandle: PluginWidgetHandle<{ value: readonly string[]; onChange: (ids: readonly string[]) => void }> | null = null;
	let pickerNodeId: string | null = null;
	let pickerHostEl: HTMLElement | null = null;

	const clearHandles = (keepPicker = false) => {
		for (const h of widgetHandles.reverse()) h.dispose();
		widgetHandles = [];
		if (!keepPicker) {
			pickerHandle?.dispose();
			pickerHandle = null;
			pickerNodeId = null;
			pickerHostEl = null;
		}
	};

	const startChildSession = async (path: LearningPath, node: PathNode, kind: ChildSessionKind) => {
		if (sessionBusy || disposed || signal.aborted) return;
		sessionBusy = true;
		try {
			cb.onError(null);
			const prep = await rpcCall(ctx, "sessions.prepare", { pathId: path.id, nodeId: node.id, kind });
			const created = await ctx.app.createSession({ title: prep.title, kind, openingPrompt: prep.openingPrompt });
			try {
				await rpcCall(ctx, "sessions.link", { pathId: path.id, nodeId: node.id, chatId: created.chatId, kind, label: prep.title });
			} catch (linkErr) {
				throw new Error(`Session created (${created.chatId}) but could not be linked to this node: ${describeError(linkErr)}`);
			}
			cb.onDataChanged();
			ctx.app.openSession(created.chatId);
		} catch (e) {
			cb.onError(`Could not launch session: ${describeError(e)}`);
		} finally {
			sessionBusy = false;
		}
	};

	const openLinkExistingDialog = (path: LearningPath, node: PathNode) => {
		let dlg: PluginWidgetHandle<unknown> | null = null;
		dlg = ctx.ui.openDialog({
			title: `Link Existing Chat to "${node.title}"`,
			content: (body, dSig) => {
				const dDoc = body.ownerDocument;
				const stack = el(dDoc, "div", "lp-dialog-stack");
				const status = el(dDoc, "p", "lp-muted", "Loading available sessions…");
				const errEl = el(dDoc, "p", "lp-inline-error");
				errEl.hidden = true;
				const searchIn = el(dDoc, "input", "lp-input");
				searchIn.type = "search";
				searchIn.placeholder = "Filter sessions by title…";
				searchIn.setAttribute("aria-label", "Filter available sessions");
				const listEl = el(dDoc, "div", "lp-stack-sm");
				const acts = el(dDoc, "div", "lp-dialog-actions");
				acts.append(btn(dDoc, "Cancel", () => dlg?.dispose(), { variant: "ghost", size: "sm" }));
				stack.append(status, searchIn, listEl, errEl, acts);
				body.append(stack);
				void rpcCall(ctx, "sessions.available", { pathId: path.id }).then(({ sessions }) => {
					if (dSig.aborted) return;
					status.remove();
					const unlinked = sessions.filter((s) => !s.linkedTo);
					const renderList = () => {
						listEl.replaceChildren();
						const q = searchIn.value.trim().toLowerCase();
						const filtered = unlinked.filter((s) => !q || s.title.toLowerCase().includes(q));
						if (filtered.length === 0) {
							listEl.append(el(dDoc, "p", "lp-muted", unlinked.length === 0 ? "No unlinked Teaching or Practice chats available." : "No sessions match your filter."));
							return;
						}
						for (const s of filtered) {
							const row = el(dDoc, "div", "lp-list-row");
							let busy = false;
							const linkBtn = btn(dDoc, "Link", async () => {
								if (busy || dSig.aborted) return;
								busy = true;
								linkBtn.disabled = true;
								errEl.hidden = true;
								try {
									await rpcCall(ctx, "sessions.link", { pathId: path.id, nodeId: node.id, chatId: s.chatId, kind: s.kind, label: s.title });
									dlg?.dispose();
									cb.onDataChanged();
								} catch (e) {
									errEl.textContent = describeError(e);
									errEl.hidden = false;
								} finally {
									busy = false;
									linkBtn.disabled = false;
								}
							}, { variant: "primary", size: "xs" });
							row.append(
								el(dDoc, "span", "lp-grow-text", s.title),
								pill(dDoc, s.kind, "lp-pill-subtle"),
								linkBtn,
							);
							listEl.append(row);
						}
					};
					searchIn.addEventListener("input", renderList);
					renderList();
				}).catch((e) => {
					if (!dSig.aborted) status.textContent = describeError(e);
				});
			},
		}, { signal });
		widgetHandles.push(dlg);
	};

	const render = (path: LearningPath, node: PathNode | null, workspace: WorkspaceManifest | null, config: PluginConfig) => {
		if (disposed || signal.aborted) return;
		const seq = ++renderSeq;
		const sameNodePicker = Boolean(node && pickerHandle && pickerHostEl && pickerNodeId === node.id);
		clearHandles(sameNodePicker);
		container.replaceChildren();

		if (!node) {
			const empty = el(doc, "div", "lp-inspector-empty");
			empty.append(
				el(doc, "h3", "lp-section-heading", "Select a node"),
				el(doc, "p", "lp-muted", "Choose any node in the map to inspect its canonical anchor, launch Teaching or Practice sessions, link Twig Readings or Knowledge Graph concepts, and track error watchpoints."),
			);
			container.append(empty);
			return;
		}

		const root = el(doc, "div", "lp-inspector");
		const allNodes = path.modules.flatMap((m) => m.nodes);
		const nodeById = new Map(allNodes.map((n) => [n.id, n]));

		// 1. Header & Ungated Progression
		const head = el(doc, "header", "lp-inspector-head");
		const badgeRow = el(doc, "div", "lp-badge-row");
		badgeRow.append(pill(doc, NODE_TYPE_META[node.type].label, `lp-pill-type-${node.type}`));
		const unresolvedCount = node.errors.filter((e) => !e.resolved).length;
		if (unresolvedCount > 0) badgeRow.append(pill(doc, `${unresolvedCount} unresolved`, "lp-pill-error"));
		head.append(badgeRow, el(doc, "h2", "lp-inspector-title", node.title), el(doc, "p", "lp-inspector-goal", node.goal));

		const progCtrl = segmentedControl(
			doc,
			"Node progression",
			PROGRESSION_STATES.map((s) => ({ value: s, label: PROGRESSION_META[s].label })),
			node.progression,
			(next) => {
				void rpcCall(ctx, "paths.updateNode", { pathId: path.id, nodeId: node.id, progression: next })
					.then(() => cb.onDataChanged())
					.catch((e) => cb.onError(describeError(e)));
			},
		);
		head.append(progCtrl);
		root.append(head);

		// 2. Pending Advisory Pivots (never silently restructure)
		const pendingPivots = node.pivotSuggestions.filter((p) => p.status === "pending");
		for (const piv of pendingPivots) {
			const banner = el(doc, "section", "lp-pivot-banner lh-enter-pop");
			banner.append(
				el(doc, "div", "lp-pivot-head", `Advisory ${piv.proposalType} pivot: ${piv.title}`),
				el(doc, "p", "lp-muted", piv.rationale),
			);
			const pActs = el(doc, "div", "lp-row-actions");
			pActs.append(
				btn(doc, "Accept & insert node", () => {
					void rpcCall(ctx, "pivots.decide", { pathId: path.id, nodeId: node.id, pivotId: piv.id, decision: "accept" })
						.then(() => cb.onDataChanged())
						.catch((e) => cb.onError(describeError(e)));
				}, { variant: "primary", size: "xs" }),
				btn(doc, "Discuss with Architect", () => cb.onDiscussPivot(piv, node), { variant: "outline", size: "xs" }),
				btn(doc, "Dismiss", () => {
					void rpcCall(ctx, "pivots.decide", { pathId: path.id, nodeId: node.id, pivotId: piv.id, decision: "dismiss" })
						.then(() => cb.onDataChanged())
						.catch((e) => cb.onError(describeError(e)));
				}, { variant: "ghost", size: "xs" }),
			);
			banner.append(pActs);
			root.append(banner);
		}

		// 3. Teaching & Practice Child Sessions
		const sessSec = el(doc, "section", "lp-section");
		sessSec.append(el(doc, "h3", "lp-section-heading", "Study sessions"));
		const launchRow = el(doc, "div", "lp-row-actions");
		launchRow.append(
			btn(doc, "Start Teaching", () => { void startChildSession(path, node, "teaching"); }, { variant: "primary", size: "sm" }),
			btn(doc, "Start Practice", () => { void startChildSession(path, node, "practice"); }, { variant: "outline", size: "sm" }),
			btn(doc, "Link Existing…", () => openLinkExistingDialog(path, node), { variant: "ghost", size: "sm" }),
		);
		sessSec.append(launchRow);

		if (node.childSessions.length > 0) {
			const list = el(doc, "div", "lp-stack-sm");
			for (const link of node.childSessions) {
				const row = el(doc, "div", "lp-list-row");
				const openBtn = btn(doc, link.label, () => ctx.app.openSession(link.chatId), { variant: "ghost", size: "xs", icon: ICONS.external, className: "lp-grow-btn" });
				row.append(
					openBtn,
					pill(doc, link.kind, "lp-pill-subtle"),
					btn(doc, "Unlink", () => {
						void rpcCall(ctx, "sessions.unlink", { pathId: path.id, nodeId: node.id, chatId: link.chatId })
							.then(() => cb.onDataChanged())
							.catch((e) => cb.onError(describeError(e)));
					}, { variant: "ghost", size: "xs" }),
				);
				list.append(row);
			}
			sessSec.append(list);
		}
		root.append(sessSec);

		// 4. Source Anchor, Twig Reading Bridge & Light Pre-Reading
		const srcSec = el(doc, "section", "lp-section");
		srcSec.append(
			el(doc, "h3", "lp-section-heading", "Canonical anchor & reading"),
			el(doc, "p", "lp-mono lp-anchor-box", formatSourceAnchor(node.sourceAnchor)),
		);

		const readingRow = el(doc, "div", "lp-reading-bridge");
		const readingSelect = el(doc, "select", "lp-select");
		readingSelect.setAttribute("aria-label", "Linked Twig Reading");
		const noneOpt = el(doc, "option", "", "No linked Twig Reading") as HTMLOptionElement;
		noneOpt.value = "";
		readingSelect.append(noneOpt);
		const currentReadingId = node.readingId ?? node.sourceAnchor.readingId ?? "";
		if (currentReadingId) {
			const loadingOpt = el(doc, "option", "", "Loading linked reading…") as HTMLOptionElement;
			loadingOpt.value = currentReadingId;
			loadingOpt.selected = true;
			readingSelect.append(loadingOpt);
		}
		const openReadingBtn = btn(doc, "Open in Reader", () => {
			if (readingSelect.value) ctx.app.openReading(readingSelect.value);
		}, { variant: "outline", size: "xs", icon: ICONS.book, disabled: !currentReadingId });
		readingSelect.addEventListener("change", () => {
			const val = readingSelect.value || null;
			openReadingBtn.disabled = !val;
			void rpcCall(ctx, "paths.updateNode", { pathId: path.id, nodeId: node.id, readingId: val })
				.then(() => cb.onDataChanged())
				.catch((e) => cb.onError(describeError(e)));
		});
		readingRow.append(readingSelect, openReadingBtn);
		srcSec.append(readingRow);

		if (node.lightPreReading) {
			const pre = el(doc, "aside", "lp-callout");
			pre.append(el(doc, "strong", "", "Optional light pre-reading"), el(doc, "p", "lp-muted", node.lightPreReading));
			srcSec.append(pre);
		}
		root.append(srcSec);

		// 5. Knowledge Graph Concepts (read-only mountKnowledgePicker, kept mounted across onChange)
		const graphSec = el(doc, "section", "lp-section");
		graphSec.append(
			el(doc, "h3", "lp-section-heading", "Linked Knowledge Graph concepts"),
			el(doc, "p", "lp-muted", "Anchored read-only for private recall checks in linked sessions."),
		);
		const currentGraphIds = (node.graphConceptLinks ?? []).map((g) => g.nodeId);
		const makeOnChange = () => async (ids: readonly string[]) => {
			try {
				const { concepts } = await rpcCall(ctx, "bridge.graphConcepts", { ids: [...ids] });
				const byId = new Map(concepts.map((c) => [c.id, c.statement]));
				const links = ids.map((id) => ({ nodeId: id, label: (byId.get(id) ?? id).slice(0, 140) }));
				await rpcCall(ctx, "paths.updateNode", { pathId: path.id, nodeId: node.id, graphConceptLinks: links });
				cb.onDataChanged();
			} catch (e) { cb.onError(describeError(e)); }
		};
		if (sameNodePicker && pickerHostEl && pickerHandle) {
			graphSec.append(pickerHostEl);
			try { pickerHandle.update({ value: currentGraphIds, onChange: makeOnChange() }); } catch { /* ignore */ }
		} else {
			const pickerHost = el(doc, "div", "lp-knowledge-picker-host");
			graphSec.append(pickerHost);
			try {
				const h = ctx.ui.mountKnowledgePicker(pickerHost, {
					value: currentGraphIds,
					onChange: makeOnChange(),
				}, { signal }) as PluginWidgetHandle<{ value: readonly string[]; onChange: (ids: readonly string[]) => void }>;
				pickerHandle = h;
				pickerNodeId = node.id;
				pickerHostEl = pickerHost;
			} catch {
				pickerHost.append(el(doc, "p", "lp-muted", `${currentGraphIds.length} concept(s) linked.`));
			}
		}
		root.append(graphSec);

		// 6. Interleaved Prior Nodes
		if (node.interleavesNodeIds.length > 0) {
			const intSec = el(doc, "section", "lp-section");
			intSec.append(el(doc, "h3", "lp-section-heading", "Interleaved prior nodes"));
			const chips = el(doc, "div", "lp-chip-row");
			for (const priorId of node.interleavesNodeIds) {
				const prior = nodeById.get(priorId);
				if (!prior) continue;
				chips.append(btn(doc, prior.title, () => cb.onSelectNode(prior.id), { variant: "outline", size: "xs" }));
			}
			intSec.append(chips);
			root.append(intSec);
		}

		// 7. Generative Artifact Selector + Justification + Saved Session Artifacts
		const artSec = el(doc, "section", "lp-section");
		artSec.append(el(doc, "h3", "lp-section-heading", "Generative artifact"));
		const effective = resolveNodeArtifact(path, node, config);
		const inherited = resolveNodeArtifact(path, { ...node, artifactConfig: undefined }, config);
		const catalog = artifactCatalogEntry(effective.type);
		const inheritedCatalog = artifactCatalogEntry(inherited.type);
		const artSelect = el(doc, "select", "lp-select");
		artSelect.setAttribute("aria-label", "Generative artifact override");
		const inheritOpt = el(doc, "option", "", `Inherit default (${inheritedCatalog.label})`) as HTMLOptionElement;
		inheritOpt.value = "";
		artSelect.append(inheritOpt);
		for (const entry of ARTIFACT_CATALOG) {
			const o = el(doc, "option", "", entry.label) as HTMLOptionElement;
			o.value = entry.type;
			if (node.artifactConfig?.type === entry.type) o.selected = true;
			artSelect.append(o);
		}
		if (!node.artifactConfig) inheritOpt.selected = true;
		artSelect.addEventListener("change", () => {
			const val = artSelect.value ? { type: artSelect.value as ArtifactType } : null;
			void rpcCall(ctx, "paths.updateNode", { pathId: path.id, nodeId: node.id, artifactConfig: val })
				.then(() => cb.onDataChanged())
				.catch((e) => cb.onError(describeError(e)));
		});
		artSec.append(
			artSelect,
			el(doc, "p", "lp-muted lp-rationale", `Why: ${catalog.justification}`),
		);
		const savedArtifacts = (workspace?.items ?? []).filter((i) => i.kind === "session_artifact" && i.links.some((l) => l.to === node.id));
		if (savedArtifacts.length > 0) {
			const artList = el(doc, "div", "lp-stack-sm");
			for (const item of savedArtifacts) {
				artList.append(el(doc, "div", "lp-list-row", `${item.title} (${item.addedBy})`));
			}
			artSec.append(artList);
		}
		root.append(artSec);

		// 8. Error Ledger (5 cognitive root causes) + Read-Only Twig Mistakes
		const errSec = el(doc, "section", "lp-section");
		errSec.append(el(doc, "h3", "lp-section-heading", "Error watchpoints"));
		if (node.errors.length === 0) {
			errSec.append(el(doc, "p", "lp-muted", "No errors logged on this node."));
		} else {
			for (const entry of node.errors) {
				const card = el(doc, "div", `lp-error-entry${entry.resolved ? " is-resolved" : ""}`);
				const top = el(doc, "div", "lp-list-row");
				let entryBusy = false;
				const toggleBtn = btn(doc, entry.resolved ? "Reopen" : "Resolve", () => {
					if (entryBusy) return;
					entryBusy = true;
					toggleBtn.disabled = true;
					void rpcCall(ctx, "errors.update", { pathId: path.id, nodeId: node.id, action: "update", errorId: entry.id, resolved: !entry.resolved })
						.then(() => cb.onDataChanged())
						.catch((e) => cb.onError(describeError(e)))
						.finally(() => { entryBusy = false; toggleBtn.disabled = false; });
				}, { variant: "ghost", size: "xs" });
				const delBtn = btn(doc, "Delete", () => {
					if (entryBusy) return;
					entryBusy = true;
					delBtn.disabled = true;
					void rpcCall(ctx, "errors.update", { pathId: path.id, nodeId: node.id, action: "delete", errorId: entry.id })
						.then(() => cb.onDataChanged())
						.catch((e) => cb.onError(describeError(e)))
						.finally(() => { entryBusy = false; delBtn.disabled = false; });
				}, { variant: "ghost", size: "xs" });
				const noteBtn = btn(doc, entry.notes ? "Edit note" : "Add note", () => {
					let nDlg: PluginWidgetHandle<unknown> | null = null;
					nDlg = ctx.ui.openDialog({
						title: "Reflection note",
						content: (body, dSig) => {
							const dDoc = body.ownerDocument;
							const stack = el(dDoc, "div", "lp-dialog-stack");
							const ta = el(dDoc, "textarea", "lp-textarea");
							ta.rows = 4;
							ta.value = entry.notes ?? "";
							ta.placeholder = "What changed or what cue helps avoid this next time?";
							const errEl = el(dDoc, "p", "lp-inline-error");
							errEl.hidden = true;
							const acts = el(dDoc, "div", "lp-dialog-actions");
							acts.append(
								btn(dDoc, "Cancel", () => nDlg?.dispose(), { variant: "ghost", size: "sm" }),
								btn(dDoc, "Save", async () => {
									if (dSig.aborted) return;
									try {
										await rpcCall(ctx, "errors.update", { pathId: path.id, nodeId: node.id, action: "update", errorId: entry.id, notes: ta.value.trim() || null });
										nDlg?.dispose();
										cb.onDataChanged();
									} catch (e) {
										errEl.textContent = describeError(e);
										errEl.hidden = false;
									}
								}, { variant: "primary", size: "sm" }),
							);
							stack.append(ta, errEl, acts);
							body.append(stack);
						},
					}, { signal });
					widgetHandles.push(nDlg);
				}, { variant: "ghost", size: "xs" });
				top.append(
					pill(doc, ERROR_CATEGORY_META[entry.category], entry.resolved ? "lp-pill-subtle" : "lp-pill-error"),
					noteBtn,
					toggleBtn,
					delBtn,
				);
				card.append(top, el(doc, "p", "", entry.summary));
				if (entry.notes) card.append(el(doc, "p", "lp-muted", `Reflection: ${entry.notes}`));
				errSec.append(card);
			}
		}

		// Compact inline add-error form
		const addErrRow = el(doc, "div", "lp-inline-form");
		const catSel = el(doc, "select", "lp-select");
		catSel.setAttribute("aria-label", "Error root cause");
		for (const cat of ERROR_CATEGORIES) {
			const o = el(doc, "option", "", ERROR_CATEGORY_META[cat]) as HTMLOptionElement;
			o.value = cat;
			catSel.append(o);
		}
		const sumIn = el(doc, "input", "lp-input");
		sumIn.placeholder = "Log cognitive friction or misconception…";
		sumIn.setAttribute("aria-label", "Error summary");
		let addBusy = false;
		const submitAdd = () => {
			const summary = sumIn.value.trim();
			if (!summary || addBusy) return;
			addBusy = true;
			addBtn.disabled = true;
			void rpcCall(ctx, "errors.update", { pathId: path.id, nodeId: node.id, action: "add", category: catSel.value as ErrorCategory, summary })
				.then(() => { sumIn.value = ""; cb.onDataChanged(); })
				.catch((e) => cb.onError(describeError(e)))
				.finally(() => { addBusy = false; addBtn.disabled = false; });
		};
		const addBtn = btn(doc, "Log", submitAdd, { variant: "outline", size: "xs" });
		sumIn.addEventListener("keydown", (e) => {
			if (e.key === "Enter") { e.preventDefault(); submitAdd(); }
		});
		addErrRow.append(catSel, sumIn, addBtn);
		errSec.append(addErrRow);

		// Read-only Twig Mistakes cross-surface container
		const mistakesBox = el(doc, "div", "lp-mistakes-bridge");
		errSec.append(mistakesBox);
		root.append(errSec);
		container.append(root);

		// Async enrich Readings & Mistakes (fenced by renderSeq)
		void rpcCall(ctx, "bridge.listReadings", {}).then(({ readings }: { readings: readonly BridgeReadingSummary[] }) => {
			if (disposed || signal.aborted || seq !== renderSeq) return;
			readingSelect.replaceChildren(noneOpt);
			let foundCurrent = false;
			for (const r of readings) {
				const o = el(doc, "option", "", r.title) as HTMLOptionElement;
				o.value = r.id;
				if (r.id === currentReadingId) { o.selected = true; foundCurrent = true; }
				readingSelect.append(o);
			}
			if (currentReadingId && !foundCurrent) {
				const missingOpt = el(doc, "option", "", `Missing reading (${currentReadingId})`) as HTMLOptionElement;
				missingOpt.value = currentReadingId;
				missingOpt.selected = true;
				readingSelect.append(missingOpt);
				openReadingBtn.disabled = true;
			} else {
				openReadingBtn.disabled = !readingSelect.value;
			}
		}).catch(() => {});

		if (node.childSessions.length > 0) {
			void rpcCall(ctx, "bridge.nodeMistakes", { pathId: path.id, nodeId: node.id }).then(({ mistakes }: { mistakes: readonly BridgeMistakeSummary[] }) => {
				if (disposed || signal.aborted || seq !== renderSeq || mistakes.length === 0) return;
				const mHead = el(doc, "div", "lp-list-row");
				mHead.append(
					el(doc, "span", "lp-field-label", `Related Twig Mistakes (${mistakes.length})`),
					btn(doc, "Open Mistakes", () => ctx.app.openMistakes(), { variant: "ghost", size: "xs", icon: ICONS.external }),
				);
				mistakesBox.append(mHead);
				for (const m of mistakes.slice(0, 6)) {
					const row = el(doc, "div", "lp-mistake-row");
					row.append(
						pill(doc, m.topic ?? "mistake", "lp-pill-subtle"),
						el(doc, "span", "lp-muted", m.summary),
					);
					mistakesBox.append(row);
				}
			}).catch(() => {});
		}
	};

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		clearHandles();
		container.replaceChildren();
	};
	signal.addEventListener("abort", dispose, { once: true });

	return { render, dispose };
}
