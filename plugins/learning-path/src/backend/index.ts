/** Learning Paths v2 — Twig Core Plugin Backend Entry (apiVersion: 2). */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import { locateLinkedChat, registerNativeBridge } from "./native-bridge.ts";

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

function openExternalPath(targetPath: string): void {
	const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
	const args = process.platform === "win32" ? ["/c", "start", "", targetPath] : [targetPath];
	const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
	child.unref();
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
	let activeArchChatId: string | null = null;
	const archUnsubscribers = new Map<string, () => void>();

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
			const strong = (catalog as { slots?: { strong?: { provider?: string; id?: string } }; models?: Array<{ provider: string; id: string }> }).slots?.strong;
			if (strong?.provider && strong?.id) return { provider: strong.provider, id: strong.id };
			const first = (catalog as { models?: Array<{ provider: string; id: string }> }).models?.[0];
			if (first?.provider && first?.id) return { provider: first.provider, id: first.id };
		} catch { /* catalog unavailable in offline/test env */ }
		return null;
	};

	const ensureArchitect = async (): Promise<ArchitectModelConfig> => {
		if (architectReg && activeModel) return activeModel;
		const model = (await resolveArchitectModel(readConfig())) ?? { provider: "anthropic", id: "claude-sonnet-4-5" };
		architectReg?.unregister();
		architectReg = registerArchitect(ctx, model, {
			store,
			getConfig: readConfig,
			activeChatId: () => activeArchChatId,
			onPathSaved: (saved) => {
				broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "architect" } }, { kind: "paths", pathId: saved.id, reason: "architect" });
			},
		});
		activeModel = model;
		return model;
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
			});
			archUnsubscribers.set(chatId, unsub);
		} catch { /* ignore */ }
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
		if (input.title !== undefined) next.title = input.title.trim();
		if (input.goal !== undefined) next.goal = input.goal.trim();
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
				if (input.sourceAnchor !== undefined) out.sourceAnchor = input.sourceAnchor;
				return out as unknown as PathNode;
			}),
		);
		broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId: saved.id, reason: "node" } }, { kind: "paths", pathId: saved.id, reason: "node" });
		return { path: saved, node: findNode(saved, input.nodeId) };
	});

	reg("paths.delete", ({ pathId }) => {
		const deleted = store.deletePath(pathId);
		if (deleted) broadcast(EVENT_PATHS_CHANGED, { event: "paths.changed", data: { pathId, reason: "delete" } }, { kind: "paths", pathId, reason: "delete" });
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
				if (input.action === "delete") {
					return { ...n, errors: n.errors.filter((e) => e.id !== input.errorId) };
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
						goal: pivot.rationale,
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
		const item = store.saveWorkspaceItem(
			input.pathId,
			{
				...(input.itemId ? { id: input.itemId } : {}),
				kind: input.kind ?? "note",
				title: input.title.trim(),
				...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
				addedBy: input.addedBy ?? "learner",
				links: input.links ?? [],
			},
			input.content,
		);
		const manifest = store.workspace(input.pathId)!;
		broadcast(EVENT_WORKSPACE_CHANGED, { event: "workspace.changed", data: { pathId: input.pathId, itemId: item.id } }, { kind: "workspace", pathId: input.pathId, itemId: item.id });
		return { item, manifest };
	});

	reg("workspace.saveSource", (input) => {
		const ref = store.sources().find((s) => s.sourceId === input.sourceId);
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
		const item = store.updateWorkspaceItemMeta(input.pathId, input.itemId, {
			...(input.title !== undefined ? { title: input.title } : {}),
			...(input.caption !== undefined ? { caption: input.caption } : {}),
			...(input.links !== undefined ? { links: input.links } : {}),
		});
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

	reg("workspace.openExternal", ({ pathId, itemId }) => {
		const targetPath = itemId ? store.workspaceItemFile(pathId, itemId) : store.ensureWorkspaceDirectory(pathId);
		if (!targetPath) throw new Error("No local file exists for this workspace item.");
		openExternalPath(targetPath);
		return { opened: true, targetPath };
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

	reg("sessions.available", () => {
		const linked = new Map<string, { pathId: string; nodeId: string; nodeTitle: string }>();
		for (const p of store.paths()) {
			for (const m of p.modules) {
				for (const n of m.nodes) {
					for (const s of n.childSessions) linked.set(s.chatId, { pathId: p.id, nodeId: n.id, nodeTitle: n.title });
				}
			}
		}
		const sessions: AvailableSessionSummary[] = ctx.learning.listSessions().map((s) => ({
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
				resolved: m.status === "ready" && m.outcome === "passed",
				createdAt: m.createdAt,
			}));
		return { mistakes };
	});

	reg("bridge.graphConcepts", ({ query }) => {
		const q = query?.trim().toLowerCase() ?? "";
		const props = (ctx.learning.graph().nodes ?? []).filter((n) => (n as { kind?: string }).kind !== "implication" && typeof n.statement === "string");
		const concepts: BridgeGraphConcept[] = props
			.filter((n) => !q || n.statement.toLowerCase().includes(q) || (n.aliases ?? []).some((a) => a.toLowerCase().includes(q)))
			.slice(0, 80)
			.map((n) => ({ id: n.id, statement: n.statement, ...(n.aliases?.length ? { aliases: n.aliases } : {}) }));
		return { concepts };
	});

	// ─── Path Architect RPCs ────────────────────────────────────────────────
	reg("architect.get", async ({ chatId, pathId }) => {
		const model = activeModel ?? (await resolveArchitectModel(readConfig()));
		const resolvedId = chatId ?? (pathId ? store.path(pathId)?.architectChatId ?? null : null);
		if (!resolvedId) return { snapshot: null, activeChatId: activeArchChatId, model };
		try {
			const snap = ctx.agents.get(resolvedId);
			activeArchChatId = snap.id;
			watchArchitect(snap.id);
			return { snapshot: snap, activeChatId: snap.id, model };
		} catch {
			return { snapshot: null, activeChatId: activeArchChatId, model };
		}
	});

	reg("architect.create", async ({ pathId }) => {
		await ensureArchitect();
		const snap = ctx.agents.create(ARCHITECT_DEFINITION_ID);
		activeArchChatId = snap.id;
		watchArchitect(snap.id);
		if (pathId) {
			const p = store.path(pathId);
			if (p) store.savePath(parseLearningPath({ ...p, architectChatId: snap.id, updatedAt: new Date().toISOString() }));
		}
		return { snapshot: snap };
	});

	reg("architect.send", async ({ chatId, text, requestId }) => {
		await ensureArchitect();
		activeArchChatId = chatId;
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
		const hasRunning = (() => {
			try { return ctx.agents.list().some((s) => s.status === "running"); } catch { return false; }
		})();
		let resolved = activeModel;
		if (!hasRunning) {
			architectReg?.unregister();
			architectReg = null;
			activeModel = null;
			resolved = await ensureArchitect().catch(() => null);
		}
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
			async *stream(_input, callCtx): AsyncIterable<PluginStreamChunk> {
				const queue: LearningPathStreamEvent[] = [];
				let wake: (() => void) | null = null;
				const push = (ev: LearningPathStreamEvent) => {
					queue.push(ev);
					if (wake) { const w = wake; wake = null; w(); }
				};
				streamListeners.add(push);
				const onAbort = () => { if (wake) { const w = wake; wake = null; w(); } };
				callCtx.signal.addEventListener("abort", onAbort, { once: true });
				ctx.signal.addEventListener("abort", onAbort, { once: true });
				try {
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
