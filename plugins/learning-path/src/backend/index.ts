/** Learning Paths v2 — Twig Core Plugin Backend Entry (apiVersion: 2). */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import nodePath from "node:path";
import type {
	PluginAgentSnapshot,
	PluginBackendContextV2,
	PluginStreamChunk,
} from "learnharness-plugin-api";
import {
	defaultPluginConfig,
	parseLearningPath,
	parsePathFolder,
	parsePathTag,
	parsePluginConfig,
	type ArchitectModelConfig,
	type ChildSessionKind,
	type LearningPath,
	type PathNode,
	type PluginConfig,
} from "../core/schema.ts";
import { buildCleanOpener, resolveNodeArtifact } from "../core/framework.ts";
import { exportLearningPath } from "../core/export.ts";
import {
	RpcInputSchemas,
	STREAM_RPC_NAME,
	StreamEventsInputSchema,
	type AvailableSessionSummary,
	type BridgeGraphConcept,
	type BridgeMistakeSummary,
	type BridgeReadingSummary,
	type ChatPathLink,
	type LearningPathStreamEvent,
	type RpcInput,
	type RpcName,
	type RpcOutput,
} from "../core/rpc-contract.ts";
import { openLearningPathStore } from "../core/store.ts";
import {
	BUS_TOPIC_CHANGED,
	EVENT_ARCHITECT_CHANGED,
	EVENT_BRIDGE_CHANGED,
	EVENT_PATHS_CHANGED,
	EVENT_SETTINGS_CHANGED,
	EVENT_SOURCES_CHANGED,
	EVENT_WORKSPACE_CHANGED,
	type ArchitectProgress,
	type LearningPathBusEvent,
} from "../core/topics.ts";
import { ARCHITECT_DEFINITION_ID, registerArchitect } from "./architect.ts";
import { invalidateNativeGraphCache, locateLinkedChat, registerNativeBridge } from "./native-bridge.ts";

function findNode(p: LearningPath, nodeId: string): PathNode {
	for (const m of p.modules) {
		const n = m.nodes.find((c) => c.id === nodeId);
		if (n) return n;
	}
	throw new Error(`Unknown node "${nodeId}" in path "${p.id}".`);
}

function updateNode(p: LearningPath, nodeId: string, fn: (n: PathNode) => PathNode): LearningPath {
	let matched = false;
	const next = parseLearningPath({
		...p,
		updatedAt: new Date().toISOString(),
		modules: p.modules.map((m) => ({
			...m,
			nodes: m.nodes.map((n) => {
				if (n.id !== nodeId) return n;
				matched = true;
				return fn(n);
			}),
		})),
	});
	if (!matched) throw new Error(`Unknown node "${nodeId}" in path "${p.id}".`);
	return next;
}

function openExternalPath(targetPath: string): Promise<{ opened: boolean; error?: string; label?: string }> {
	const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
	const args = process.platform === "win32" ? ["/c", "start", "", targetPath] : [targetPath];
	const label = nodePath.basename(targetPath);
	return new Promise((resolve) => {
		let settled = false;
		const finish = (res: { opened: boolean; error?: string; label?: string }) => {
			if (settled) return;
			settled = true;
			resolve(res);
		};
		try {
			const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
			child.once("error", (err: NodeJS.ErrnoException) => {
				const msg = err.code === "ENOENT"
					? `No system opener ("${cmd}") found to open "${label}".`
					: `Could not open "${label}": ${err.message}`;
				finish({ opened: false, error: msg, label });
			});
			child.once("spawn", () => {
				child.unref();
				finish({ opened: true, label });
			});
		} catch (err) {
			finish({ opened: false, error: err instanceof Error ? err.message : String(err), label });
		}
	});
}

export async function activate(ctx: PluginBackendContextV2): Promise<() => void> {
	const store = openLearningPathStore(ctx.dataDirectory);
	const disposers: Array<() => void> = [];
	const streamListeners = new Set<(ev: LearningPathStreamEvent) => void>();

	const readConfig = (): PluginConfig => {
		try {
			const raw = ctx.config.get();
			return Object.keys(raw).length === 0 ? defaultPluginConfig() : parsePluginConfig(raw);
		} catch {
			return defaultPluginConfig();
		}
	};

	const broadcast = (topic: string, streamEvent: LearningPathStreamEvent, busEvent: LearningPathBusEvent): void => {
		if (ctx.signal.aborted) return;
		try { ctx.events.emit(topic, streamEvent.data); } catch { /* ignore */ }
		try { ctx.bus.publish(BUS_TOPIC_CHANGED, busEvent); } catch { /* ignore */ }
		for (const listener of streamListeners) {
			try { listener(streamEvent); } catch { /* ignore */ }
		}
	};

	// Resolve active Architect model from config or host inference catalog
	let activeModel: ArchitectModelConfig | null = null;
	let architectReg: { unregister: () => void } | null = null;
	let lastDispatchedArchChatId: string | null = null;
	let ensurePromise: Promise<ArchitectModelConfig> | null = null;
	let pendingModelRebind = false;
	const archUnsubscribers = new Map<string, () => void>();
	const MAX_STREAM_QUEUE = 500;

	const hasRunningArchitect = (): boolean => {
		try { return ctx.agents.list().some((s) => s.definitionId === ARCHITECT_DEFINITION_ID && s.status === "running"); }
		catch { return false; }
	};

	const resolveArchitectModel = async (cfg: PluginConfig): Promise<ArchitectModelConfig | null> => {
		if (cfg.architect && !cfg.architect.followHostSlot && cfg.architect.model) {
			return {
				provider: cfg.architect.model.provider,
				id: cfg.architect.model.id,
				...(cfg.architect.thinkingLevel ? { thinkingLevel: cfg.architect.thinkingLevel } : {}),
			};
		}
		try {
			const catalog = await ctx.inference.catalog();
			const strong = (catalog as {
				slots?: { strong?: { model?: { provider?: string; id?: string }; thinkingLevel?: string } | null };
				models?: Array<{ provider: string; id: string }>;
			}).slots?.strong;
			if (strong?.model?.provider && strong?.model?.id) {
				return {
					provider: strong.model.provider,
					id: strong.model.id,
					...(strong.thinkingLevel ? { thinkingLevel: strong.thinkingLevel as ArchitectModelConfig["thinkingLevel"] } : {}),
				};
			}
			const first = (catalog as { models?: Array<{ provider: string; id: string }> }).models?.[0];
			if (first?.provider && first?.id) return { provider: first.provider, id: first.id };
		} catch { /* catalog unavailable in offline/test env */ }
		return null;
	};

	const ensureArchitect = async (forceRebind = false): Promise<ArchitectModelConfig> => {
		if (!forceRebind && architectReg && activeModel) return activeModel;
		if (ensurePromise) return ensurePromise;
		ensurePromise = (async () => {
			try {
				if (forceRebind && hasRunningArchitect()) {
					pendingModelRebind = true;
					if (activeModel) return activeModel;
				}
				const model = (await resolveArchitectModel(readConfig())) ?? { provider: "anthropic", id: "claude-sonnet-4-5" };
				if (forceRebind) {
					architectReg?.unregister();
					architectReg = null;
				}
				if (!architectReg) {
					architectReg = registerArchitect(ctx, model, {
						store,
						getConfig: readConfig,
						fallbackChatId: () => lastDispatchedArchChatId,
						onPathSaved: (saved) => {
							broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "architect" } }, { kind: "paths", pathId: saved.id, reason: "architect" });
						},
					});
				}
				activeModel = model;
				pendingModelRebind = false;
				return model;
			} finally {
				ensurePromise = null;
			}
		})();
		return ensurePromise;
	};

	const watchArchitect = (chatId: string) => {
		if (archUnsubscribers.has(chatId)) return;
		try {
			const unsub = ctx.agents.subscribe(chatId, (snap: PluginAgentSnapshot) => {
				const progress: ArchitectProgress = {
					id: snap.id, status: snap.status, error: snap.error,
					pending: snap.pending, updatedAt: snap.updatedAt,
					messageCount: snap.messages.length, partial: snap.partial,
				};
				broadcast(EVENT_ARCHITECT_CHANGED, { event: "architect.progress", data: progress }, { kind: "architect", chatId: snap.id });
				if (pendingModelRebind && snap.status !== "running" && !hasRunningArchitect()) {
					void ensureArchitect(true).catch(() => {});
				}
			});
			archUnsubscribers.set(chatId, unsub);
		} catch { /* ignore */ }
	};

	const collectReferencedSourceIds = (excludePathId?: string): Set<string> => {
		const used = new Set<string>();
		for (const p of store.paths()) {
			if (p.id === excludePathId) continue;
			if (p.sourceSpine.mode === "uploaded") {
				for (const s of p.sourceSpine.sources) used.add(s.sourceId.toLowerCase());
			} else if (p.sourceSpine.mode === "canonical" && p.sourceSpine.supplements) {
				for (const s of p.sourceSpine.supplements) used.add(s.sourceId.toLowerCase());
			}
			const ws = store.workspace(p.id);
			for (const item of ws?.items ?? []) {
				if (item.sourceId) used.add(item.sourceId.toLowerCase());
			}
		}
		return used;
	};

	// Register initial Architect best-effort
	void ensureArchitect().catch(() => {});

	// Register Twig v2 native bridge (middleware.onPrompt + tools + artifact widget types)
	disposers.push(
		registerNativeBridge(ctx, {
			store,
			getConfig: readConfig,
			onPathMutated: (pathId, reason) => broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId, reason } }, { kind: "paths", pathId, reason }),
			onWorkspaceMutated: (pathId, itemId) => broadcast(EVENT_WORKSPACE_CHANGED, { event: "workspace.changed", data: { pathId, itemId } }, { kind: "workspace", pathId, itemId }),
		}),
	);

	// Live Twig ecosystem listeners (Knowledge Graph, Mistakes, Readings)
	disposers.push(
		ctx.lifecycle.onGraphChanged(() => {
			invalidateNativeGraphCache();
			broadcast(EVENT_BRIDGE_CHANGED, { event: "bridge.changed", data: { source: "graph" } }, { kind: "bridge", source: "graph" });
		}),
	);
	disposers.push(
		ctx.events.on((ev) => {
			if (ev.type === "mistakes-changed") {
				broadcast(EVENT_BRIDGE_CHANGED, { event: "bridge.changed", data: { source: "mistakes" } }, { kind: "bridge", source: "mistakes" });
			} else if (ev.type === "readings-changed" || ev.type === "discussion-changed") {
				broadcast(EVENT_BRIDGE_CHANGED, { event: "bridge.changed", data: { source: "readings" } }, { kind: "bridge", source: "readings" });
			}
		}),
	);

	const reg = <K extends RpcName>(name: K, handler: (input: RpcInput<K>) => RpcOutput<K> | Promise<RpcOutput<K>>) => {
		disposers.push(
			ctx.rpc.register({
				name,
				inputSchema: RpcInputSchemas[name],
				handler: (input) => {
					if (ctx.signal.aborted) throw new Error("Learning Paths backend is shutting down.");
					return handler(input as RpcInput<K>);
				},
			}),
		);
	};

	// ─── Path RPCs ──────────────────────────────────────────────────────────
	reg("paths.list", () => ({ paths: store.paths() }));

	reg("paths.get", ({ pathId }) => {
		const path = store.path(pathId);
		if (!path) throw new Error(`Unknown learning path "${pathId}".`);
		return { path, workspace: store.workspace(pathId) };
	});

	reg("paths.updateMeta", (input) => {
		const cur = store.path(input.pathId);
		if (!cur) throw new Error(`Unknown learning path "${input.pathId}".`);
		const next: Record<string, unknown> = { ...cur, updatedAt: new Date().toISOString() };
		if (input.title !== undefined) {
			const trimmed = input.title.trim();
			if (!trimmed) throw new Error("title must not be empty.");
			next.title = trimmed;
		}
		if (input.goal !== undefined) {
			const trimmed = input.goal.trim();
			if (!trimmed) throw new Error("goal must not be empty.");
			next.goal = trimmed;
		}
		if (input.artifactDefault !== undefined) next.artifactDefault = input.artifactDefault;
		if (input.tags !== undefined) {
			const clean = input.tags.map((t, i) => parsePathTag(t.trim(), `tags[${i}]`));
			if (clean.length) next.tags = clean;
			else delete next.tags;
		}
		if (input.folder !== undefined) {
			if (input.folder === null || !input.folder.trim()) delete next.folder;
			else next.folder = parsePathFolder(input.folder.trim(), "folder");
		}
		const saved = store.savePath(next);
		broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "meta" } }, { kind: "paths", pathId: saved.id, reason: "meta" });
		return { path: saved };
	});

	reg("paths.updateNode", (input) => {
		const cur = store.path(input.pathId);
		if (!cur) throw new Error(`Unknown learning path "${input.pathId}".`);
		const saved = store.savePath(
			updateNode(cur, input.nodeId, (n) => {
				const out: Record<string, unknown> = { ...n };
				if (input.progression !== undefined) out.progression = input.progression;
				if (input.artifactConfig !== undefined) out.artifactConfig = input.artifactConfig;
				if (input.artifactNote !== undefined) {
					if (input.artifactNote === null || !input.artifactNote.trim()) delete out.artifactNote;
					else out.artifactNote = input.artifactNote.trim();
				}
				if (input.readingId !== undefined) {
					if (input.readingId === null || !input.readingId.trim()) delete out.readingId;
					else out.readingId = input.readingId.trim();
				}
				if (input.graphConceptLinks !== undefined) {
					if (input.graphConceptLinks.length) out.graphConceptLinks = input.graphConceptLinks;
					else delete out.graphConceptLinks;
				}
				if (input.lightPreReading !== undefined) {
					if (input.lightPreReading === null || !input.lightPreReading.trim()) delete out.lightPreReading;
					else out.lightPreReading = input.lightPreReading.trim();
				}
				if (input.sourceAnchor !== undefined) {
					const ref = input.sourceAnchor.reference.trim();
					if (!ref) throw new Error("sourceAnchor.reference must not be empty.");
					out.sourceAnchor = {
						reference: ref,
						...(input.sourceAnchor.chapter?.trim() ? { chapter: input.sourceAnchor.chapter.trim() } : {}),
						...(input.sourceAnchor.section?.trim() ? { section: input.sourceAnchor.section.trim() } : {}),
						...(input.sourceAnchor.pages?.trim() ? { pages: input.sourceAnchor.pages.trim() } : {}),
						...(input.sourceAnchor.readingId?.trim() ? { readingId: input.sourceAnchor.readingId.trim() } : {}),
					};
				}
				return out as unknown as PathNode;
			}),
		);
		broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "node" } }, { kind: "paths", pathId: saved.id, reason: "node" });
		return { path: saved, node: findNode(saved, input.nodeId) };
	});

	reg("paths.delete", ({ pathId }) => {
		const target = store.path(pathId);
		const candidateSources = new Set<string>();
		if (target) {
			if (target.sourceSpine.mode === "uploaded") {
				for (const s of target.sourceSpine.sources) candidateSources.add(s.sourceId.toLowerCase());
			} else if (target.sourceSpine.mode === "canonical" && target.sourceSpine.supplements) {
				for (const s of target.sourceSpine.supplements) candidateSources.add(s.sourceId.toLowerCase());
			}
			const ws = store.workspace(pathId);
			for (const item of ws?.items ?? []) {
				if (item.sourceId) candidateSources.add(item.sourceId.toLowerCase());
			}
		}
		if (target?.architectChatId) {
			try { ctx.agents.abort(target.architectChatId); } catch { /* ignore */ }
			const unsub = archUnsubscribers.get(target.architectChatId);
			if (unsub) { try { unsub(); } catch { /* ignore */ } archUnsubscribers.delete(target.architectChatId); }
			if (lastDispatchedArchChatId === target.architectChatId) lastDispatchedArchChatId = null;
		}
		const deleted = store.deletePath(pathId);
		if (deleted) {
			if (candidateSources.size > 0) {
				const stillUsed = collectReferencedSourceIds();
				for (const sid of candidateSources) {
					if (!stillUsed.has(sid)) {
						try { store.removeSource(sid); } catch { /* best-effort GC */ }
					}
				}
			}
			broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId, reason: "delete" } }, { kind: "paths", pathId, reason: "delete" });
		}
		return { deleted };
	});

	reg("paths.export", ({ pathId, format }) => {
		const path = store.path(pathId);
		if (!path) throw new Error(`Unknown learning path "${pathId}".`);
		const ws = store.workspace(pathId);
		const workspaceItems = (ws?.items ?? []).map((item) => ({
			item,
			content: item.kind === "source" ? null : store.readWorkspaceItemContent(pathId, item.id),
		}));
		return exportLearningPath(path, format, readConfig(), workspaceItems);
	});

	// ─── Errors & Advisory Pivots ───────────────────────────────────────────
	reg("errors.update", (input) => {
		const cur = store.path(input.pathId);
		if (!cur) throw new Error(`Unknown learning path "${input.pathId}".`);
		const now = new Date().toISOString();
		const saved = store.savePath(
			updateNode(cur, input.nodeId, (n) => {
				if (input.action === "add") {
					if (!input.category || !input.summary?.trim()) throw new Error("category and summary are required.");
					return {
						...n,
						errors: [...n.errors, {
							id: `err-${randomUUID().slice(0, 8)}`,
							category: input.category,
							summary: input.summary.trim(),
							resolved: false,
							createdAt: now,
							...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
							...(input.sessionChatId ? { sessionChatId: input.sessionChatId } : {}),
						}],
					};
				}
				if (!input.errorId) throw new Error("errorId is required.");
				if (!n.errors.some((e) => e.id === input.errorId)) {
					throw new Error(`Unknown error "${input.errorId}" on node "${input.nodeId}".`);
				}
				if (input.action === "delete") {
					return { ...n, errors: n.errors.filter((e) => e.id !== input.errorId) };
				}
				if (input.summary !== undefined && !input.summary.trim()) {
					throw new Error("summary must not be empty.");
				}
				return {
					...n,
					errors: n.errors.map((e) => {
						if (e.id !== input.errorId) return e;
						const nextResolved = input.resolved ?? e.resolved;
						const nextNotes = input.notes === undefined ? e.notes : (input.notes === null || !input.notes.trim() ? undefined : input.notes.trim());
						return {
							...e,
							...(input.category ? { category: input.category } : {}),
							...(input.summary?.trim() ? { summary: input.summary.trim() } : {}),
							resolved: nextResolved,
							...(nextResolved ? { resolvedAt: e.resolvedAt ?? now } : { resolvedAt: undefined }),
							...(nextNotes !== undefined ? { notes: nextNotes } : { notes: undefined }),
						};
					}),
				};
			}),
		);
		broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "error" } }, { kind: "paths", pathId: saved.id, reason: "error" });
		return { path: saved, node: findNode(saved, input.nodeId) };
	});

	reg("pivots.decide", (input) => {
		const cur = store.path(input.pathId);
		if (!cur) throw new Error(`Unknown learning path "${input.pathId}".`);
		const now = new Date().toISOString();
		const targetNode = findNode(cur, input.nodeId);
		const pivot = targetNode.pivotSuggestions.find((p) => p.id === input.pivotId);
		if (!pivot) throw new Error(`Unknown pivot "${input.pivotId}".`);
		if (pivot.status !== "pending") {
			throw new Error(`Pivot "${input.pivotId}" has already been ${pivot.status}.`);
		}
		if (input.decision === "accept" && input.insertAfterNodeId) {
			const targetMod = cur.modules.find((m) => m.nodes.some((n) => n.id === input.nodeId));
			if (!targetMod || !targetMod.nodes.some((n) => n.id === input.insertAfterNodeId)) {
				throw new Error(`insertAfterNodeId "${input.insertAfterNodeId}" is not in the same module as node "${input.nodeId}".`);
			}
		}
		let insertedNode: PathNode | undefined;

		const nextModules = cur.modules.map((m) => {
			const idx = m.nodes.findIndex((n) => n.id === input.nodeId);
			if (idx === -1) return m;
			const nodes = m.nodes.map((n) => {
				if (n.id !== input.nodeId) return n;
				const newNodeId = input.decision === "accept" ? `node-piv-${randomUUID().slice(0, 8)}` : undefined;
				if (newNodeId) {
					insertedNode = {
						id: newNodeId,
						type: pivot.proposalType,
						title: pivot.title,
						goal: pivot.goal?.trim() || pivot.title,
						sourceAnchor: targetNode.sourceAnchor,
						interleavesNodeIds: [targetNode.id],
						progression: "unstarted",
						childSessions: [],
						errors: [],
						pivotSuggestions: [],
					};
				}
				return {
					...n,
					pivotSuggestions: n.pivotSuggestions.map((ps) =>
						ps.id === input.pivotId
							? { ...ps, status: input.decision === "accept" ? ("accepted" as const) : ("dismissed" as const), resolvedAt: now, ...(newNodeId ? { insertedNodeId: newNodeId } : {}) }
							: ps,
					),
				};
			});
			if (insertedNode) {
				const insertIdx = input.insertAfterNodeId ? nodes.findIndex((n) => n.id === input.insertAfterNodeId) : idx;
				nodes.splice((insertIdx === -1 ? idx : insertIdx) + 1, 0, insertedNode);
			}
			return { ...m, nodes };
		});

		const saved = store.savePath(parseLearningPath({ ...cur, updatedAt: now, modules: nextModules }));
		broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "pivot" } }, { kind: "paths", pathId: saved.id, reason: "pivot" });
		return { path: saved, node: findNode(saved, input.nodeId), ...(insertedNode ? { insertedNode } : {}) };
	});

	// ─── Workspace RPCs ─────────────────────────────────────────────────────
	reg("workspace.list", ({ pathId, sync }) => {
		if (sync) {
			const res = store.syncWorkspaceFromFiles(pathId);
			return { manifest: res.manifest };
		}
		return { manifest: store.workspace(pathId) };
	});

	reg("workspace.saveNote", (input) => {
		const trimmedTitle = input.title.trim();
		if (!trimmedTitle) throw new Error("title must not be empty.");
		const item = store.saveWorkspaceItem(
			input.pathId,
			{
				...(input.itemId ? { id: input.itemId } : {}),
				kind: input.kind ?? "note",
				title: trimmedTitle,
				...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
				addedBy: input.addedBy ?? "learner",
				links: input.links ?? [],
			},
			input.content,
			input.itemId ? { upsert: true } : undefined,
		);
		const manifest = store.workspace(input.pathId)!;
		broadcast(EVENT_WORKSPACE_CHANGED, { event: "workspace.changed", data: { pathId: input.pathId, itemId: item.id } }, { kind: "workspace", pathId: input.pathId, itemId: item.id });
		return { item, manifest };
	});

	reg("workspace.saveSource", (input) => {
		const targetSourceId = input.sourceId.toLowerCase();
		const ref = store.sources().find((s) => s.sourceId.toLowerCase() === targetSourceId);
		if (!ref) throw new Error(`Unknown source "${input.sourceId}".`);
		const item = store.saveWorkspaceItem(input.pathId, {
			kind: "source",
			title: (input.title?.trim() || ref.name).slice(0, 160),
			sourceId: ref.sourceId,
			...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
			addedBy: input.addedBy ?? "learner",
			links: input.links ?? [],
		});
		const manifest = store.workspace(input.pathId)!;
		broadcast(EVENT_WORKSPACE_CHANGED, { event: "workspace.changed", data: { pathId: input.pathId, itemId: item.id } }, { kind: "workspace", pathId: input.pathId, itemId: item.id });
		return { item, manifest };
	});

	reg("workspace.setLinks", (input) => {
		const patch: Record<string, unknown> = {};
		if (input.title !== undefined) {
			const trimmed = input.title.trim();
			if (!trimmed) throw new Error("title must not be empty.");
			patch.title = trimmed;
		}
		if (input.caption !== undefined) {
			patch.caption = input.caption === null || !input.caption.trim() ? null : input.caption.trim();
		}
		if (input.links !== undefined) patch.links = input.links;
		const item = store.updateWorkspaceItemMeta(input.pathId, input.itemId, patch);
		const manifest = store.workspace(input.pathId)!;
		broadcast(EVENT_WORKSPACE_CHANGED, { event: "workspace.changed", data: { pathId: input.pathId, itemId: item.id } }, { kind: "workspace", pathId: input.pathId, itemId: item.id });
		return { item, manifest };
	});

	reg("workspace.readItem", ({ pathId, itemId }) => {
		const item = store.workspace(pathId)?.items.find((i) => i.id === itemId);
		if (!item) throw new Error(`Unknown workspace item "${itemId}".`);
		const content = item.kind === "source" && item.sourceId ? store.readSource(item.sourceId) : store.readWorkspaceItemContent(pathId, itemId);
		return { item, content };
	});

	reg("workspace.deleteItem", ({ pathId, itemId }) => {
		const deleted = store.deleteWorkspaceItem(pathId, itemId);
		const manifest = store.workspace(pathId);
		if (deleted) broadcast(EVENT_WORKSPACE_CHANGED, { event: "workspace.changed", data: { pathId, itemId } }, { kind: "workspace", pathId, itemId });
		return { deleted, manifest };
	});

	reg("workspace.openExternal", async ({ pathId, itemId }) => {
		const targetPath = itemId ? store.workspaceItemFile(pathId, itemId) : store.ensureWorkspaceDirectory(pathId);
		if (!targetPath) throw new Error("No local file exists for this workspace item.");
		return openExternalPath(targetPath);
	});

	// ─── Child Sessions RPCs ────────────────────────────────────────────────
	reg("sessions.prepare", ({ pathId, nodeId, kind }) => {
		const p = store.path(pathId);
		if (!p) throw new Error(`Unknown learning path "${pathId}".`);
		const node = findNode(p, nodeId);
		const prefix = kind === "practice" ? "Practice" : "Teach";
		return { title: `${prefix}: ${node.title}`, kind, openingPrompt: buildCleanOpener(node, kind) };
	});

	reg("sessions.link", ({ pathId, nodeId, chatId, kind, label }) => {
		const p = store.path(pathId);
		if (!p) throw new Error(`Unknown learning path "${pathId}".`);
		const node = findNode(p, nodeId);
		const nativeChat = (() => { try { return ctx.learning.getSession(chatId); } catch { return null; } })();
		if (!nativeChat) throw new Error(`Unknown chat session "${chatId}".`);
		if (nativeChat.kind === "capstone") throw new Error("Capstone chats cannot be linked to a learning path node.");
		const expectedKind: ChildSessionKind = nativeChat.kind === "practice" ? "practice" : "teaching";
		if (kind !== expectedKind) {
			throw new Error(`Session kind mismatch: chat "${chatId}" is "${expectedKind}", not "${kind}".`);
		}
		const elsewhere = locateLinkedChat(store, chatId);
		if (elsewhere && (elsewhere.path.id !== pathId || elsewhere.node.id !== nodeId)) {
			throw new Error(`Chat "${chatId}" is already linked to "${elsewhere.node.title}" in path "${elsewhere.path.title}".`);
		}
		const existing = node.childSessions.find((s) => s.chatId === chatId);
		const link = existing ?? {
			chatId,
			kind,
			createdAt: new Date().toISOString(),
			label: label?.trim() || `${kind === "practice" ? "Practice" : "Teaching"}: ${node.title}`,
		};
		const saved = existing
			? p
			: store.savePath(updateNode(p, nodeId, (n) => ({ ...n, childSessions: [...n.childSessions, link] })));
		if (!existing) broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "session-link" } }, { kind: "paths", pathId: saved.id, reason: "session-link" });
		return { path: saved, node: findNode(saved, nodeId), link };
	});

	reg("sessions.unlink", ({ pathId, nodeId, chatId }) => {
		const p = store.path(pathId);
		if (!p) throw new Error(`Unknown learning path "${pathId}".`);
		const saved = store.savePath(updateNode(p, nodeId, (n) => ({ ...n, childSessions: n.childSessions.filter((s) => s.chatId !== chatId) })));
		broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "session-unlink" } }, { kind: "paths", pathId: saved.id, reason: "session-unlink" });
		return { path: saved, node: findNode(saved, nodeId) };
	});

	reg("sessions.forChat", ({ chatId }) => {
		const found = locateLinkedChat(store, chatId);
		if (!found) return { match: null };
		const match: ChatPathLink = {
			pathId: found.path.id,
			pathTitle: found.path.title,
			nodeId: found.node.id,
			nodeTitle: found.node.title,
			nodeType: found.node.type,
			kind: found.kind,
			artifactType: resolveNodeArtifact(found.path, found.node, readConfig()).type,
		};
		return { match };
	});

	reg("sessions.available", ({ pathId }) => {
		const linked = new Map<string, { pathId: string; nodeId: string; nodeTitle: string }>();
		for (const p of store.paths()) {
			for (const m of p.modules) {
				for (const n of m.nodes) {
					for (const s of n.childSessions) linked.set(s.chatId, { pathId: p.id, nodeId: n.id, nodeTitle: n.title });
				}
			}
		}
		const sessions: AvailableSessionSummary[] = ctx.learning.listSessions()
			.filter((s) => s.kind !== "capstone")
			.filter((s) => {
				if (!pathId) return true;
				const l = linked.get(s.id);
				return !l || l.pathId === pathId;
			})
			.map((s) => ({
				chatId: s.id,
				title: s.title || "Untitled chat",
				kind: (s.kind === "practice" ? "practice" : "teaching") as ChildSessionKind,
				updatedAt: s.updatedAt,
				...(linked.has(s.id) ? { linkedTo: linked.get(s.id)! } : {}),
			}));
		return { sessions };
	});

	// ─── Twig Read-Only Bridge RPCs (Readings, Mistakes, Graph) ─────────────
	reg("bridge.listReadings", () => {
		const readings: BridgeReadingSummary[] = ctx.learning.listReadings().map((r) => ({
			id: r.id,
			title: r.title,
			updatedAt: r.updatedAt,
			sourceLabel: r.kind,
		}));
		return { readings };
	});

	reg("bridge.nodeMistakes", ({ pathId, nodeId }) => {
		const p = store.path(pathId);
		if (!p) throw new Error(`Unknown learning path "${pathId}".`);
		const node = findNode(p, nodeId);
		const chatIds = new Set(node.childSessions.map((s) => s.chatId));
		if (chatIds.size === 0) return { mistakes: [] };
		const all = ctx.learning.listMistakes();
		const mistakes: BridgeMistakeSummary[] = all
			.filter((m) => chatIds.has(m.chatId))
			.map((m) => ({
				id: m.id,
				chatId: m.chatId,
				topic: m.analysis?.topic ?? m.analysis?.errorType ?? m.missClass ?? m.origin,
				summary: m.question,
				status: m.status,
				createdAt: m.createdAt,
			}));
		return { mistakes };
	});

	reg("bridge.graphConcepts", ({ query, ids, pathId, nodeId }) => {
		const q = query?.trim().toLowerCase() ?? "";
		const props = (ctx.learning.graph().nodes ?? []).filter((n) => !n.id.startsWith("arg_") && typeof n.statement === "string");
		const wanted = new Set<string>(ids ?? []);
		if (pathId && nodeId) {
			const p = store.path(pathId);
			const node = p?.modules.flatMap((m) => m.nodes).find((n) => n.id === nodeId);
			for (const link of node?.graphConceptLinks ?? []) wanted.add(link.nodeId);
		}
		const matches = props.filter((n) => !q || n.statement.toLowerCase().includes(q) || (n.aliases ?? []).some((a) => a.toLowerCase().includes(q)));
		const picked: typeof props = [];
		const seen = new Set<string>();
		if (wanted.size > 0) {
			for (const n of props) {
				if (wanted.has(n.id) && !seen.has(n.id)) { seen.add(n.id); picked.push(n); }
			}
		}
		for (const n of matches) {
			if (picked.length >= 80 && !wanted.has(n.id)) break;
			if (!seen.has(n.id)) { seen.add(n.id); picked.push(n); }
		}
		const concepts: BridgeGraphConcept[] = picked.map((n) => ({ id: n.id, statement: n.statement, ...(n.aliases?.length ? { aliases: n.aliases } : {}) }));
		return { concepts };
	});

	// ─── Path Architect RPCs ────────────────────────────────────────────────
	reg("architect.get", async ({ chatId, pathId }) => {
		const model = activeModel ?? (await resolveArchitectModel(readConfig()));
		const resolvedId = chatId ?? (pathId ? store.path(pathId)?.architectChatId ?? null : null);
		if (!resolvedId) return { snapshot: null, activeChatId: null, model };
		try {
			const snap = ctx.agents.get(resolvedId);
			watchArchitect(snap.id);
			return { snapshot: snap, activeChatId: snap.id, model };
		} catch {
			return { snapshot: null, activeChatId: null, model };
		}
	});

	reg("architect.create", async ({ pathId }) => {
		await ensureArchitect();
		const snap = ctx.agents.create(ARCHITECT_DEFINITION_ID);
		lastDispatchedArchChatId = snap.id;
		watchArchitect(snap.id);
		if (pathId) {
			const p = store.path(pathId);
			if (p) store.savePath(parseLearningPath({ ...p, architectChatId: snap.id, updatedAt: new Date().toISOString() }));
		}
		return { snapshot: snap };
	});

	reg("architect.send", async ({ chatId, text, requestId, pathId }) => {
		await ensureArchitect();
		if (pathId) {
			const p = store.path(pathId);
			if (p && p.architectChatId !== chatId) {
				store.savePath(parseLearningPath({ ...p, architectChatId: chatId, updatedAt: new Date().toISOString() }));
			}
		}
		lastDispatchedArchChatId = chatId;
		watchArchitect(chatId);
		const snap = await ctx.agents.send(chatId, text, { requestId, purpose: "user" });
		return { snapshot: snap };
	});

	reg("architect.abort", ({ chatId }) => {
		ctx.agents.abort(chatId);
		return { aborted: true };
	});

	reg("architect.setModel", async ({ followHostSlot, model, thinkingLevel }) => {
		const cur = readConfig();
		const nextCfg = parsePluginConfig({
			...cur,
			architect: followHostSlot
				? { followHostSlot: true }
				: { followHostSlot: false, model, ...(thinkingLevel ? { thinkingLevel } : {}) },
		});
		ctx.config.set(nextCfg as unknown as Record<string, unknown>);
		const resolved = await ensureArchitect(true).catch(() => activeModel);
		return { config: nextCfg, activeModel: resolved };
	});

	// ─── Settings & Sources RPCs ────────────────────────────────────────────
	reg("settings.get", () => ({ config: readConfig() }));

	reg("settings.update", (input) => {
		const cur = readConfig();
		const next = parsePluginConfig({
			...cur,
			...(input.artifactDefaults !== undefined ? { artifactDefaults: input.artifactDefaults } : {}),
			...(input.architect !== undefined ? { architect: input.architect } : {}),
			...(input.graphContextEnabled !== undefined ? { graphContextEnabled: input.graphContextEnabled } : {}),
			...(input.mapRevisitEnabled !== undefined ? { mapRevisitEnabled: input.mapRevisitEnabled } : {}),
		});
		ctx.config.set(next as unknown as Record<string, unknown>);
		if (input.architect !== undefined) {
			void ensureArchitect(true).catch(() => {});
		}
		broadcast(EVENT_SETTINGS_CHANGED, { event: "settings.changed", data: {} }, { kind: "settings" });
		return { config: next };
	});

	reg("sources.upload", ({ name, markdown }) => {
		const saved = store.saveSource({ name, markdown });
		broadcast(EVENT_SOURCES_CHANGED, { event: "sources.changed", data: { sourceId: saved.reference.sourceId } }, { kind: "sources", sourceId: saved.reference.sourceId });
		return saved;
	});

	reg("sources.list", () => ({ sources: store.sources() }));

	// ─── SSE Live Event Stream (ctx.rpc.registerStream) ─────────────────────
	disposers.push(
		ctx.rpc.registerStream({
			name: STREAM_RPC_NAME,
			inputSchema: StreamEventsInputSchema,
			async *stream(input, callCtx): AsyncIterable<PluginStreamChunk> {
				const filter = (input ?? {}) as { architectChatId?: string; pathId?: string };
				const queue: LearningPathStreamEvent[] = [];
				let wake: (() => void) | null = null;
				const matchesFilter = (ev: LearningPathStreamEvent): boolean => {
					if (ev.event === "architect.progress" && filter.architectChatId && ev.data.id !== filter.architectChatId) return false;
					if ((ev.event === "paths.changed" || ev.event === "workspace.changed") && filter.pathId && ev.data.pathId && ev.data.pathId !== filter.pathId) return false;
					return true;
				};
				const push = (ev: LearningPathStreamEvent) => {
					if (!matchesFilter(ev)) return;
					if (queue.length >= MAX_STREAM_QUEUE) queue.shift();
					queue.push(ev);
					if (wake) { const w = wake; wake = null; w(); }
				};
				streamListeners.add(push);
				const onAbort = () => { if (wake) { const w = wake; wake = null; w(); } };
				callCtx.signal.addEventListener("abort", onAbort, { once: true });
				ctx.signal.addEventListener("abort", onAbort, { once: true });
				try {
					// Immediately flush HTTP 200 text/event-stream headers so the client never stalls on connect.
					yield { event: "ready", data: { ts: new Date().toISOString() } };
					while (!callCtx.signal.aborted && !ctx.signal.aborted) {
						if (queue.length === 0) {
							await new Promise<void>((resolve) => { wake = resolve; });
							continue;
						}
						const next = queue.shift()!;
						yield { event: next.event, data: next.data };
					}
				} finally {
					streamListeners.delete(push);
					callCtx.signal.removeEventListener("abort", onAbort);
					ctx.signal.removeEventListener("abort", onAbort);
				}
			},
		}),
	);

	return () => {
		for (const unsub of archUnsubscribers.values()) { try { unsub(); } catch { /* ignore */ } }
		archUnsubscribers.clear();
		architectReg?.unregister();
		for (let i = disposers.length - 1; i >= 0; i--) {
			try { disposers[i]!(); } catch { /* ignore */ }
		}
	};
}
