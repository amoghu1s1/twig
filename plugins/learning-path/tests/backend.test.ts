import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
	PluginBackendContextV2,
	PluginRpcDefinition,
	PluginStreamRpcDefinition,
	PluginTools,
	PromptMiddlewareFn,
} from "learnharness-plugin-api";
import { activate } from "../src/backend/index.ts";
import { openLearningPathStore } from "../src/core/store.ts";

function makeMockBackendContext(dataDirectory: string) {
	const ac = new AbortController();
	let configData: Record<string, unknown> = {};
	const rpcs = new Map<string, PluginRpcDefinition>();
	const streams = new Map<string, PluginStreamRpcDefinition>();
	const promptHooks: PromptMiddlewareFn[] = [];
	const toolContribs: PluginTools[] = [];
	const qDefs: unknown[] = [];
	const pDefs: unknown[] = [];
	const busPublished: Array<{ topic: string; data: unknown }> = [];
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const appEventListeners: Array<(ev: { type: string }) => void> = [];
	const graphListeners: Array<() => void> = [];
	const chats = new Map<string, { id: string; title: string; kind?: "teach" | "practice" | "capstone"; updatedAt: string }>([
		["chat-linked", { id: "chat-linked", title: "LDE Teach", kind: "teach", updatedAt: "2026-12-25T10:00:00.000Z" }],
		["chat-unlinked", { id: "chat-unlinked", title: "Random Chat", kind: "teach", updatedAt: "2026-12-25T10:00:00.000Z" }],
		["chat-capstone", { id: "chat-capstone", title: "Capstone", kind: "capstone", updatedAt: "2026-12-25T10:00:00.000Z" }],
	]);
	const readings = [
		{ id: "read-1", kind: "overview", mode: "local", status: "ready", title: "OSTEP Ch. 6", body: "Trap tables explained.", updatedAt: "2026-12-25T09:00:00.000Z", createdAt: "2026-12-25T09:00:00.000Z", anchor: {}, snapshot: {} },
	];
	const mistakes = [
		{ id: "m-1", chatId: "chat-linked", kind: "missed", origin: "quiz", question: "What sets the IDT?", yourAnswer: "User app", correctAnswer: "OS kernel at boot", answeredAt: "2026-12-25T10:05:00.000Z", sessionTitle: "LDE Teach", sessionKind: "teach", sources: [], createdAt: "2026-12-25T10:05:00.000Z", status: "ready", analysis: { errorType: "knowledge-gap", topic: "Privilege boundary", whatYouDid: "Guessed user app", correct: "OS kernel sets IDT", rule: "Ring 0 owns IDT" } },
	];

	const ctx = {
		apiVersion: 2 as const,
		manifest: { apiVersion: 2 as const, id: "learning-path", name: "Learning Paths", version: "2.0.0", minAppVersion: "0.9.0", capabilities: ["learning:read", "inference", "middleware:prompt", "rpc:stream"] },
		directory: dataDirectory,
		dataDirectory,
		signal: ac.signal,
		capabilities: new Set(["learning:read", "inference", "middleware:prompt", "rpc:stream"]),
		cleanup: () => {},
		config: {
			get: () => ({ ...configData }),
			set: (next: Record<string, unknown>) => { configData = { ...next }; },
			patch: (partial: Record<string, unknown>) => { configData = { ...configData, ...partial }; return { ...configData }; },
		},
		rpc: {
			register: (def: PluginRpcDefinition) => { rpcs.set(def.name, def); return () => { rpcs.delete(def.name); }; },
			registerStream: (def: PluginStreamRpcDefinition) => { streams.set(def.name, def); return () => { streams.delete(def.name); }; },
		},
		middleware: {
			onPrompt: (_opts: unknown, fn: PromptMiddlewareFn) => { promptHooks.push(fn); return () => {}; },
			onTurnBefore: () => () => {},
			onTurnAfter: () => () => {},
			onGraphWrite: () => () => {},
		},
		lifecycle: {
			onAppBoot: () => () => {},
			onShutdown: () => () => {},
			onChatCreated: () => () => {},
			onTurnSettled: () => () => {},
			onGraphChanged: (fn: () => void) => { graphListeners.push(fn); return () => {}; },
		},
		bus: {
			publish: (topic: string, data?: unknown) => { busPublished.push({ topic, data }); },
			subscribe: () => () => {},
		},
		events: {
			on: (fn: (ev: { type: string }) => void) => { appEventListeners.push(fn); return () => {}; },
			emit: (topic: string, data?: unknown) => { emitted.push({ topic, data }); },
		},
		registerTools: (c: PluginTools) => { toolContribs.push(c); return () => {}; },
		registerInstructions: () => () => {},
		registerQuestionType: (def: unknown) => { qDefs.push(def); return () => {}; },
		registerProblemType: (def: unknown) => { pDefs.push(def); return () => {}; },
		handle: () => () => {},
		agents: {
			register: () => () => {},
			create: () => ({ version: 1, id: "arch-1", definitionId: "learning-path-architect", createdAt: "2026-12-25T10:00:00.000Z", updatedAt: "2026-12-25T10:00:00.000Z", messages: [], pending: [], status: "idle", acceptedInputs: [] }),
			list: () => [],
			get: () => ({ version: 1, id: "arch-1", definitionId: "learning-path-architect", createdAt: "2026-12-25T10:00:00.000Z", updatedAt: "2026-12-25T10:00:00.000Z", messages: [], pending: [], status: "idle", acceptedInputs: [] }),
			send: async () => ({ version: 1, id: "arch-1", definitionId: "learning-path-architect", createdAt: "2026-12-25T10:00:00.000Z", updatedAt: "2026-12-25T10:00:00.000Z", messages: [], pending: [], status: "running", acceptedInputs: [] }),
			answer: async () => { throw new Error("unused"); },
			run: async () => { throw new Error("unused"); },
			abort: () => {},
			subscribe: () => () => {},
			dispose: async () => {},
		},
		inference: {
			catalog: async () => ({ slots: { strong: { model: { provider: "anthropic", id: "claude-sonnet-4-5" } } }, models: [] }),
		},
		learning: {
			directory: dataDirectory,
			listSessions: () => [...chats.values()],
			getSession: (id: string) => chats.get(id) ?? null,
			graph: () => ({
				nodes: [
					{ id: "g-1", statement: "Trap table maps trap numbers to handlers.", source: "other-chat" },
					{ id: "arg_123", statement: "Internal implication node should never leak.", source: "other-chat" },
				],
			}),
			readGraphFile: () => [],
			listReadings: () => readings,
			getReading: (id: string) => readings.find((r) => r.id === id) ?? null,
			listMistakes: () => mistakes,
		},
	} as unknown as PluginBackendContextV2;

	const callRpc = async <T>(name: string, input: unknown = {}): Promise<T> => {
		const def = rpcs.get(name);
		assert.ok(def, `Missing RPC ${name}`);
		return (await def.handler(input, { pluginId: "learning-path", signal: ac.signal })) as T;
	};

	return { ctx, ac, callRpc, rpcs, streams, promptHooks, toolContribs, qDefs, pDefs, busPublished, emitted, appEventListeners, graphListeners };
}

test("v2 backend wires typed RPCs, middleware.onPrompt isolation, link-scoped tools, Readings/Mistakes bridge, and ctx.bus", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-backend-"));
	try {
		// Seed a path in the store before activation
		const now = "2026-12-25T10:00:00.000Z";
		const seeded = openLearningPathStore(dir).savePath({
			id: "path-os",
			title: "OS Path",
			goal: "Learn OS basics.",
			createdAt: now,
			updatedAt: now,
			sourceSpine: { mode: "canonical", references: [{ title: "OSTEP", kind: "textbook" }] },
			modules: [{
				id: "m1",
				title: "Virtualization",
				nodes: [{
					id: "n1", type: "concept", title: "Trap Tables", goal: "Understand IDT setup.",
					sourceAnchor: { reference: "OSTEP", chapter: "Ch. 6", readingId: "read-1" },
					interleavesNodeIds: [], progression: "unstarted",
					childSessions: [], errors: [], pivotSuggestions: [],
				}],
			}],
		});
		assert.equal(seeded.id, "path-os");

		const mock = makeMockBackendContext(dir);
		const dispose = await activate(mock.ctx);

		assert.equal(mock.qDefs.length, 5);
		assert.equal(mock.pDefs.length, 5);
		assert.equal(mock.promptHooks.length, 1);
		assert.ok(mock.streams.has("events.stream"));

		// CRIT-01: SSE events.stream immediately emits a "ready" event on connect
		const streamDef = mock.streams.get("events.stream")!;
		const streamAc = new AbortController();
		const iter = streamDef.stream({}, { pluginId: "learning-path", signal: streamAc.signal })[Symbol.asyncIterator]();
		const first = await iter.next();
		assert.equal(first.done, false);
		assert.equal((first.value as { event?: string }).event, "ready");
		streamAc.abort();
		await iter.return?.();

		// HIGH-01: arg_* implication nodes are filtered from bridge.graphConcepts
		const graphRes = await mock.callRpc<{ concepts: Array<{ id: string }> }>("bridge.graphConcepts", {});
		assert.deepEqual(graphRes.concepts.map((c) => c.id), ["g-1"]);

		// MED-01 & MED-02: sessions.available excludes capstone; sessions.link validates existence/capstone/kind
		const avail = await mock.callRpc<{ sessions: Array<{ chatId: string }> }>("sessions.available", {});
		assert.equal(avail.sessions.some((s) => s.chatId === "chat-capstone"), false);
		await assert.rejects(() => mock.callRpc("sessions.link", { pathId: "path-os", nodeId: "n1", chatId: "chat-missing", kind: "teaching" }), /Unknown chat/);
		await assert.rejects(() => mock.callRpc("sessions.link", { pathId: "path-os", nodeId: "n1", chatId: "chat-capstone", kind: "teaching" }), /Capstone/);
		await assert.rejects(() => mock.callRpc("sessions.link", { pathId: "path-os", nodeId: "n1", chatId: "chat-unlinked", kind: "practice" }), /mismatch/);

		// Link chat-linked to n1 and attach a workspace note
		await mock.callRpc("sessions.link", { pathId: "path-os", nodeId: "n1", chatId: "chat-linked", kind: "teaching" });
		const noteRes = await mock.callRpc<{ item: { id: string } }>("workspace.saveNote", {
			pathId: "path-os", title: "IDT Notes", content: "Secret note body", links: [{ to: "n1", rel: "informs" }],
		});
		const unlinkedNote = await mock.callRpc<{ item: { id: string } }>("workspace.saveNote", {
			pathId: "path-os", title: "Private Scratch", content: "Do not read", links: [],
		});

		// Enable graph context
		await mock.callRpc("settings.update", { graphContextEnabled: true });

		// 1. middleware.onPrompt: linked chat gets private brief + graph + reading; unlinked chat gets undefined (no-op)
		const promptHook = mock.promptHooks[0]!;
		const unlinkedPrompt = await promptHook({ chatId: "chat-unlinked", agent: "teacher", systemPrompt: "BASE" }, mock.ac.signal);
		assert.equal(unlinkedPrompt, undefined);

		const linkedPrompt = await promptHook({ chatId: "chat-linked", agent: "teacher", systemPrompt: "BASE" }, mock.ac.signal);
		assert.ok(linkedPrompt && "append" in linkedPrompt && linkedPrompt.append?.includes("Trap Tables"));
		assert.ok(linkedPrompt.append?.includes("OSTEP Ch. 6"));
		assert.ok(linkedPrompt.append?.includes("IDT Notes"));
		assert.equal(linkedPrompt.append?.includes("Secret note body"), false, "Brief must list workspace title only, never full body");
		assert.ok(linkedPrompt.append?.includes("Trap table maps trap numbers"));

		// 2. Per-turn native tools: [] for unlinked; 7 tools (including graph search) for linked
		const toolContrib = mock.toolContribs[0]!;
		assert.equal(toolContrib.create({ chatId: "chat-unlinked", agent: "teacher" }).length, 0);
		const linkedTools = toolContrib.create({ chatId: "chat-linked", agent: "teacher" });
		assert.equal(linkedTools.length, 7);

		// Link-scoped workspace tool: allows linked note, refuses unlinked note
		const readWs = linkedTools.find((t) => t.name === "learning_path_read_workspace_item")!;
		const okRead = await readWs.execute("tc1", { itemId: noteRes.item.id }, mock.ac.signal);
		assert.ok((okRead.content[0] as { text: string }).text.includes("Secret note body"));
		const badRead = await readWs.execute("tc2", { itemId: unlinkedNote.item.id }, mock.ac.signal);
		assert.ok((badRead.content[0] as { text: string }).text.includes("not linked"));

		// Suggest pivot tool creates pending pivot; pivots.decide accept inserts bridge node
		const suggest = linkedTools.find((t) => t.name === "learning_path_suggest_pivot")!;
		const pivRes = await suggest.execute("tc3", { proposalType: "bridge", title: "CPU Privilege Rings", rationale: "Missing ring 0 vs 3 prerequisite." }, mock.ac.signal);
		const pivotId = (pivRes.details as { pivotId: string }).pivotId;
		const decided = await mock.callRpc<{ insertedNode?: { type: string; title: string } }>("pivots.decide", {
			pathId: "path-os", nodeId: "n1", pivotId, decision: "accept",
		});
		assert.equal(decided.insertedNode?.type, "bridge");
		assert.equal(decided.insertedNode?.title, "CPU Privilege Rings");

		// 3. Readings & Mistakes bridge RPCs
		const readingsRes = await mock.callRpc<{ readings: Array<{ id: string }> }>("bridge.listReadings");
		assert.equal(readingsRes.readings[0]?.id, "read-1");
		const mistakesRes = await mock.callRpc<{ mistakes: Array<{ id: string }> }>("bridge.nodeMistakes", { pathId: "path-os", nodeId: "n1" });
		assert.equal(mistakesRes.mistakes[0]?.id, "m-1");

		// 4. sessions.prepare returns crisp 1-line opener with zero private graph leakage
		const prep = await mock.callRpc<{ openingPrompt: string }>("sessions.prepare", { pathId: "path-os", nodeId: "n1", kind: "teaching" });
		assert.equal(prep.openingPrompt.includes("\n"), false);
		assert.equal(prep.openingPrompt.includes("Trap table maps"), false);

		// 5. ctx.bus published live change events
		assert.ok(mock.busPublished.some((e) => e.topic === "learning-path:changed"));

		dispose();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
