import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it, type TestContext } from "node:test";
import type { ChatSummary, GraphChain, GraphNode, NotesSource } from "../src/core/contracts.ts";
import type { ChatStore, GraphStore } from "../src/core/ports.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-cache-"));
process.env.LH_DATA_DIR = TMP_DATA;

const config = await import("../config.ts");
const { assertGraphFormat, ensureGraphFormat } = await import("../src/store/graph-format.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { getGraph, graphSnapshot, mergeFindings, simplifyChains } = await import("../src/core/graph.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

function clearGraphDir(): void {
	fs.rmSync(config.PATHS.graph, { recursive: true, force: true });
}

function makeNode(id: string, chatId = "c1", statement = `Stmt ${id}`): GraphNode {
	return {
		id,
		name: `Name ${id}`,
		statement,
		aliases: [`alias-${id}`],
		createdAt: "2026-11-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	};
}

function makeChain(id: string, premises: string[], conclusion: string, chatId = "c1", createdAt = "2026-11-01T00:00:00.000Z"): GraphChain {
	return {
		id,
		premises,
		conclusion,
		createdAt,
		provenance: [{ chatId, messageId: "" }],
	};
}

describe("graph-format.ts globalThis stat-validated cache", () => {
	beforeEach(clearGraphDir);

	it("caches format.json reads, updates write-through on ensureGraphFormat, and invalidates on external mutation/unlink", (t: TestContext) => {
		const readSpy = t.mock.method(fs, "readFileSync");

		// Missing sidecar: assertGraphFormat succeeds without reading bytes or creating file.
		assertGraphFormat();
		assert.equal(fs.existsSync(config.GRAPH_FORMAT_FILE), false);
		assert.equal(readSpy.mock.callCount(), 0);

		// ensureGraphFormat writes format.json and warms the cache via write-through.
		ensureGraphFormat();
		assert.equal(fs.existsSync(config.GRAPH_FORMAT_FILE), true);
		assert.equal(readSpy.mock.callCount(), 0);

		// Subsequent calls hit the cache without calling readFileSync.
		assertGraphFormat();
		ensureGraphFormat();
		assert.equal(readSpy.mock.callCount(), 0);

		// External mutation to a newer version invalidates the cache via (mtimeMs, size).
		fs.writeFileSync(config.GRAPH_FORMAT_FILE, JSON.stringify({ version: 99 }), "utf-8");
		assert.throws(() => assertGraphFormat(), /format version 99/);
		assert.equal(readSpy.mock.callCount(), 1);

		// Repeated assertGraphFormat on the same newer file stays cached and still throws without re-reading.
		assert.throws(() => assertGraphFormat(), /format version 99/);
		assert.equal(readSpy.mock.callCount(), 1);

		// External unlink invalidates the cache and returns to lazy-v1 unstamped behavior.
		fs.unlinkSync(config.GRAPH_FORMAT_FILE);
		assertGraphFormat();
		assert.equal(readSpy.mock.callCount(), 1);
		ensureGraphFormat();
		assert.equal(fs.existsSync(config.GRAPH_FORMAT_FILE), true);
	});
});

describe("GraphStore globalThis stat-validated cache", () => {
	beforeEach(clearGraphDir);

	it("supports cache hits, write-through updates, mutation isolation, and external mutation/unlink invalidation", (t: TestContext) => {
		// Seed initial records on disk via store writes.
		const n1 = makeNode("n_1");
		const c1 = makeChain("arg_1", ["n_1"], "n_2");
		const cp1 = { chatId: "c1", foldedAt: "2026-11-01T00:00:00.000Z" };
		const cov1 = { chatId: "c1", fp: "fp1", tokens: 12, foldedAt: "2026-11-01T00:00:00.000Z" };
		const src1: NotesSource = { id: "src_1", filePath: "/vault/a.md", importedAt: "2026-11-01T00:00:00.000Z" };

		graphStore.appendNode(n1);
		graphStore.appendChain(c1);
		graphStore.appendCheckpoint(cp1);
		graphStore.appendCoverage(cov1);
		graphStore.upsertSource(src1);
		graphStore.writePositions({ n_1: { x: 10, y: 20 } });

		// Mutate inputs after writing to verify store cloned them on write-through.
		n1.aliases.push("mutated-input");
		n1.provenance[0]!.chatId = "mutated";
		c1.premises.push("n_mutated");

		const readSpy = t.mock.method(fs, "readFileSync");

		// All six reads should hit the write-through cache (0 readFileSync calls).
		const nodesA = graphStore.readNodes();
		const chainsA = graphStore.readChains();
		const checkpointsA = graphStore.readCheckpoints();
		const coverageA = graphStore.readCoverage();
		const sourcesA = graphStore.readSources();
		const positionsA = graphStore.readPositions();
		assert.equal(readSpy.mock.callCount(), 0);

		assert.deepEqual(nodesA, [makeNode("n_1")]);
		assert.deepEqual(chainsA, [makeChain("arg_1", ["n_1"], "n_2")]);
		assert.deepEqual(checkpointsA, [cp1]);
		assert.deepEqual(coverageA, [cov1]);
		assert.deepEqual(sourcesA, [src1]);
		assert.deepEqual(positionsA, { n_1: { x: 10, y: 20 } });

		// Mutate returned copies to verify mutation isolation.
		nodesA[0]!.aliases.push("mutated-output");
		nodesA[0]!.provenance[0]!.chatId = "mutated-output";
		chainsA[0]!.premises.push("n_bad");
		checkpointsA[0]!.chatId = "mutated";
		coverageA[0]!.fp = "mutated";
		sourcesA[0]!.filePath = "/mutated";
		positionsA.n_1!.x = 9999;

		assert.deepEqual(graphStore.readNodes(), [makeNode("n_1")]);
		assert.deepEqual(graphStore.readChains(), [makeChain("arg_1", ["n_1"], "n_2")]);
		assert.deepEqual(graphStore.readCheckpoints(), [cp1]);
		assert.deepEqual(graphStore.readCoverage(), [cov1]);
		assert.deepEqual(graphStore.readSources(), [src1]);
		assert.deepEqual(graphStore.readPositions(), { n_1: { x: 10, y: 20 } });
		assert.equal(readSpy.mock.callCount(), 0);

		// External append/write invalidates each cache entry via (mtimeMs, size).
		const nExt = makeNode("n_ext", "c2");
		fs.appendFileSync(config.LEDGER_FILES.nodes, `${JSON.stringify(nExt)}\n`, "utf-8");
		assert.equal(graphStore.readNodes().length, 2);
		assert.equal(readSpy.mock.callCount(), 1);
		// Second read hits cache again.
		assert.equal(graphStore.readNodes().length, 2);
		assert.equal(readSpy.mock.callCount(), 1);

		const cExt = makeChain("arg_ext", ["n_ext"], "n_1", "c2");
		fs.appendFileSync(config.LEDGER_FILES.chains, `${JSON.stringify(cExt)}\n`, "utf-8");
		assert.equal(graphStore.readChains().length, 2);
		assert.equal(readSpy.mock.callCount(), 2);

		fs.writeFileSync(
			config.POSITIONS_FILE,
			JSON.stringify({ positions: { n_ext: { x: 5, y: 6 } }, updatedAt: "2026-11-01T00:01:00.000Z" }),
			"utf-8",
		);
		assert.deepEqual(graphStore.readPositions(), { n_ext: { x: 5, y: 6 } });
		assert.equal(readSpy.mock.callCount(), 3);

		const cpExt = { chatId: "c2", foldedAt: "2026-11-01T00:02:00.000Z" };
		fs.appendFileSync(config.LEDGER_FILES.sessions, `${JSON.stringify(cpExt)}\n`, "utf-8");
		assert.equal(graphStore.readCheckpoints().length, 2);
		assert.equal(readSpy.mock.callCount(), 4);

		const covExt = { chatId: "c2", fp: "fp2", tokens: 5, foldedAt: "2026-11-01T00:02:00.000Z" };
		fs.appendFileSync(config.LEDGER_FILES.coverage, `${JSON.stringify(covExt)}\n`, "utf-8");
		assert.equal(graphStore.readCoverage().length, 2);
		assert.equal(readSpy.mock.callCount(), 5);

		// appendSourceUsage + external sources.json mutation/unlink
		const runUsage = {
			startedAt: "2026-11-01T00:02:00.000Z",
			finishedAt: "2026-11-01T00:02:01.000Z",
			status: "done",
			calls: [],
			stats: { nodes: 1, chains: 0 },
		} as never;
		graphStore.appendSourceUsage("src_1", runUsage);
		const afterUsage = graphStore.readSources();
		assert.equal(afterUsage[0]!.extractions?.length, 1);
		assert.equal(readSpy.mock.callCount(), 5);
		afterUsage[0]!.extractions!.push(runUsage);
		assert.equal(graphStore.readSources()[0]!.extractions?.length, 1, "mutation isolation on extractions");

		fs.writeFileSync(
			config.SOURCES_FILE,
			JSON.stringify({ src_ext: { id: "src_ext", filePath: "/vault/ext.md", importedAt: "2026-11-01T00:03:00.000Z" } }),
			"utf-8",
		);
		assert.deepEqual(graphStore.readSources().map((s) => s.id), ["src_ext"]);
		assert.equal(readSpy.mock.callCount(), 6);

		// deleteSources + rewriteLedgers write-through.
		assert.equal(graphStore.deleteSources(new Set(["src_ext"])), 1);
		assert.deepEqual(graphStore.readSources(), []);
		assert.equal(readSpy.mock.callCount(), 6);

		graphStore.rewriteLedgers({ nodes: [makeNode("n_rewritten")] });
		assert.deepEqual(graphStore.readNodes().map((n) => n.id), ["n_rewritten"]);
		assert.equal(graphStore.readChains().length, 2, "unmentioned ledgers stay untouched");
		assert.equal(readSpy.mock.callCount(), 6);

		// External unlink invalidates cache cleanly.
		fs.unlinkSync(config.LEDGER_FILES.nodes);
		fs.unlinkSync(config.LEDGER_FILES.chains);
		fs.unlinkSync(config.LEDGER_FILES.sessions);
		fs.unlinkSync(config.LEDGER_FILES.coverage);
		fs.unlinkSync(config.SOURCES_FILE);
		fs.unlinkSync(config.POSITIONS_FILE);
		assert.deepEqual(graphStore.readNodes(), []);
		assert.deepEqual(graphStore.readChains(), []);
		assert.deepEqual(graphStore.readCheckpoints(), []);
		assert.deepEqual(graphStore.readCoverage(), []);
		assert.deepEqual(graphStore.readSources(), []);
		assert.deepEqual(graphStore.readPositions(), {});
	});
});

describe("core/graph.ts merge, simplifyChains, and graphSnapshot optimizations", () => {
	it("getGraph merges repeated node and chain lines with Set deduplication", () => {
		const nodes: GraphNode[] = [
			{
				id: "n_1",
				name: "Alpha",
				statement: "Alpha statement",
				aliases: ["alpha-a"],
				createdAt: "2026-11-01T00:00:00.000Z",
				provenance: [{ chatId: "c1", messageId: "m1" }],
			},
			{
				id: "n_1",
				name: "Alpha renamed",
				statement: "Alpha rephrased",
				aliases: ["alpha-a", "alpha-b", ""],
				createdAt: "2026-11-01T01:00:00.000Z",
				provenance: [
					{ chatId: "c1", messageId: "m1" },
					{ chatId: "c2", messageId: "m2" },
				],
			},
		];
		const chains: GraphChain[] = [
			makeChain("arg_1", ["n_1"], "n_2", "c1"),
			makeChain("arg_2", ["n_1"], "n_2", "c1"),
			makeChain("arg_3", ["n_1"], "n_2", "c2"),
		];
		const mockStore = {
			readNodes: () => nodes,
			readChains: () => chains,
		};
		const derived = getGraph(mockStore);
		assert.equal(derived.nodes.length, 1);
		assert.equal(derived.nodes[0]!.name, "Alpha");
		assert.deepEqual(derived.nodes[0]!.aliases, ["alpha-a", "Alpha rephrased", "alpha-b"]);
		assert.deepEqual(derived.nodes[0]!.provenance, [
			{ chatId: "c1", messageId: "m1" },
			{ chatId: "c2", messageId: "m2" },
		]);
		assert.equal(derived.chains.length, 1);
		assert.equal(derived.chains[0]!.id, "arg_1");
		assert.deepEqual(derived.chains[0]!.provenance, [
			{ chatId: "c1", messageId: "" },
			{ chatId: "c2", messageId: "" },
		]);
	});

	it("simplifyChains precomputes covered sets without leaking between kept chains", () => {
		const kept1 = makeChain("arg_1", ["A", "B"], "X", "c1", "2026-11-01T00:00:00.000Z");
		const kept2 = makeChain("arg_2", ["X", "C"], "Y", "c1", "2026-11-01T00:01:00.000Z");
		const keptIndependent = makeChain("arg_3", ["D"], "Y", "c1", "2026-11-01T00:02:00.000Z");
		const redundantSuperset = makeChain("arg_4", ["D", "E"], "Y", "c1", "2026-11-01T00:03:00.000Z");
		const redundantAncestry = makeChain("arg_5", ["A", "B", "C"], "Y", "c1", "2026-11-01T00:04:00.000Z");
		const keptOther = makeChain("arg_6", ["A", "F"], "Y", "c1", "2026-11-01T00:05:00.000Z");

		const out = simplifyChains([
			kept1,
			kept2,
			keptIndependent,
			redundantSuperset,
			redundantAncestry,
			keptOther,
		]);
		assert.deepEqual(
			out.map((c) => c.id),
			["arg_1", "arg_2", "arg_3", "arg_6"],
		);
	});

	it("mergeFindings reads chains once and batches chain simplification rewrite without redundant appends", () => {
		let readChainsCalls = 0;
		let appendChainCalls = 0;
		let rewriteCalls = 0;
		const nodes: GraphNode[] = [
			makeNode("n_a"),
			makeNode("n_b"),
			makeNode("n_c"),
			makeNode("n_x"),
			makeNode("n_y"),
		];
		let chains: GraphChain[] = [
			makeChain("arg_1", ["n_a", "n_b"], "n_x", "c0", "2026-11-01T00:00:00.000Z"),
			makeChain("arg_2", ["n_x", "n_c"], "n_y", "c0", "2026-11-01T00:01:00.000Z"),
		];
		const mockGraphStore: GraphStore = {
			appendNode: (n) => void nodes.push(n),
			readNodes: () => nodes,
			appendChain: (c) => {
				appendChainCalls++;
				chains.push(c);
			},
			readChains: () => {
				readChainsCalls++;
				return [...chains];
			},
			appendCheckpoint: () => {},
			readCheckpoints: () => [],
			appendCoverage: () => {},
			readCoverage: () => [],
			upsertSource: () => {},
			readSources: () => [],
			deleteSources: () => 0,
			appendSourceUsage: () => {},
			readPositions: () => ({}),
			writePositions: () => {},
			rewriteLedgers: (next) => {
				rewriteCalls++;
				if (next.chains) chains = next.chains;
			},
		};
		const mockChatStore = { listChats: () => [], getChat: () => null } as unknown as ChatStore;

		// Case 1: redundant chain is dropped -> single rewriteLedgers call, 0 appendChain calls, 1 readChains call.
		const stats1 = mergeFindings(
			"c1",
			{ propositions: [], chains: [{ premises: ["n_a", "n_b", "n_c"], conclusion: "n_y" }] },
			{ links: [] },
			{ chatStore: mockChatStore, graphStore: mockGraphStore },
			{ foldedAt: "2026-11-01T00:02:00.000Z" },
		);
		assert.equal(readChainsCalls, 1);
		assert.equal(appendChainCalls, 0);
		assert.equal(rewriteCalls, 1);
		assert.deepEqual(stats1, { nodes: 0, chains: 1, droppedChains: 1 });

		// Case 2: non-redundant chain -> appendChain called once, rewriteLedgers NOT called, 1 readChains call.
		const stats2 = mergeFindings(
			"c1",
			{ propositions: [], chains: [{ premises: ["n_a"], conclusion: "n_y" }] },
			{ links: [] },
			{ chatStore: mockChatStore, graphStore: mockGraphStore },
			{ foldedAt: "2026-11-01T00:03:00.000Z" },
		);
		assert.equal(readChainsCalls, 2);
		assert.equal(appendChainCalls, 1);
		assert.equal(rewriteCalls, 1);
		assert.deepEqual(stats2, { nodes: 0, chains: 1 });
	});

	it("graphSnapshot uses listChats for titles and falls back to getChat only for missing IDs", () => {
		let listChatsCalls = 0;
		const getChatCalls: string[] = [];
		let readSourcesCalls = 0;

		const nodes: GraphNode[] = [
			makeNode("n_listed", "chat_listed"),
			makeNode("n_fallback", "chat_fallback"),
			makeNode("n_file", "src_notes"),
			makeNode("n_deleted", "chat_deleted"),
		];
		const mockGraphStore: GraphStore = {
			readNodes: () => nodes,
			readChains: () => [],
			readSources: () => {
				readSourcesCalls++;
				return [{ id: "src_notes", filePath: "/vault/notes.md", importedAt: "2026-11-01T00:00:00.000Z" }];
			},
			readPositions: () => ({}),
		} as unknown as GraphStore;
		const mockChatStore: ChatStore = {
			listChats: () => {
				listChatsCalls++;
				return [{ id: "chat_listed", title: "Listed Title" } as ChatSummary];
			},
			getChat: (id: string) => {
				getChatCalls.push(id);
				if (id === "chat_fallback") return { id, title: "Fallback Title" } as never;
				return null;
			},
		} as unknown as ChatStore;

		const snap = graphSnapshot({ chatStore: mockChatStore, graphStore: mockGraphStore });
		assert.equal(listChatsCalls, 1);
		assert.equal(readSourcesCalls, 1);
		assert.deepEqual(getChatCalls.sort(), ["chat_deleted", "chat_fallback"]);
		assert.deepEqual(snap.sessions, {
			chat_listed: "Listed Title",
			chat_fallback: "Fallback Title",
		});
		assert.deepEqual(snap.fileSources, {
			src_notes: "/vault/notes.md",
		});
	});
});
