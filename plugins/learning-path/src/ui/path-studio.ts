/** Two-level Paths Library <-> Path Studio shell with non-destructive incremental updates & SSE sync. */
import type { PluginFrontendContextV2, PluginWidgetHandle } from "learnharness-plugin-api";
import {
	defaultPluginConfig,
	type LearningPath,
	type PathNode,
	type PivotSuggestion,
	type PluginConfig,
	type WorkspaceManifest,
} from "../core/schema.ts";
import { STREAM_RPC_NAME } from "../core/rpc-contract.ts";
import {
	EVENT_ARCHITECT_CHANGED, EVENT_BRIDGE_CHANGED, EVENT_PATHS_CHANGED,
	EVENT_SETTINGS_CHANGED, EVENT_WORKSPACE_CHANGED, type ArchitectProgress,
} from "../core/topics.ts";
import {
	ICONS, btn, consumeHubTarget, describeError, downloadText, el, nodeStateCounts, peekHubTarget, pill, rpcCall, segmentedControl,
} from "./dom.ts";
import { createLibraryView, type LibraryViewHandle } from "./library-view.ts";
import { createTopologyMap, type StudioViewMode, type TopologyMapHandle } from "./topology-map.ts";
import { createNodeInspector, type NodeInspectorHandle } from "./node-inspector.ts";
import { createWorkspacePane, type WorkspacePaneHandle } from "./workspace-pane.ts";
import { createArchitectPane, type ArchitectPaneHandle } from "./architect-pane.ts";

type RightTab = "node" | "workspace" | "architect";
const NARROW_BREAKPOINT = 1100;

export function mountPathHub(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
): () => void {
	const doc = container.ownerDocument;
	const win = doc.defaultView;
	const root = el(doc, "div", "lp-hub");
	const errorBar = el(doc, "div", "lp-hub-error");
	errorBar.setAttribute("role", "alert");
	errorBar.hidden = true;
	const stage = el(doc, "div", "lp-stage");
	root.append(errorBar, stage);
	container.append(root);

	let screen: "library" | "studio" = "library";
	let viewMode: StudioViewMode = "topology";
	let rightTab: RightTab = "node";
	let rightOpen = true;
	let paths: readonly LearningPath[] = [];
	let activePathId: string | null = null;
	let activePath: LearningPath | null = null;
	let activeWorkspace: WorkspaceManifest | null = null;
	let selectedNodeId: string | null = null;
	let config: PluginConfig = defaultPluginConfig();
	let disposed = false;
	let refreshSeq = 0;
	let streamActive = false;

	// Mounted shell references for incremental (non-destructive) updates (CRIT-06)
	let mountedKey = "";
	let libraryHandle: LibraryViewHandle | null = null;
	let mapHandle: TopologyMapHandle | null = null;
	let inspectorHandle: NodeInspectorHandle | null = null;
	let workspaceHandle: WorkspacePaneHandle | null = null;
	let architectRef: ArchitectPaneHandle | null = null;
	let surfaceHandle: PluginWidgetHandle<unknown> | null = null;
	let studioTitleEl: HTMLElement | null = null;
	let studioCountEl: HTMLElement | null = null;
	let viewModeWrapEl: HTMLElement | null = null;
	let studioInspectorBtn: HTMLButtonElement | null = null;
	let studioGridEl: HTMLElement | null = null;
	let dockEl: HTMLElement | null = null;
	let tabHeaderEl: HTMLElement | null = null;
	let nodeTabHost: HTMLElement | null = null;
	let workspaceTabHost: HTMLElement | null = null;
	let architectTabHost: HTMLElement | null = null;
	let activeArchChatId: string | null = null;
	let architectLoadedKey: string | null = null;
	let mountedInNarrow: boolean | null = null;
	let childDisposers: Array<() => void> = [];

	const showError = (msg: string | null) => {
		if (disposed || signal.aborted) return;
		errorBar.textContent = msg ?? "";
		errorBar.hidden = !msg;
	};

	const isNarrow = () => (win?.innerWidth ?? 1440) < NARROW_BREAKPOINT;

	const findActiveNode = (): PathNode | null => {
		if (!activePath || !selectedNodeId) return null;
		return activePath.modules.flatMap((m) => m.nodes).find((n) => n.id === selectedNodeId) ?? null;
	};

	const clearStage = () => {
		activeArchChatId = architectRef?.activeChatId() ?? activeArchChatId;
		surfaceHandle?.dispose();
		surfaceHandle = null;
		libraryHandle?.dispose();
		libraryHandle = null;
		mapHandle?.dispose();
		mapHandle = null;
		inspectorHandle?.dispose();
		inspectorHandle = null;
		workspaceHandle?.dispose();
		workspaceHandle = null;
		architectRef?.dispose();
		architectRef = null;
		for (const d of childDisposers.reverse()) { try { d(); } catch { /* ignore */ } }
		childDisposers = [];
		studioTitleEl = null;
		studioCountEl = null;
		viewModeWrapEl = null;
		studioInspectorBtn = null;
		studioGridEl = null;
		dockEl = null;
		tabHeaderEl = null;
		nodeTabHost = null;
		workspaceTabHost = null;
		architectTabHost = null;
		architectLoadedKey = null;
		mountedKey = "";
		mountedInNarrow = null;
		stage.replaceChildren();
	};

	const updateViewModeControl = () => {
		if (!viewModeWrapEl) return;
		viewModeWrapEl.replaceChildren(
			segmentedControl<StudioViewMode>(
				doc,
				"Path layout view",
				[{ value: "topology", label: "Topology" }, { value: "lanes", label: "Lanes" }],
				viewMode,
				(next) => {
					viewMode = next;
					updateViewModeControl();
					if (activePath && mapHandle) mapHandle.render(activePath, viewMode, selectedNodeId);
				},
			),
		);
	};

	const updateTabHeader = () => {
		if (!tabHeaderEl || !activePath) return;
		tabHeaderEl.replaceChildren();
		const wsCount = activeWorkspace?.items.length ?? 0;
		const tabCtrl = segmentedControl<RightTab>(
			doc,
			"Inspector panel tab",
			[
				{ value: "node", label: "Node" },
				{ value: "workspace", label: `Workspace (${wsCount})` },
				{ value: "architect", label: "Architect" },
			],
			rightTab,
			(next) => {
				rightTab = next;
				syncStudioView();
			},
		);
		tabHeaderEl.append(tabCtrl);
		if (!mountedInNarrow) {
			tabHeaderEl.append(
				btn(doc, "", () => {
					rightOpen = false;
					syncStudioView();
				}, { variant: "ghost", size: "xs", icon: ICONS.close, title: "Close inspector" }),
			);
		}
	};

	const syncRightTabPanels = () => {
		if (!nodeTabHost || !workspaceTabHost || !architectTabHost) return;
		const showNode = Boolean(activePath) && rightTab === "node";
		const showWs = Boolean(activePath) && rightTab === "workspace";
		const showArch = !activePath || rightTab === "architect";
		nodeTabHost.hidden = !showNode;
		workspaceTabHost.hidden = !showWs;
		architectTabHost.hidden = !showArch;
		updateTabHeader();

		if (showNode && activePath && inspectorHandle) {
			inspectorHandle.render(activePath, findActiveNode(), activeWorkspace, config);
		}
		if (showWs && activePath && workspaceHandle) {
			workspaceHandle.render(activePath, findActiveNode(), activeWorkspace);
		}
		if (showArch && architectRef) {
			const loadKey = `${activePath?.id ?? "__new__"}:${activeArchChatId ?? ""}`;
			if (architectLoadedKey !== loadKey) {
				architectLoadedKey = loadKey;
				void architectRef.loadForPath(activePath, activeArchChatId);
			}
		}
	};

	const mountDockContents = (paneBody: HTMLElement, subSig: AbortSignal) => {
		if (activePath) {
			tabHeaderEl = el(doc, "div", "lp-dock-header");
			paneBody.append(tabHeaderEl);
		} else {
			tabHeaderEl = null;
		}
		const contentWrap = el(doc, "div", "lp-dock-content");
		nodeTabHost = el(doc, "div", "lp-tab-panel");
		workspaceTabHost = el(doc, "div", "lp-tab-panel");
		architectTabHost = el(doc, "div", "lp-tab-panel");
		contentWrap.append(nodeTabHost, workspaceTabHost, architectTabHost);
		paneBody.append(contentWrap);

		if (activePath) {
			inspectorHandle = createNodeInspector(ctx, nodeTabHost, subSig, {
				onSelectNode: (id) => {
					selectedNodeId = id;
					mapHandle?.setSelected(id);
					if (rightTab === "node" && activePath) inspectorHandle?.render(activePath, findActiveNode(), activeWorkspace, config);
					if (rightTab === "workspace" && activePath) workspaceHandle?.render(activePath, findActiveNode(), activeWorkspace);
				},
				onDiscussPivot: (piv: PivotSuggestion, node: PathNode) => {
					rightTab = "architect";
					rightOpen = true;
					syncStudioView();
					architectRef?.prefillPrompt(`Let's discuss the pending ${piv.proposalType} pivot "${piv.title}" suggested for node "${node.title}": ${piv.rationale}`);
				},
				onDataChanged: () => { void refreshAll(); },
				onError: showError,
			});
			workspaceHandle = createWorkspacePane(ctx, workspaceTabHost, subSig, {
				onWorkspaceChanged: () => { void refreshAll(); },
				onError: showError,
			});
		} else {
			inspectorHandle = null;
			workspaceHandle = null;
		}
		architectRef = createArchitectPane(ctx, architectTabHost, subSig, {
			onPathChanged: () => { void refreshAll(); },
			onError: showError,
		});
		syncRightTabPanels();
	};

	const syncStudioHeader = () => {
		if (studioTitleEl) studioTitleEl.textContent = activePath?.title ?? "New Learning Path";
		if (studioCountEl && activePath) {
			const allNodes = activePath.modules.flatMap((m) => m.nodes);
			const counts = nodeStateCounts(allNodes);
			studioCountEl.textContent = `${counts.consolidated}/${allNodes.length} consolidated`;
		}
		if (studioInspectorBtn) {
			studioInspectorBtn.textContent = rightOpen ? "Hide Inspector" : "Inspector";
			studioInspectorBtn.className = `lp-btn lp-btn-xs lp-btn-${rightOpen ? "outline" : "primary"}`;
		}
	};

	const mountDockOrSurface = (narrow: boolean) => {
		if (!studioGridEl || !activePath) return;
		studioGridEl.classList.toggle("has-dock", rightOpen && !narrow);
		if (!rightOpen) {
			surfaceHandle?.dispose();
			surfaceHandle = null;
			dockEl?.remove();
			dockEl = null;
			inspectorHandle?.dispose(); inspectorHandle = null;
			workspaceHandle?.dispose(); workspaceHandle = null;
			architectRef?.dispose(); architectRef = null;
			tabHeaderEl = null; nodeTabHost = null; workspaceTabHost = null; architectTabHost = null;
			architectLoadedKey = null;
			mountedInNarrow = narrow;
			return;
		}
		if (narrow) {
			dockEl?.remove();
			dockEl = null;
			mountedInNarrow = true;
			surfaceHandle = ctx.ui.openSurface({
				title: activePath.title,
				background: "dimmed",
				onClose: () => {
					rightOpen = false;
					syncStudioView();
				},
				content: (surfaceContainer, surfSig) => {
					const pane = el(surfaceContainer.ownerDocument, "div", "lp-surface-dock");
					surfaceContainer.append(pane);
					mountDockContents(pane, surfSig);
				},
			}, { signal });
		} else {
			surfaceHandle?.dispose();
			surfaceHandle = null;
			mountedInNarrow = false;
			dockEl = el(doc, "aside", "lp-studio-dock lh-enter-rise");
			dockEl.setAttribute("aria-label", "Path inspector, workspace, and architect");
			mountDockContents(dockEl, signal);
			studioGridEl.append(dockEl);
		}
	};

	const desiredMountKey = (): string => {
		if (screen === "library") return "library";
		return `studio:${activePath?.id ?? "__new__"}`;
	};

	const syncStudioView = (opts: { updateMap?: boolean; updateInspector?: boolean; updateWorkspace?: boolean } = {}) => {
		if (disposed || signal.aborted) return;
		const key = desiredMountKey();
		const narrow = isNarrow();

		if (key !== mountedKey) {
			clearStage();
			mountedKey = key;

			if (screen === "library") {
				libraryHandle = createLibraryView(ctx, stage, signal, {
					onOpenPath: (id) => openPath(id),
					onNewPath: () => openNewPathArchitect(),
					onPathsChanged: () => { void refreshAll(); },
					onError: showError,
				});
				libraryHandle.render(paths);
				return;
			}

			// Level 2 — Path Studio shell
			const studio = el(doc, "div", "lp-studio");
			const header = el(doc, "header", "lp-studio-header");
			const left = el(doc, "div", "lp-studio-header-left");
			studioTitleEl = el(doc, "h1", "lp-studio-title", activePath?.title ?? "New Learning Path");
			left.append(
				btn(doc, "Library", () => {
					screen = "library";
					activePath = null;
					activePathId = null;
					syncStudioView();
				}, { variant: "ghost", size: "sm", icon: ICONS.back }),
				studioTitleEl,
			);

			const right = el(doc, "div", "lp-studio-header-right");
			if (activePath) {
				const allNodes = activePath.modules.flatMap((m) => m.nodes);
				const counts = nodeStateCounts(allNodes);
				studioCountEl = pill(doc, `${counts.consolidated}/${allNodes.length} consolidated`, "lp-pill-neutral");
				studioInspectorBtn = btn(doc, rightOpen ? "Hide Inspector" : "Inspector", () => {
					rightOpen = !rightOpen;
					mountDockOrSurface(isNarrow());
					syncStudioHeader();
				}, { variant: rightOpen ? "outline" : "primary", size: "xs" });
				viewModeWrapEl = el(doc, "div", "lp-view-mode-wrap");
				updateViewModeControl();
				right.append(
					studioCountEl,
					viewModeWrapEl,
					btn(doc, "Export JSON", async () => {
						if (!activePath) return;
						try {
							const exp = await rpcCall(ctx, "paths.export", { pathId: activePath.id, format: "json" });
							downloadText(doc, exp.filename, exp.content, exp.mimeType);
						} catch (e) { showError(describeError(e)); }
					}, { variant: "ghost", size: "xs" }),
					btn(doc, "Export MD", async () => {
						if (!activePath) return;
						try {
							const exp = await rpcCall(ctx, "paths.export", { pathId: activePath.id, format: "markdown" });
							downloadText(doc, exp.filename, exp.content, exp.mimeType);
						} catch (e) { showError(describeError(e)); }
					}, { variant: "ghost", size: "xs" }),
					studioInspectorBtn,
				);
			}
			header.append(left, right);
			studio.append(header);

			studioGridEl = el(doc, "div", `lp-studio-grid${rightOpen && !narrow && activePath ? " has-dock" : ""}`);
			if (activePath) {
				const mapHost = el(doc, "div", "lp-studio-main");
				mapHandle = createTopologyMap(mapHost, signal, (nodeId) => {
					selectedNodeId = nodeId;
					rightTab = "node";
					if (!rightOpen) {
						rightOpen = true;
						mountDockOrSurface(isNarrow());
						syncStudioHeader();
					} else {
						syncRightTabPanels();
					}
					mapHandle?.setSelected(nodeId);
				});
				mapHandle.render(activePath, viewMode, selectedNodeId);
				studioGridEl.append(mapHost);
				mountDockOrSurface(narrow);
			} else {
				const soloArch = el(doc, "div", "lp-studio-solo-architect");
				mountedInNarrow = false;
				mountDockContents(soloArch, signal);
				studioGridEl.append(soloArch);
			}

			studio.append(studioGridEl);
			stage.append(studio);
			return;
		}

		// Same screen/path already mounted — update in place without tearing down DOM or losing drafts/focus!
		if (screen === "library") {
			libraryHandle?.render(paths);
			return;
		}

		syncStudioHeader();
		if (activePath) {
			if (mountedInNarrow !== narrow) {
				activeArchChatId = architectRef?.activeChatId() ?? activeArchChatId;
				mountDockOrSurface(narrow);
			} else if (rightOpen && !dockEl && !surfaceHandle) {
				mountDockOrSurface(narrow);
			} else if (!rightOpen && (dockEl || surfaceHandle)) {
				mountDockOrSurface(narrow);
			}
			if (opts.updateMap !== false && mapHandle) {
				mapHandle.render(activePath, viewMode, selectedNodeId);
			}
			if (rightOpen) {
				if (opts.updateInspector !== false || opts.updateWorkspace !== false) {
					syncRightTabPanels();
				}
			}
		} else if (rightTab === "architect" && architectRef) {
			syncRightTabPanels();
		}
	};

	const refreshAll = async (opts: { preserveScreen?: boolean; selectCreatedPathId?: string; configOnly?: boolean; invalidateWsItemId?: string } = {}) => {
		const { preserveScreen = true, selectCreatedPathId, configOnly = false, invalidateWsItemId } = opts;
		if (disposed || signal.aborted) return;
		const seq = ++refreshSeq;
		try {
			if (configOnly) {
				const cfgRes = await rpcCall(ctx, "settings.get", {});
				if (disposed || signal.aborted || seq !== refreshSeq) return;
				config = cfgRes.config;
				if (screen === "studio" && rightTab === "architect") return;
				syncStudioView({ updateMap: false, updateWorkspace: false });
				return;
			}

			const [listRes, cfgRes] = await Promise.all([
				rpcCall(ctx, "paths.list", {}),
				rpcCall(ctx, "settings.get", {}),
			]);
			if (disposed || signal.aborted || seq !== refreshSeq) return;
			paths = listRes.paths;
			config = cfgRes.config;

			const pendingTarget = peekHubTarget();
			let nextScreen = screen;
			let nextPathId = activePathId;
			let nextNodeId = selectedNodeId;
			let nextRightTab = rightTab;
			let nextRightOpen = rightOpen;
			let consumingTarget = false;

			if (pendingTarget) {
				nextPathId = pendingTarget.pathId;
				nextNodeId = pendingTarget.nodeId ?? null;
				nextScreen = "studio";
				nextRightTab = "node";
				nextRightOpen = true;
				consumingTarget = true;
			} else if (selectCreatedPathId && screen === "studio" && !activePathId) {
				nextPathId = selectCreatedPathId;
				nextNodeId = null;
				nextRightTab = "architect";
				nextRightOpen = true;
			}

			if (nextScreen === "studio" && nextPathId) {
				const found = paths.find((p) => p.id === nextPathId);
				if (found) {
					const detail = await rpcCall(ctx, "paths.get", { pathId: found.id });
					if (disposed || signal.aborted || seq !== refreshSeq) return;
					if (consumingTarget) consumeHubTarget();
					screen = nextScreen;
					activePathId = nextPathId;
					rightTab = nextRightTab;
					rightOpen = nextRightOpen;
					activePath = detail.path;
					activeWorkspace = detail.workspace;
					const allNodes = activePath.modules.flatMap((m) => m.nodes);
					selectedNodeId = nextNodeId && allNodes.some((n) => n.id === nextNodeId)
						? nextNodeId
						: (allNodes[0]?.id ?? null);
				} else {
					if (consumingTarget) consumeHubTarget();
					if (preserveScreen) {
						screen = "library";
						activePathId = null;
						activePath = null;
						activeWorkspace = null;
					}
				}
			}
			if (invalidateWsItemId !== undefined) {
				workspaceHandle?.invalidatePreview(invalidateWsItemId || undefined);
			}
			activeArchChatId = architectRef?.activeChatId() ?? activeArchChatId;
			syncStudioView();
		} catch (e) {
			if (seq === refreshSeq) showError(describeError(e));
		}
	};

	const openPath = (pathId: string, nodeId?: string) => {
		activePathId = pathId;
		selectedNodeId = nodeId ?? null;
		activeArchChatId = null;
		screen = "studio";
		rightTab = "node";
		rightOpen = true;
		void refreshAll();
	};

	const openNewPathArchitect = () => {
		screen = "studio";
		activePathId = null;
		activePath = null;
		activeWorkspace = null;
		selectedNodeId = null;
		activeArchChatId = null;
		rightTab = "architect";
		rightOpen = true;
		syncStudioView();
	};

	const handleDataEvent = (kind: string, data: unknown) => {
		if (disposed || signal.aborted) return;
		if (kind === "architect") {
			const d = data as ArchitectProgress | undefined;
			if (d?.id) architectRef?.onProgress(d);
			return;
		}
		if (kind === "settings") {
			void refreshAll({ configOnly: true });
			return;
		}
		if (kind === "paths") {
			const d = data as { pathId?: string; reason?: string } | undefined;
			void refreshAll({ selectCreatedPathId: d?.reason === "architect" ? d.pathId : undefined });
			return;
		}
		if (kind === "workspace") {
			const d = data as { pathId?: string; itemId?: string } | undefined;
			if (screen === "studio" && !activePathId && rightTab === "architect") return;
			void refreshAll({ invalidateWsItemId: d?.itemId ?? "" });
			return;
		}
		if (kind === "bridge") {
			if (screen === "studio" && !activePathId && rightTab === "architect") return;
			void refreshAll();
		}
	};

	// Live SSE stream subscription (ctx.stream); falls back to ctx.onNotification only when stream is inactive (HIGH-04)
	const startStream = async () => {
		if (typeof ctx.stream !== "function") return;
		try {
			for await (const chunk of ctx.stream(STREAM_RPC_NAME, {}, { signal })) {
				if (disposed || signal.aborted) break;
				streamActive = true;
				if (chunk.event === "ready") continue;
				if (chunk.event === "architect.progress") handleDataEvent("architect", chunk.data);
				else if (chunk.event === "paths.changed") handleDataEvent("paths", chunk.data);
				else if (chunk.event === "workspace.changed") handleDataEvent("workspace", chunk.data);
				else if (chunk.event === "settings.changed") handleDataEvent("settings", chunk.data);
				else if (chunk.event === "bridge.changed") handleDataEvent("bridge", chunk.data);
			}
		} catch { /* fallback notifications stay active */ }
		finally { streamActive = false; }
	};
	void startStream();

	const unsubNotif = ctx.onNotification((n) => {
		if (streamActive) return;
		if (n.topic === EVENT_ARCHITECT_CHANGED) handleDataEvent("architect", n.data);
		else if (n.topic === EVENT_PATHS_CHANGED) handleDataEvent("paths", n.data);
		else if (n.topic === EVENT_WORKSPACE_CHANGED) handleDataEvent("workspace", n.data);
		else if (n.topic === EVENT_SETTINGS_CHANGED) handleDataEvent("settings", n.data);
		else if (n.topic === EVENT_BRIDGE_CHANGED) handleDataEvent("bridge", n.data);
	});
	const unsubResync = ctx.onResync(() => { void refreshAll(); });

	let lastNarrow = isNarrow();
	const onResize = () => {
		const nowNarrow = isNarrow();
		if (nowNarrow !== lastNarrow) {
			lastNarrow = nowNarrow;
			if (screen === "studio" && rightOpen && activePath) {
				syncStudioView({ updateMap: true, updateInspector: false, updateWorkspace: false });
			}
		}
	};
	win?.addEventListener("resize", onResize);

	void refreshAll();

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		win?.removeEventListener("resize", onResize);
		unsubNotif();
		unsubResync();
		clearStage();
		container.replaceChildren();
	};
	signal.addEventListener("abort", dispose, { once: true });

	return dispose;
}
