import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-route-fields-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { GET } = await import("../app/api/graph/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { graphCounts, graphNodeNames, invalidateGraphRevisionCache } = await import("../src/server/graph.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

function node(id: string, name: string, chatId: string): GraphNode {
	return {
		id,
		name,
		statement: `Statement ${id}`,
		aliases: [],
		createdAt: "2026-11-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	};
}

describe("GET /api/graph slim fields (Part 5.2)", () => {
	let chatId: string;

	before(() => {
		const chat = stores.chatStore.createChat("Counts Session");
		chatId = chat.id;
		stores.graphStore.upsertSource({ id: "src_a", filePath: "notes/a.md", importedAt: "2026-11-01T00:00:00.000Z" });
		stores.graphStore.upsertSource({ id: "src_b", filePath: "notes/b.md", importedAt: "2026-11-01T00:00:00.000Z" });
		stores.graphStore.appendNode(node("n_alpha", "Alpha", chatId));
		stores.graphStore.appendNode(node("n_beta", "Beta", chatId));
		stores.graphStore.appendNode(node("n_note_a", "Note A", "src_a"));
		stores.graphStore.appendNode(node("n_note_b", "Note B", "src_b"));
		const chain: GraphChain = {
			id: "arg_multi",
			premises: ["n_alpha", "n_beta"],
			conclusion: "n_note_a",
			createdAt: "2026-11-01T00:00:00.000Z",
			provenance: [{ chatId, messageId: "" }],
		};
		stores.graphStore.appendChain(chain);
		invalidateGraphRevisionCache();
	});

	it("?fields=counts returns the MinimalHome derivations from the cached view", async () => {
		const res = await GET(new Request("http://localhost/api/graph?fields=counts"));
		assert.equal(res.status, 200);
		assert.match(res.headers.get("etag") ?? "", /:counts"$/);
		// propositions: 4 stored nodes (the derived arg_multi implication
		// node in the canvas image does not count); chains: the one stored
		// chain; importedNotes: fileSources keys (src_a, src_b — the files
		// that touched the graph); sessions: the one chat that touched it.
		assert.deepEqual(await res.json(), { propositions: 4, chains: 1, importedNotes: 2, sessions: 1 });
		assert.deepEqual(graphCounts(), { propositions: 4, chains: 1, importedNotes: 2, sessions: 1 });
	});

	it("?fields=names returns stored propositions only, as id+name rows", async () => {
		const res = await GET(new Request("http://localhost/api/graph?fields=names"));
		assert.equal(res.status, 200);
		assert.match(res.headers.get("etag") ?? "", /:names"$/);
		const body = await res.json() as { nodes: Array<{ id: string; name: string }> };
		assert.deepEqual([...body.nodes].sort((a, b) => a.id.localeCompare(b.id)), [
			{ id: "n_alpha", name: "Alpha" },
			{ id: "n_beta", name: "Beta" },
			{ id: "n_note_a", name: "Note A" },
			{ id: "n_note_b", name: "Note B" },
		]);
		assert.equal(body.nodes.some((n) => n.id === "arg_multi"), false, "derived implication nodes are not names");
		assert.deepEqual([...graphNodeNames()].sort((a, b) => a.id.localeCompare(b.id)), [...body.nodes].sort((a, b) => a.id.localeCompare(b.id)));
	});

	it("each variant revalidates with its own ETag (304), and tags do not cross-match", async () => {
		for (const url of ["http://localhost/api/graph?fields=counts", "http://localhost/api/graph?fields=names", "http://localhost/api/graph"]) {
			const first = await GET(new Request(url));
			assert.equal(first.status, 200, url);
			const etag = first.headers.get("etag");
			assert.ok(etag, url);
			const second = await GET(new Request(url, { headers: { "if-none-match": etag } }));
			assert.equal(second.status, 304, url);
			assert.equal(await second.text(), "");
		}
		const countsEtag = (await GET(new Request("http://localhost/api/graph?fields=counts"))).headers.get("etag");
		const cross = await GET(new Request("http://localhost/api/graph?fields=names", { headers: { "if-none-match": countsEtag ?? "" } }));
		assert.equal(cross.status, 200, "the counts tag must not 304 the names representation");
	});

	it("unknown fields values fall through to the full snapshot and its plain ETag", async () => {
		const res = await GET(new Request("http://localhost/api/graph?fields=bogus"));
		assert.equal(res.status, 200);
		const etag = res.headers.get("etag") ?? "";
		assert.equal(etag.includes(":"), false, "full-view ETag carries no variant suffix");
		const body = await res.json() as Record<string, unknown>;
		for (const key of ["nodes", "chains", "sessions", "fileSources"]) assert.ok(key in body, key);
		// The full canvas image does carry the derived implication node —
		// the thing the slim stored-only surfaces exclude.
		assert.equal((body.nodes as Array<{ id: string }>).some((n) => n.id === "arg_multi"), true);
	});
});
