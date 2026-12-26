import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, type AssistantMessage, type Context, type Model } from "@earendil-works/pi-ai";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { clearOpeningPrompt, readOpeningPromptEntry } from "../components/opening-prompt.ts";
import type { MistakeRecord, PluginFrontendContext, PluginInfo, ReadingRecord } from "../src/core/plugins.ts";
import type { ChatStore, GraphStore, ReadingStore } from "../src/core/ports.ts";
import { applyPromptMiddleware } from "../src/server/chat-handler.ts";
import { createPluginHost } from "../src/server/plugin-host.ts";
import { createPluginLearningData } from "../src/server/plugin-learning.ts";
import { createMiddlewarePipeline } from "../src/server/plugins/middleware.ts";
import type { PluginInference } from "../src/core/plugins.ts";
import type { PluginAgentService } from "../src/core/plugin-agents.ts";
import type { PluginWorkerService } from "../src/core/plugin-workers.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

function installMemorySessionStorage(): { restore(): void; map: Map<string, string> } {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
	const map = new Map<string, string>();
	const storage = {
		get length() { return map.size; },
		clear: () => map.clear(),
		getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
		key: (index: number) => [...map.keys()][index] ?? null,
		removeItem: (key: string) => { map.delete(key); },
		setItem: (key: string, value: string) => { map.set(key, String(value)); },
	};
	Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true, writable: true });
	return {
		map,
		restore() {
			if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
			else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
		},
	};
}

function frontendInfo(id = "learning-path"): PluginInfo {
	return {
		id,
		origin: "core",
		enabled: true,
		status: "active",
		revision: "rev-1",
		manifest: {
			apiVersion: 2,
			id,
			name: "Learning Paths",
			version: "2.0.0",
			minAppVersion: "0.9.0",
			main: "main.js",
		},
	};
}

function sampleReading(id: string): ReadingRecord {
	return {
		id,
		kind: "deep-dive",
		mode: "model",
		status: "ready",
		title: `Reading ${id}`,
		anchor: { chatId: "chat_1", topic: "Graph Theory" },
		snapshot: { sessionTitle: "Session 1" },
		body: "# Full Markdown Body\n\nDetailed prose that should not appear in ReadingSummary.",
		terms: [{ term: "Vertex", definition: "A node" }],
		sections: [{ heading: "Intro", body: "Section prose" }],
		sources: [{ title: "CLRS", url: "https://example.com/clrs" }],
		furtherReading: [{ title: "Diestel", url: "https://example.com/diestel", why: "Reference" }],
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-02T00:00:00.000Z",
		version: 1,
	};
}

function sampleMistake(id: string, chatId: string): MistakeRecord {
	return {
		id,
		chatId,
		kind: "missed",
		origin: "quiz",
		question: "What is the time complexity of BFS?",
		yourAnswer: "O(V^2)",
		correctAnswer: "O(V + E)",
		answeredAt: "2026-01-01T00:00:00.000Z",
		sessionTitle: "Graph Traversal",
		sessionKind: "teach",
		sources: [],
		createdAt: "2026-01-01T00:00:00.000Z",
		status: "ready",
		analysis: {
			errorType: "knowledge-gap",
			topic: "BFS complexity",
			whatYouDid: "Used dense matrix bound for adjacency list",
			correct: "Adjacency list visits each vertex and edge once",
			rule: "Count vertex visits plus edge relaxations",
		},
	};
}

describe("ctx.app v2 host extensions (createSession, openReading, openMistakes)", () => {
	it("creates teaching & practice sessions via POST /api/chats and stages optional openingPrompt", async () => {
		const storage = installMemorySessionStorage();
		const requests: Array<{ url: string; method?: string; body: unknown }> = [];
		const navigations: string[] = [];
		let ctx!: PluginFrontendContext;
		let nextId = 0;

		const manager = new PluginFrontendManager({
			pathname: () => "/plugins/learning-path/studio",
			navigate: (p) => navigations.push(p),
			importModule: async () => ({
				activate(context) {
					ctx = context;
				},
			}),
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
				requests.push({ url, method: init?.method, body: parsed });
				nextId++;
				return new Response(JSON.stringify({ id: `chat_created_${nextId}`, title: parsed?.title ?? "Untitled" }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}) as typeof fetch,
		});

		try {
			manager.reconcile([frontendInfo()]);
			await tick();

			const teaching = await ctx.app.createSession({
				title: "BFS Invariants",
				kind: "teaching",
				openingPrompt: "Start teaching session for BFS Invariants.",
			});
			assert.deepEqual(teaching, { chatId: "chat_created_1" });
			assert.deepEqual(requests[0], {
				url: "/api/chats",
				method: "POST",
				body: { title: "BFS Invariants" },
			});
			assert.deepEqual(readOpeningPromptEntry("chat_created_1"), {
				text: "Start teaching session for BFS Invariants.",
				attempted: false,
			});

			const practice = await ctx.app.createSession({
				title: "Practice BFS",
				kind: "practice",
			});
			assert.deepEqual(practice, { chatId: "chat_created_2" });
			assert.deepEqual(requests[1], {
				url: "/api/chats",
				method: "POST",
				body: { title: "Practice BFS", kind: "practice" },
			});
			assert.equal(readOpeningPromptEntry("chat_created_2"), undefined);

			await assert.rejects(
				() => ctx.app.createSession({ title: "Bad", kind: "capstone" as never }),
				/kind must be "teaching" or "practice"/i,
			);
			await assert.rejects(
				() => ctx.app.createSession({ title: "Blank prompt", kind: "teaching", openingPrompt: "   " }),
				/empty or whitespace/i,
			);

			ctx.app.openReading("reading_42");
			ctx.app.openReading("a/b");
			ctx.app.openReading("   ");
			ctx.app.openMistakes();
			assert.deepEqual(navigations, ["/readings/reading_42", "/readings/a%2Fb", "/mistakes"]);

			clearOpeningPrompt("chat_created_1");
			await manager.dispose();

			// After deactivation: navigation is inert and createSession rejects.
			ctx.app.openReading("reading_99");
			ctx.app.openMistakes();
			assert.deepEqual(navigations, ["/readings/reading_42", "/readings/a%2Fb", "/mistakes"]);
			await assert.rejects(
				() => ctx.app.createSession({ title: "Late", kind: "teaching" }),
				/no longer active/i,
			);
		} finally {
			storage.restore();
		}
	});

	it("does not expose v2 ctx.app methods to apiVersion 1 plugins", async () => {
		let v1Ctx!: PluginFrontendContext;
		const manager = new PluginFrontendManager({
			pathname: () => "/",
			navigate: () => {},
			fetch: (async () => new Response(null, { status: 404 })) as typeof fetch,
			importModule: async () => ({ activate(context) { v1Ctx = context; } }),
		});
		manager.reconcile([{
			id: "legacy-v1",
			origin: "community",
			enabled: true,
			status: "active",
			revision: "rev-1",
			manifest: { apiVersion: 1, id: "legacy-v1", name: "Legacy", version: "1.0.0", minAppVersion: "0.9.0", main: "main.js" },
		}]);
		await tick();
		assert.equal("createSession" in v1Ctx.app, false);
		assert.equal("openReading" in v1Ctx.app, false);
		assert.equal("openMistakes" in v1Ctx.app, false);
		await manager.dispose();
	});

	it("fails cleanly if sessionStorage rejects while staging openingPrompt", async () => {
		const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
		Object.defineProperty(globalThis, "sessionStorage", {
			configurable: true,
			value: {
				getItem: () => null,
				setItem: () => { throw new Error("QuotaExceededError"); },
				removeItem: () => {},
				clear: () => {},
			},
		});
		let ctx!: PluginFrontendContext;
		const manager = new PluginFrontendManager({
			pathname: () => "/",
			navigate: () => {},
			importModule: async () => ({ activate(context) { ctx = context; } }),
			fetch: (async () => new Response(JSON.stringify({ id: "chat_quota" }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
		});
		try {
			manager.reconcile([frontendInfo()]);
			await tick();
			await assert.rejects(
				() => ctx.app.createSession({ title: "Overflow", kind: "teaching", openingPrompt: "Hello" }),
				/session|storage|prompt/i,
			);
			await manager.dispose();
		} finally {
			if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
			else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
		}
	});
});

describe("ctx.learning v2 read-only extensions (listReadings, getReading, listMistakes)", () => {
	const baseStores = {
		chatStore: { getChat: () => null, listChats: () => [] } as unknown as ChatStore,
		graphStore: {
			readNodes: () => [],
			readChains: () => [],
			readCheckpoints: () => [],
			readCoverage: () => [],
			readSources: () => [],
			readPositions: () => ({}),
		} as unknown as GraphStore,
	};

	it("returns reading summaries, full readings by id, and filtered mistakes with validation", () => {
		const r1 = sampleReading("read_1");
		const r2 = sampleReading("read_2");
		const m1 = sampleMistake("m_1", "chat_1");
		const m2 = sampleMistake("m_2", "chat_2");
		const readingStore: Pick<ReadingStore, "listReadings" | "getReading"> = {
			listReadings: () => [r1, r2],
			getReading: (id) => (id === "read_1" ? r1 : id === "read_2" ? r2 : null),
		};

		const reader = createPluginLearningData({
			directory: "/learning",
			...baseStores,
			readingStore,
			readMistakes: () => [m1, m2],
			isBusy: () => false,
			isCompacting: () => false,
			readMetadata: () => null,
		});

		const summaries = reader.listReadings();
		assert.equal(summaries.length, 2);
		assert.equal(summaries[0]!.id, "read_1");
		assert.equal(summaries[0]!.title, "Reading read_1");
		assert.equal("body" in summaries[0]!, false);
		assert.equal("snapshot" in summaries[0]!, false);
		assert.equal("sections" in summaries[0]!, false);

		assert.deepEqual(reader.getReading("read_1"), r1);
		assert.equal(reader.getReading("missing"), null);
		assert.throws(() => reader.getReading("../secret"), /Invalid/);

		assert.deepEqual(reader.listMistakes(), [m1, m2]);
		assert.deepEqual(reader.listMistakes({ chatId: "chat_1" }), [m1]);
		assert.deepEqual(reader.listMistakes({ chatId: "chat_missing" }), []);
		assert.throws(() => reader.listMistakes({ chatId: "../../oops" }), /Invalid/);
	});

	it("gracefully returns [] / null when optional readingStore & readMistakes are omitted", () => {
		const reader = createPluginLearningData({
			directory: "/learning",
			...baseStores,
			isBusy: () => false,
			isCompacting: () => false,
			readMetadata: () => null,
		});
		assert.deepEqual(reader.listReadings(), []);
		assert.equal(reader.getReading("read_1"), null);
		assert.deepEqual(reader.listMistakes(), []);
		assert.deepEqual(reader.listMistakes({ chatId: "chat_1" }), []);
	});

	it("gates listReadings/getReading/listMistakes under learning:read for v2 plugins", async () => {
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-host-ext-v2-")));
		try {
			const coreDir = path.join(root, "core-plugins");
			const communityDir = path.join(root, "plugins");
			const coreDataDir = path.join(root, "core-data");
			fs.mkdirSync(path.join(coreDir, "allowed-v2"), { recursive: true });
			fs.mkdirSync(path.join(coreDir, "denied-v2"), { recursive: true });
			fs.mkdirSync(communityDir, { recursive: true });

			fs.writeFileSync(
				path.join(coreDir, "allowed-v2", "manifest.json"),
				JSON.stringify({
					apiVersion: 2,
					id: "allowed-v2",
					name: "Allowed",
					version: "1.0.0",
					minAppVersion: "0.9.0",
					backend: "backend.cjs",
					capabilities: ["learning:read"],
				}),
			);
			fs.writeFileSync(
				path.join(coreDir, "allowed-v2", "backend.cjs"),
				`module.exports = { activate(ctx) {
					ctx.rpc.register({ name: "probe", handler: () => ({
						readings: ctx.learning.listReadings().map(r => r.id),
						one: ctx.learning.getReading("read_1")?.title ?? null,
						mistakes: ctx.learning.listMistakes({ chatId: "chat_1" }).map(m => m.id),
					}) });
				} };`,
			);

			fs.writeFileSync(
				path.join(coreDir, "denied-v2", "manifest.json"),
				JSON.stringify({
					apiVersion: 2,
					id: "denied-v2",
					name: "Denied",
					version: "1.0.0",
					minAppVersion: "0.9.0",
					backend: "backend.cjs",
					capabilities: [],
				}),
			);
			fs.writeFileSync(
				path.join(coreDir, "denied-v2", "backend.cjs"),
				`module.exports = { activate(ctx) {
					ctx.rpc.register({ name: "listReadings", handler: () => ctx.learning.listReadings() });
					ctx.rpc.register({ name: "getReading", handler: () => ctx.learning.getReading("read_1") });
					ctx.rpc.register({ name: "listMistakes", handler: () => ctx.learning.listMistakes() });
				} };`,
			);

			const learning = createPluginLearningData({
				directory: root,
				...baseStores,
				readingStore: {
					listReadings: () => [sampleReading("read_1")],
					getReading: (id) => (id === "read_1" ? sampleReading("read_1") : null),
				},
				readMistakes: () => [sampleMistake("m_1", "chat_1")],
				isBusy: () => false,
				isCompacting: () => false,
				readMetadata: () => null,
			});

			const host = createPluginHost({
				directory: communityDir,
				dataRoot: root,
				core: { directory: coreDir, dataDirectory: coreDataDir, ids: ["allowed-v2", "denied-v2"] },
				appVersion: "0.9.0",
				createServices: () => ({
					learning,
					inference: {} as PluginInference,
					agents: {} as PluginAgentService,
					workers: {} as PluginWorkerService,
					createBackgroundTool: () => { throw new Error("unused"); },
				}),
			});

			await host.initialize();
			await host.setEnabled("allowed-v2", true);
			await host.setEnabled("denied-v2", true);

			const ok = await host.call("allowed-v2", "probe");
			assert.deepEqual(ok, { readings: ["read_1"], one: "Reading read_1", mistakes: ["m_1"] });

			await assert.rejects(() => host.call("denied-v2", "listReadings"), /learning:read/i);
			await assert.rejects(() => host.call("denied-v2", "getReading"), /learning:read/i);
			await assert.rejects(() => host.call("denied-v2", "listMistakes"), /learning:read/i);

			await host.dispose();
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("hides v2 learning methods (listReadings, getReading, listMistakes) from apiVersion 1 plugins", async () => {
		const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-host-ext-v1-")));
		try {
			const coreDir = path.join(root, "core-plugins");
			const communityDir = path.join(root, "plugins");
			const coreDataDir = path.join(root, "core-data");
			fs.mkdirSync(path.join(coreDir, "legacy-v1"), { recursive: true });
			fs.mkdirSync(communityDir, { recursive: true });
			fs.writeFileSync(
				path.join(coreDir, "legacy-v1", "manifest.json"),
				JSON.stringify({ apiVersion: 1, id: "legacy-v1", name: "Legacy", version: "1.0.0", minAppVersion: "0.9.0", backend: "backend.cjs" }),
			);
			fs.writeFileSync(
				path.join(coreDir, "legacy-v1", "backend.cjs"),
				`module.exports = { activate(ctx) {
					ctx.handle("keys", () => Object.keys(ctx.learning).sort());
				} };`,
			);
			const learning = createPluginLearningData({
				directory: root,
				...baseStores,
				readingStore: { listReadings: () => [sampleReading("read_1")], getReading: () => null },
				readMistakes: () => [sampleMistake("m_1", "chat_1")],
				isBusy: () => false,
				isCompacting: () => false,
				readMetadata: () => null,
			});
			const host = createPluginHost({
				directory: communityDir,
				dataRoot: root,
				core: { directory: coreDir, dataDirectory: coreDataDir, ids: ["legacy-v1"] },
				appVersion: "0.9.0",
				createServices: () => ({
					learning,
					inference: {} as PluginInference,
					agents: {} as PluginAgentService,
					workers: {} as PluginWorkerService,
					createBackgroundTool: () => { throw new Error("unused"); },
				}),
			});
			await host.initialize();
			await host.setEnabled("legacy-v1", true);
			const keys = await host.call("legacy-v1", "keys");
			assert.deepEqual(keys, ["directory", "getSession", "graph", "listSessions", "readGraphFile"]);
			await host.dispose();
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("middleware.onPrompt systemPrompt propagation across agent adapters", () => {
	const fauxModel: Model<"anthropic-messages"> = {
		id: "faux-model",
		name: "Faux",
		api: "anthropic-messages",
		provider: "anthropic",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 4096,
	};

	function makeFauxStream(captured: Context[]) {
		return (_model: Model<any>, context: Context) => {
			captured.push(context);
			const stream = createAssistantMessageEventStream();
			const message: AssistantMessage = {
				role: "assistant",
				content: [{ type: "text", text: "Acknowledged." }],
				api: fauxModel.api,
				provider: fauxModel.provider,
				model: fauxModel.id,
				usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: Date.now(),
			};
			queueMicrotask(() => {
				stream.push({ type: "done", reason: "stop", message });
				stream.end();
			});
			return stream;
		};
	}

	it("propagates middleware-appended prompt into real Pi Agent state, messages[0], tools, and provider streamFn while leaving unlinked chats untouched", async () => {
		const pipeline = createMiddlewarePipeline();
		const controller = new AbortController();
		pipeline.registerPrompt(
			"learning-path",
			{ id: "brief" },
			(ctx) => {
				if (ctx.chatId !== "linked_chat") return;
				return { append: "PRIVATE NODE BRIEF: Focus on loop invariants." };
			},
			controller.signal,
		);

		const sampleTool = {
			name: "lp_tool",
			label: "LP Tool",
			description: "Test tool",
			parameters: { type: "object", properties: {} },
			execute: async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }),
		};

		// 1. Linked chat on real Pi Agent (read-only getter state.systemPrompt)
		const linkedCaptured: Context[] = [];
		const linkedAgent = new Agent({
			initialState: {
				systemPrompt: "BASE TEACHER PROMPT",
				model: fauxModel,
				tools: [sampleTool],
				messages: [],
			},
			streamFn: makeFauxStream(linkedCaptured),
		});

		const linkedChanged = await applyPromptMiddleware(linkedAgent, pipeline, { chatId: "linked_chat", agent: "teacher" });
		assert.equal(linkedChanged, true);
		assert.equal(linkedAgent.state.systemPrompt, "BASE TEACHER PROMPT\n\nPRIVATE NODE BRIEF: Focus on loop invariants.");
		const leading = linkedAgent.state.messages[0] as { role: string; content: string; toolsAdded?: Array<{ name: string }> };
		assert.equal(leading.role, "system");
		assert.equal(leading.content, "BASE TEACHER PROMPT\n\nPRIVATE NODE BRIEF: Focus on loop invariants.");
		assert.deepEqual(leading.toolsAdded?.map((t) => t.name), ["lp_tool"]);

		// Run a real turn and verify the provider streamFn actually sees the updated system prompt.
		await linkedAgent.prompt("Ready to begin.");
		assert.equal(linkedCaptured.length, 1);
		assert.equal(
			getCurrentSystemPrompt(linkedCaptured[0]!.messages),
			"BASE TEACHER PROMPT\n\nPRIVATE NODE BRIEF: Focus on loop invariants.",
		);

		// 2. Unlinked chat on real Pi Agent — byte-for-byte & reference untouched.
		const unlinkedCaptured: Context[] = [];
		const unlinkedAgent = new Agent({
			initialState: {
				systemPrompt: "BASE TEACHER PROMPT",
				model: fauxModel,
				tools: [sampleTool],
				messages: [],
			},
			streamFn: makeFauxStream(unlinkedCaptured),
		});
		const messagesBefore = unlinkedAgent.state.messages;
		const unlinkedChanged = await applyPromptMiddleware(unlinkedAgent, pipeline, { chatId: "unlinked_chat", agent: "teacher" });
		assert.equal(unlinkedChanged, false);
		assert.equal(unlinkedAgent.state.messages, messagesBefore);
		assert.equal(unlinkedAgent.state.systemPrompt, "BASE TEACHER PROMPT");
		await unlinkedAgent.prompt("Hello.");
		assert.equal(getCurrentSystemPrompt(unlinkedCaptured[0]!.messages), "BASE TEACHER PROMPT");

		// 3. Antigravity ACP-style Proxy over Pi Agent state — updates state.systemPrompt without throwing.
		const acpBase = new Agent({
			initialState: {
				systemPrompt: "BASE ACP PROMPT",
				model: fauxModel,
				tools: [],
				messages: [],
			},
			streamFn: makeFauxStream([]),
		});
		const acpProxyState = new Proxy(acpBase.state, {
			get(target, prop) { return Reflect.get(target, prop, target); },
			set(target, prop, value) { return Reflect.set(target, prop, value, target); },
		});
		const acpChanged = await applyPromptMiddleware(
			{ state: acpProxyState } as unknown as Pick<Agent, "state">,
			pipeline,
			{ chatId: "linked_chat", agent: "practice" },
		);
		assert.equal(acpChanged, true);
		assert.equal(acpProxyState.systemPrompt, "BASE ACP PROMPT\n\nPRIVATE NODE BRIEF: Focus on loop invariants.");

		// 4. Plain writable-state agent double (systemPrompt is a plain data property, not a getter).
		const plainAgent = {
			state: {
				systemPrompt: "BASE PLAIN PROMPT",
				tools: [],
				messages: [{ role: "user", content: "Hi", timestamp: 1 }],
			},
		};
		const plainChanged = await applyPromptMiddleware(
			plainAgent as unknown as Pick<Agent, "state">,
			pipeline,
			{ chatId: "linked_chat", agent: "prober" },
		);
		assert.equal(plainChanged, true);
		assert.equal(plainAgent.state.systemPrompt, "BASE PLAIN PROMPT\n\nPRIVATE NODE BRIEF: Focus on loop invariants.");
		assert.equal(plainAgent.state.messages[0]?.role, "system");
		assert.equal(plainAgent.state.messages[0]?.content, "BASE PLAIN PROMPT\n\nPRIVATE NODE BRIEF: Focus on loop invariants.");
	});
});
