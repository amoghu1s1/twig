import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
	parsePluginManifest,
	type PluginCapability,
	type PluginStreamChunk,
} from "../src/core/plugins.ts";
import {
	compareSemver,
	createCapabilityEnforcer,
	createContributionRegistry,
	createGraphWriteService,
	createHostEventBus,
	createLocalNetworkService,
	createMiddlewarePipeline,
	createPluginConfigStore,
	createVaultFsService,
	executeGraphWrite,
	migrateLegacyPluginData,
	PluginCapabilityError,
	resolveCapabilityGrant,
	validateRpcInput,
} from "../src/server/plugins/index.ts";
import { createPluginTransport } from "../src/server/plugin-transport.ts";

describe("Plugin API v2 manifest parsing (dual-version 1 | 2)", () => {
	const base = {
		id: "sample-plugin",
		name: "Sample Plugin",
		version: "1.0.0",
		minAppVersion: "0.9.0",
		backend: "backend.cjs",
	};

	it("preserves apiVersion: 1 parsing", () => {
		const m = parsePluginManifest({ ...base, apiVersion: 1 }, "sample-plugin", "0.9.0");
		assert.equal(m.apiVersion, 1);
		assert.equal(m.id, "sample-plugin");
	});

	it("parses apiVersion: 2 with capabilities, dependencies, and settingsNamespace", () => {
		const m = parsePluginManifest(
			{
				...base,
				apiVersion: 2,
				capabilities: ["learning:read", "middleware:prompt", "learning:read"],
				dependencies: { "rich-code-blocks": "1.0.0" },
				settingsNamespace: "sample-ns",
			},
			"sample-plugin",
			"0.9.0",
		);
		assert.equal(m.apiVersion, 2);
		assert.deepEqual(m.capabilities, ["learning:read", "middleware:prompt"]);
		assert.deepEqual(m.dependencies, { "rich-code-blocks": "1.0.0" });
		assert.equal(m.settingsNamespace, "sample-ns");
	});

	it("rejects unknown capabilities and unsupported apiVersion", () => {
		assert.throws(
			() => parsePluginManifest({ ...base, apiVersion: 2, capabilities: ["root:sudo"] }, "sample-plugin", "0.9.0"),
			/capabilities/i,
		);
		assert.throws(
			() => parsePluginManifest({ ...base, apiVersion: 3 }, "sample-plugin", "0.9.0"),
			/apiVersion/i,
		);
	});
});

describe("v2 capability resolution & strict runtime enforcement", () => {
	const v2Manifest = parsePluginManifest(
		{
			apiVersion: 2,
			id: "sync-pack",
			name: "Sync Pack",
			version: "1.0.0",
			minAppVersion: "0.9.0",
			backend: "backend.cjs",
			capabilities: ["learning:read", "network:local", "fs:vault"],
		},
		"sync-pack",
		"0.9.0",
	);

	it("auto-grants all declared capabilities for core plugins", () => {
		const grant = resolveCapabilityGrant(v2Manifest, "core");
		assert.deepEqual(grant, {
			granted: ["learning:read", "network:local", "fs:vault"],
			pending: [],
			denied: [],
		});
	});

	it("requires explicit consent for privileged capabilities on community plugins", () => {
		const initial = resolveCapabilityGrant(v2Manifest, "community");
		assert.deepEqual(initial, {
			granted: ["learning:read"],
			pending: ["network:local", "fs:vault"],
			denied: [],
		});
		const afterDecision = resolveCapabilityGrant(v2Manifest, "community", {
			granted: ["network:local"],
			denied: ["fs:vault"],
		});
		assert.deepEqual(afterDecision, {
			granted: ["learning:read", "network:local"],
			pending: [],
			denied: ["fs:vault"],
		});
	});

	it("throws 403 PluginCapabilityError on undeclared or ungranted capability access", () => {
		const enforcer = createCapabilityEnforcer(
			"sync-pack",
			["learning:read", "network:local"],
			new Set<PluginCapability>(["learning:read"]),
		);
		assert.doesNotThrow(() => enforcer.assert("learning:read"));
		assert.throws(
			() => enforcer.assert("network:local"),
			(err: unknown) => err instanceof PluginCapabilityError && err.status === 403 && /consent/i.test(err.message),
		);
		assert.throws(
			() => enforcer.assert("graph:write"),
			(err: unknown) => err instanceof PluginCapabilityError && err.status === 403 && /undeclared/i.test(err.message),
		);
	});
});

describe("v2 middleware pipeline (ordering, fail-open errors & timeouts)", () => {
	it("runs middleware in ascending priority order with pluginId tie-break", async () => {
		const pipeline = createMiddlewarePipeline();
		const controller = new AbortController();
		const order: string[] = [];

		pipeline.registerPrompt("beta", { id: "m1", priority: 10 }, () => {
			order.push("beta:10");
			return { append: "from-beta" };
		}, controller.signal);
		pipeline.registerPrompt("alpha", { id: "m1", priority: 10 }, () => {
			order.push("alpha:10");
			return { append: "from-alpha" };
		}, controller.signal);
		pipeline.registerPrompt("gamma", { id: "m0", priority: -5 }, () => {
			order.push("gamma:-5");
			return { append: "from-gamma" };
		}, controller.signal);

		const res = await pipeline.runPrompt({
			chatId: "c1",
			agent: "teacher",
			systemPrompt: "BASE",
		});

		assert.deepEqual(order, ["gamma:-5", "alpha:10", "beta:10"]);
		assert.equal(res.systemPrompt, "BASE\n\nfrom-gamma\n\nfrom-alpha\n\nfrom-beta");
	});

	it("fails open on errors and timeouts while preserving last valid state and recording warnings", async () => {
		const warnings: string[] = [];
		const pipeline = createMiddlewarePipeline({
			onWarning: (w) => warnings.push(`${w.pluginId}:${w.reason}`),
		});
		const controller = new AbortController();

		pipeline.registerTurnBefore("p1", { id: "good-1", priority: 1 }, (ctx) => ({
			userInput: `${ctx.userInput} [p1]`,
		}), controller.signal);
		pipeline.registerTurnBefore("p2", { id: "throws", priority: 2 }, () => {
			throw new Error("boom");
		}, controller.signal);
		pipeline.registerTurnBefore("p3", { id: "slow", priority: 3, timeoutMs: 25 }, async () => {
			await new Promise((r) => setTimeout(r, 150));
			return { userInput: "SHOULD_NOT_APPLY" };
		}, controller.signal);
		pipeline.registerTurnBefore("p4", { id: "good-2", priority: 4 }, (ctx) => ({
			userInput: `${ctx.userInput} [p4]`,
		}), controller.signal);

		const res = await pipeline.runTurnBefore({
			chatId: "c1",
			kind: "teach",
			userInput: "hello",
		});

		assert.equal(res.userInput, "hello [p1] [p4]");
		assert.deepEqual(warnings, ["p2:error", "p3:timeout"]);
		assert.equal(pipeline.warnings().length, 2);
	});

	it("removes all hooks for a plugin on unregisterPlugin", async () => {
		const pipeline = createMiddlewarePipeline();
		const controller = new AbortController();
		let fired = 0;

		pipeline.registerPrompt("ephemeral", { id: "p" }, () => ({ append: "X" }), controller.signal);
		pipeline.registerLifecycle("ephemeral", "turn-settled", () => { fired++; }, controller.signal);
		pipeline.unregisterPlugin("ephemeral");

		const res = await pipeline.runPrompt({ chatId: "c1", agent: "teacher", systemPrompt: "BASE" });
		await pipeline.emitLifecycle({ type: "turn-settled", chatId: "c1", kind: "teach", messageCount: 1 });
		assert.equal(res.systemPrompt, "BASE");
		assert.equal(fired, 0);
	});
});

describe("v2 config store, legacy storage migration, and event bus", () => {
	it("persists namespaced config atomically and migrates legacy data once", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "twig-plugin-v2-"));
		try {
			const appData = path.join(tmp, "data");
			const legacyAnki = path.join(appData, "anki");
			fs.mkdirSync(legacyAnki, { recursive: true });
			fs.writeFileSync(path.join(legacyAnki, "cards.json"), JSON.stringify([{ id: 1 }]));

			const pluginData = path.join(tmp, "plugin-data");
			const cfg = createPluginConfigStore(pluginData);
			assert.deepEqual(cfg.get(), {});
			cfg.set({ enabled: true, deck: "Default" });
			assert.deepEqual(cfg.patch({ deck: "Physics" }), { enabled: true, deck: "Physics" });
			assert.deepEqual(cfg.get(), { enabled: true, deck: "Physics" });

			const first = await migrateLegacyPluginData(appData, pluginData, {
				legacyRelativePath: "anki",
				targetSubdir: "anki",
			});
			assert.equal(first.status, "migrated");
			assert.equal(first.filesCopied, 1);
			assert.ok(fs.existsSync(path.join(pluginData, "anki", "cards.json")));

			const second = await migrateLegacyPluginData(appData, pluginData, {
				legacyRelativePath: "anki",
				targetSubdir: "anki",
			});
			assert.equal(second.status, "already-migrated");
			assert.equal(second.filesCopied, 0);

			await assert.rejects(
				() => migrateLegacyPluginData(appData, pluginData, { legacyRelativePath: "../outside" }),
				/unsafe path segments/i,
			);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("delivers scoped event bus messages and cleans up on unregisterPlugin", () => {
		const bus = createHostEventBus();
		const c1 = new AbortController();
		const received: string[] = [];

		const p1 = bus.scopeForPlugin("p1", c1.signal);
		const p2 = bus.scopeForPlugin("p2", c1.signal);
		p2.subscribe("sync:done", (ev) => { received.push(`${ev.pluginId}:${ev.topic}:${String(ev.data)}`); });
		p1.publish("sync:done", 42);
		assert.deepEqual(received, ["p1:sync:done:42"]);

		bus.unregisterPlugin("p2");
		p1.publish("sync:done", 99);
		assert.deepEqual(received, ["p1:sync:done:42"]);
	});
});

describe("v2 typed RPC validation & SSE streaming transport", () => {
	it("validates RPC input against schema and streams SSE frames via createPluginTransport", async () => {
		const registry = createContributionRegistry();
		const schema = {
			type: "object",
			required: ["query"],
			properties: { query: { type: "string" } },
		} as unknown as import("typebox").TSchema;

		registry.registerStream({
			name: "discuss",
			inputSchema: schema,
			async *stream(input): AsyncIterable<PluginStreamChunk> {
				const { query } = input as { query: string };
				yield { event: "token", data: { text: `Echo: ${query}` } };
				yield { event: "token", data: { text: "!" } };
			},
		});

		assert.throws(() => validateRpcInput("discuss", schema, {}), /missing required field "query"/i);

		const transport = createPluginTransport({
			directory: "/tmp/plugins",
			async getHost() {
				return {
					list: () => [],
					conflicts: () => [],
					refresh: async () => {},
					setEnabled: async () => {},
					call: async () => null,
					convertDocument: async () => ({ name: "a.md", markdown: "", notices: [] }),
					asset: () => ({ bytes: new Uint8Array(), contentType: "text/plain" }),
					async *stream(_id, op, input, signal) {
						const entry = registry.getStream(op);
						assert.ok(entry);
						validateRpcInput(op, entry.inputSchema, input);
						yield* entry.stream(input, { pluginId: "readings", signal: signal ?? new AbortController().signal });
					},
				};
			},
		});

		const req = new Request("http://localhost/api/plugins/readings/stream", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ operation: "discuss", input: { query: "hi" } }),
		});
		const res = await transport.stream("readings", req);
		assert.equal(res.status, 200);
		assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
		const body = await res.text();
		assert.match(body, /event: token\ndata: \{"text":"Echo: hi"\}/);
		assert.match(body, /event: token\ndata: \{"text":"!"\}/);
		assert.match(body, /event: done\ndata: null/);
	});
});

describe("v2 deep recursive RPC schema validation", () => {
	it("validates nested objects, arrays, enums, unions, additionalProperties, and numeric bounds", () => {
		const schema = {
			type: "object",
			required: ["mode", "items", "meta"],
			additionalProperties: false,
			properties: {
				mode: { enum: ["fast", "deep"] },
				items: {
					type: "array",
					minItems: 1,
					items: {
						type: "object",
						required: ["id", "score"],
						properties: {
							id: { type: "string", minLength: 2 },
							score: { type: "integer", minimum: 0, maximum: 100 },
						},
					},
				},
				meta: {
					anyOf: [
						{ type: "null" },
						{ type: "object", required: ["tag"], properties: { tag: { const: "v2" } } },
					],
				},
			},
		} as unknown as import("typebox").TSchema;

		assert.doesNotThrow(() =>
			validateRpcInput("analyze", schema, {
				mode: "deep",
				items: [{ id: "ab", score: 95 }],
				meta: { tag: "v2" },
			}),
		);
		assert.doesNotThrow(() =>
			validateRpcInput("analyze", schema, {
				mode: "fast",
				items: [{ id: "xy", score: 0 }],
				meta: null,
			}),
		);

		assert.throws(
			() => validateRpcInput("analyze", schema, { mode: "slow", items: [{ id: "ab", score: 10 }], meta: null }),
			/at \$\.mode/i,
		);
		assert.throws(
			() => validateRpcInput("analyze", schema, { mode: "fast", items: [{ id: "ab", score: 10.5 }], meta: null }),
			/at \$\.items\[0\]\.score: expected integer/i,
		);
		assert.throws(
			() => validateRpcInput("analyze", schema, { mode: "fast", items: [{ id: "a", score: 10 }], meta: null }),
			/at \$\.items\[0\]\.id: string length/i,
		);
		assert.throws(
			() => validateRpcInput("analyze", schema, { mode: "fast", items: [{ id: "ab", score: 10 }], meta: { tag: "v1" } }),
			/at \$\.meta/i,
		);
		assert.throws(
			() => validateRpcInput("analyze", schema, { mode: "fast", items: [{ id: "ab", score: 10 }], meta: null, extra: 1 }),
			/additional property "extra"/i,
		);
	});
});

describe("v2 host services (network:local, fs:vault, graph:write, warrant:hook, semver)", () => {
	it("compares semver strings accurately", () => {
		assert.equal(compareSemver("1.2.3", "1.2.3"), 0);
		assert.ok(compareSemver("2.0.0", "1.9.9") > 0);
		assert.ok(compareSemver("1.2.0", "1.2.1") < 0);
	});

	it("enforces network:local capability and loopback-only hosts", async () => {
		const denied = createCapabilityEnforcer("p", ["network:local"], new Set());
		const deniedNet = createLocalNetworkService(denied, new AbortController().signal);
		await assert.rejects(() => deniedNet.fetchLocal("http://127.0.0.1:8765"), PluginCapabilityError);

		const granted = createCapabilityEnforcer("p", ["network:local"], new Set<PluginCapability>(["network:local"]));
		const net = createLocalNetworkService(granted, new AbortController().signal);
		await assert.rejects(() => net.fetchLocal("https://example.com/api"), /loopback hosts/i);
		await assert.rejects(() => net.fetchLocal("file:///etc/passwd"), /unsupported protocol/i);
	});

	it("enforces fs:vault capability and prevents path traversal and symlink escapes outside vaultRoot", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "twig-vault-"));
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "twig-outside-"));
		try {
			const secretPath = path.join(outside, "secret.txt");
			fs.writeFileSync(secretPath, "secret");
			fs.symlinkSync(secretPath, path.join(tmp, "link.txt"));
			fs.symlinkSync(outside, path.join(tmp, "dirlink"));

			const enforcer = createCapabilityEnforcer("p", ["fs:vault"], new Set<PluginCapability>(["fs:vault"]));
			const vault = createVaultFsService(enforcer);
			await vault.writeFile(tmp, "notes/intro.md", "# Intro");
			assert.equal(await vault.readFile(tmp, "notes/intro.md"), "# Intro");
			assert.deepEqual(await vault.listDir(tmp, "notes"), ["intro.md"]);
			await assert.rejects(() => vault.readFile(tmp, "../escape.md"), /escapes root/i);
			await assert.rejects(() => vault.readFile(tmp, "link.txt"), /escapes root/i);
			await assert.rejects(() => vault.writeFile(tmp, "dirlink/new.txt", "x"), /escapes root/i);
			await assert.rejects(() => vault.deleteFile(tmp, "link.txt"), /symlink/i);
			await assert.rejects(() => vault.listDir(tmp, "dirlink"), /escapes root/i);
			assert.equal(compareSemver("1.0.0-alpha.1", "1.0.0") < 0, true);
			assert.equal(compareSemver("invalid", "1.0.0") < 0, true);
			assert.throws(() => validateRpcInput("denyAll", false as unknown as import("typebox").TSchema, {}));
			assert.throws(() => validateRpcInput("protoReq", { type: "object", required: ["toString"] } as unknown as import("typebox").TSchema, {}));
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("routes graph:write through onGraphWrite middleware (mutate, skip, graph-changed)", async () => {
		const pipeline = createMiddlewarePipeline();
		const controller = new AbortController();
		const lifecycleOps: string[] = [];
		pipeline.registerLifecycle("observer", "graph-changed", (ev) => {
			if (ev.type === "graph-changed") lifecycleOps.push(ev.operation ?? "none");
		}, controller.signal);

		pipeline.registerGraphWrite("mutator", { id: "tag" }, (ctx) => {
			if (ctx.operation === "appendNode") {
				const node = ctx.payload as { id: string; label?: string };
				if (node.id === "skip-me") return { skip: true };
				return { payload: { ...node, label: "mutated" } };
			}
		}, controller.signal);

		const committed: unknown[] = [];
		const fakeStore = {
			appendNode: (n: unknown) => { committed.push(n); },
			appendChain: () => {},
			appendCheckpoint: () => {},
			appendCoverage: () => {},
			writePositions: () => {},
			deleteSources: () => 0,
		} as unknown as import("../src/core/ports.ts").GraphStore;

		const enforcer = createCapabilityEnforcer("writer", ["graph:write"], new Set<PluginCapability>(["graph:write"]));
		const graphSvc = createGraphWriteService(enforcer, fakeStore, pipeline);

		const ok1 = await graphSvc.appendNode({ id: "n1" } as unknown as import("../src/core/contracts.ts").GraphNode);
		assert.equal(ok1, true);
		assert.deepEqual(committed, [{ id: "n1", label: "mutated" }]);

		const ok2 = await graphSvc.appendNode({ id: "skip-me" } as unknown as import("../src/core/contracts.ts").GraphNode);
		assert.equal(ok2, false);
		assert.equal(committed.length, 1);
		assert.deepEqual(lifecycleOps, ["appendNode"]);

		const direct = await executeGraphWrite(pipeline, "writePositions", { a: { x: 1, y: 2 } }, () => {});
		assert.equal(direct, true);
		assert.deepEqual(lifecycleOps, ["appendNode", "writePositions"]);
	});

	it("runs warrant hooks in priority order and fails open on errors", async () => {
		const pipeline = createMiddlewarePipeline();
		const controller = new AbortController();
		pipeline.registerWarrant("p1", { id: "bad", priority: 1 }, () => { throw new Error("fail"); }, controller.signal);
		pipeline.registerWarrant("p2", { id: "attest", priority: 2 }, (ctx) => ({
			warranted: ctx.toolName === "code_exercise",
			reason: "passed all tests",
		}), controller.signal);

		const res = await pipeline.runWarrantCheck({ chatId: "c1", toolName: "code_exercise", payload: {} });
		assert.equal(res.warranted, true);
		assert.deepEqual(res.reasons, ["passed all tests"]);
		assert.equal(pipeline.warnings().length, 1);
	});
});
