/** Two-level Paths Library <-> Path Studio shell with SSE stream sync and <1100px ctx.ui.openSurface collapse. */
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
	EVENT_SETTINGS_CHANGED, EVENT_WORKSPACE_CHANGED,
} from "../core/topics.ts";
import {
	ICONS, btn, consumeHubTarget, describeError, downloadText, el, nodeStateCounts, pill, rpcCall, segmentedControl,
} from "./dom.ts";
import { createLibraryView } from "./library-view.ts";
import { createTopologyMap, type StudioViewMode } from "./topology-map.ts";
import { createNodeInspector } from "./node-inspector.ts";
import { createWorkspacePane } from "./workspace-pane.ts";
import { createArchitectPane } from "./architect-pane.ts";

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
	let surfaceHandle: PluginWidgetHandle<unknown> | null = null;
	let childDisposers: Array<() => void> = [];
	let architectRef: ReturnType<typeof createArchitectPane> | null = null;
	let activeArchChatId: string | null = null;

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
		surfaceHandle?.dispose();
		surfaceHandle = null;
		architectRef = null;
		for (const d of childDisposers.reverse()) { try { d(); } catch { /* ignore */ } }
		childDisposers = [];
		stage.replaceChildren();
	};

	const refreshAll = async (opts: { preserveScreen?: boolean; selectCreatedPathId?: string; configOnly?: boolean } = {}) => {
		const { preserveScreen = true, selectCreatedPathId, configOnly = false } = opts;
		if (disposed || signal.aborted) return;
		try {
			if (configOnly) {
				const cfgRes = await rpcCall(ctx, "settings.get", {});
				if (disposed || signal.aborted) return;
				config = cfgRes.config;
				// Never unmount an active Architect pane just because settings changed!
				if (screen === "studio" && rightTab === "architect") return;
				renderCurrent();
				return;
			}

			const [listRes, cfgRes] = await Promise.all([
				rpcCall(ctx, "paths.list", {}),
				rpcCall(ctx, "settings.get", {}),
			]);
			if (disposed || signal.aborted) return;
			paths = listRes.paths;
			config = cfgRes.config;

			const target = consumeHubTarget();
			if (target) {
				activePathId = target.pathId;
				selectedNodeId = target.nodeId ?? null;
				screen = "studio";
				rightTab = "node";
				rightOpen = true;
			} else if (selectCreatedPathId && screen === "studio" && !activePathId) {
				// Architect just created a brand-new path from the solo-Architect view:
				// seamlessly open Path Studio showing the new topology map beside the live Architect conversation!
				activePathId = selectCreatedPathId;
				selectedNodeId = null;
				rightTab = "architect";
				rightOpen = true;
			}

			if (screen === "studio" && activePathId) {
				const found = paths.find((p) => p.id === activePathId);
				if (found) {
					const detail = await rpcCall(ctx, "paths.get", { pathId: found.id });
					if (disposed || signal.aborted) return;
					activePath = detail.path;
					activeWorkspace = detail.workspace;
					const allNodes = activePath.modules.flatMap((m) => m.nodes);
					if (!selectedNodeId || !allNodes.some((n) => n.id === selectedNodeId)) {
						selectedNodeId = allNodes[0]?.id ?? null;
					}
				} else if (preserveScreen) {
					screen = "library";
					activePathId = null;
					activePath = null;
					activeWorkspace = null;
				}
			}
			// Preserve live Architect conversation ID across Studio re-renders
			activeArchChatId = architectRef?.activeChatId() ?? activeArchChatId;
			renderCurrent();
		} catch (e) {
			showError(describeError(e));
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
		renderCurrent();
	};

	const mountRightContent = (paneBody: HTMLElement, subSig: AbortSignal, inSurface = false) => {
		const tabContent = el(doc, "div", "lp-dock-content");
		// Only show the [Node | Workspace | Architect] tab bar when viewing an existing path.
		// During solo "New Path" creation (activePath === null), there is no node or workspace yet.
		if (activePath) {
			const tabBar = el(doc, "div", "lp-dock-header");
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
					renderCurrent();
				},
			);
			tabBar.append(tabCtrl);
			if (!inSurface) {
				tabBar.append(
					btn(doc, "", () => {
						rightOpen = false;
						renderCurrent();
					}, { variant: "ghost", size: "xs", icon: ICONS.close, title: "Close inspector" }),
				);
			}
			paneBody.append(tabBar);
		}
		paneBody.append(tabContent);

		if (rightTab === "node" && activePath) {
			const insp = createNodeInspector(ctx, tabContent, subSig, {
				onSelectNode: (id) => { selectedNodeId = id; renderCurrent(); },
				onDiscussPivot: (piv: PivotSuggestion, node: PathNode) => {
					rightTab = "architect";
					rightOpen = true;
					renderCurrent();
					architectRef?.prefillPrompt(`Let's discuss the pending ${piv.proposalType} pivot "${piv.title}" suggested for node "${node.title}": ${piv.rationale}`);
				},
				onDataChanged: () => { void refreshAll(); },
				onError: showError,
			});
			insp.render(activePath, findActiveNode(), activeWorkspace, config);
			childDisposers.push(() => insp.dispose());
		} else if (rightTab === "workspace" && activePath) {
			const ws = createWorkspacePane(ctx, tabContent, subSig, {
				onWorkspaceChanged: () => { void refreshAll(); },
				onError: showError,
			});
			ws.render(activePath, findActiveNode(), activeWorkspace);
			childDisposers.push(() => ws.dispose());
		} else {
			const arch = createArchitectPane(ctx, tabContent, subSig, {
				onPathChanged: () => { void refreshAll(); },
				onError: showError,
			});
			architectRef = arch;
			void arch.loadForPath(activePath, activeArchChatId);
			childDisposers.push(() => arch.dispose());
		}
	};

	const renderCurrent = () => {
		if (disposed || signal.aborted) return;
		clearStage();

		if (screen === "library") {
			const lib = createLibraryView(ctx, stage, signal, {
				onOpenPath: (id) => openPath(id),
				onNewPath: () => openNewPathArchitect(),
				onPathsChanged: () => { void refreshAll(); },
				onError: showError,
			});
			lib.render(paths);
			childDisposers.push(() => lib.dispose());
			return;
		}

		// Level 2 — Path Studio
		const studio = el(doc, "div", "lp-studio");

		// Slim sticky studio header
		const header = el(doc, "header", "lp-studio-header");
		const left = el(doc, "div", "lp-studio-header-left");
		left.append(
			btn(doc, "Library", () => {
				screen = "library";
				activePath = null;
				activePathId = null;
				renderCurrent();
			}, { variant: "ghost", size: "sm", icon: ICONS.back }),
			el(doc, "h1", "lp-studio-title", activePath?.title ?? "New Learning Path"),
		);

		const right = el(doc, "div", "lp-studio-header-right");
		if (activePath) {
			const allNodes = activePath.modules.flatMap((m) => m.nodes);
			const counts = nodeStateCounts(allNodes);
			right.append(
				pill(doc, `${counts.consolidated}/${allNodes.length} consolidated`, "lp-pill-neutral"),
				segmentedControl<StudioViewMode>(
					doc,
					"Path layout view",
					[{ value: "topology", label: "Topology" }, { value: "lanes", label: "Lanes" }],
					viewMode,
					(next) => { viewMode = next; renderCurrent(); },
				),
				btn(doc, "Export JSON", async () => {
					try {
						const exp = await rpcCall(ctx, "paths.export", { pathId: activePath!.id, format: "json" });
						downloadText(doc, exp.filename, exp.content, exp.mimeType);
					} catch (e) { showError(describeError(e)); }
				}, { variant: "ghost", size: "xs" }),
				btn(doc, rightOpen ? "Hide Inspector" : "Inspector", () => {
					rightOpen = !rightOpen;
					renderCurrent();
				}, { variant: rightOpen ? "outline" : "primary", size: "xs" }),
			);
		}
		header.append(left, right);
		studio.append(header);

		const narrow = isNarrow();
		const workspaceGrid = el(doc, "div", `lp-studio-grid${rightOpen && !narrow && activePath ? " has-dock" : ""}`);

		if (activePath) {
			const mapHost = el(doc, "div", "lp-studio-main");
			const map = createTopologyMap(mapHost, signal, (nodeId) => {
				selectedNodeId = nodeId;
				rightTab = "node";
				rightOpen = true;
				renderCurrent();
			});
			map.render(activePath, viewMode, selectedNodeId);
			childDisposers.push(() => map.dispose());
			workspaceGrid.append(mapHost);

			if (rightOpen) {
				if (narrow) {
					surfaceHandle = ctx.ui.openSurface({
						title: activePath.title,
						background: "dimmed",
						onClose: () => { rightOpen = false; renderCurrent(); },
						content: (surfaceContainer, surfSig) => {
							const pane = el(surfaceContainer.ownerDocument, "div", "lp-surface-dock");
							surfaceContainer.append(pane);
							mountRightContent(pane, surfSig, true);
						},
					}, { signal });
				} else {
					const dock = el(doc, "aside", "lp-studio-dock lh-enter-rise");
					dock.setAttribute("aria-label", "Path inspector, workspace, and architect");
					mountRightContent(dock, signal);
					workspaceGrid.append(dock);
				}
			}
		} else {
			// Full-width Architect Studio when creating a brand new path
			const soloArch = el(doc, "div", "lp-studio-solo-architect");
			mountRightContent(soloArch, signal);
			workspaceGrid.append(soloArch);
		}

		studio.append(workspaceGrid);
		stage.append(studio);
	};

	const handleDataEvent = (kind: string, data: unknown) => {
		if (disposed || signal.aborted) return;
		if (kind === "architect") {
			const d = data as { id?: string } | undefined;
			if (d?.id) architectRef?.onProgress(d.id);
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
		if (kind === "workspace" || kind === "bridge") {
			// Skip destructive re-render when the user is actively composing in the solo Architect view
			if (screen === "studio" && !activePathId && rightTab === "architect") return;
			void refreshAll();
		}
	};

	// Live SSE stream subscription (ctx.stream) + fallback notifications/resync
	const startStream = async () => {
		if (typeof ctx.stream !== "function") return;
		try {
			for await (const chunk of ctx.stream(STREAM_RPC_NAME, {}, { signal })) {
				if (disposed || signal.aborted) break;
				if (chunk.event === "architect.progress") handleDataEvent("architect", chunk.data);
				else if (chunk.event === "paths.changed") handleDataEvent("paths", chunk.data);
				else if (chunk.event === "workspace.changed") handleDataEvent("workspace", chunk.data);
				else if (chunk.event === "settings.changed") handleDataEvent("settings", chunk.data);
				else if (chunk.event === "bridge.changed") handleDataEvent("bridge", chunk.data);
			}
		} catch { /* fallback notifications stay active */ }
	};
	void startStream();

	const unsubNotif = ctx.onNotification((n) => {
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
		if (nowNarrow !== lastNarrow && screen === "studio" && rightOpen) {
			lastNarrow = nowNarrow;
			renderCurrent();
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
