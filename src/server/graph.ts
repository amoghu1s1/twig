import * as fs from "node:fs";
import { LEDGER_FILES, POSITIONS_FILE } from "../../config.ts";
import { storedPropositionNodes, type GraphSnapshot } from "../core/contracts.ts";
import type { GraphCostSummary } from "../core/cost-summary.ts";
import { graphCostSummary } from "../core/cost-summary.ts";
import { graphSnapshot } from "../core/graph.ts";
import { birthSessionPartition } from "../core/session-clusters.ts";
import {
	deleteNodeTraces,
	type NodeDeletionStats,
} from "../core/graph-deletion.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { subscribe } from "../core/events.ts";
import { stores } from "./stores.ts";
import { callCost } from "./pricing.ts";
import { listChatCostInputs } from "../store/chats.ts";

// ─── revision-keyed snapshot cache (performance wave 2, Part 3.1) ────────────
//
// The home view is a pure read of the graph ledgers, but rebuilding it means
// re-reading + re-deriving every node/chain/cluster on each request. The
// revision (max mtime across the graph files, below) is the graph's own
// version counter — so it is also the cache key: as long as it has not moved,
// the derived snapshot cannot have changed and the previous result is served.
//
// Invalidation:
//   - any graph write moves a ledger/positions mtime ⇒ the next revision read
//     observes it and the view cache misses;
//   - deleteGraphNode rewrites ledgers in-process, so it drops both caches
//     immediately (the DELETE response's revision/value must be post-delete);
//   - chat-title and source-display-name reads also feed the snapshot without
//     touching the graph files, so the store's own "chats-changed" /
//     "sources-changed" announcements drop both caches as well.
//
// The cached snapshot is shared, not cloned: callers treat it as READ-ONLY
// (the route only stringifies it; graphView() has no other consumer today).
interface GraphViewCacheEntry {
	revision: number;
	view: GraphSnapshot;
	body: string | null;
	counts: GraphCounts | null;
	countsBody: string | null;
	names: GraphNodeName[] | null;
	namesBody: string | null;
}

let viewCache: GraphViewCacheEntry | null = null;

/** TTL for the revision read cache. The stale window is bounded by this:
 *  a graph write that lands within TTL of an earlier graphRevision() call is
 *  not observed until the window lapses. Consumers poll (activity feed) and
 *  the in-process deletion path invalidates explicitly, so ≤100ms is the
 *  accepted trade for turning 5 statSync calls per read into a memory hit.
 *  A TTL HIT does not refresh the window — the bound is measured from the
 *  last real stat pass, never extended by reads. */
const GRAPH_REVISION_TTL_MS = 100;

interface RevisionCacheEntry {
	revision: number;
	cachedAt: number;
}

let revisionCache: RevisionCacheEntry | null = null;

/** Drop both caches — called by in-process graph writes (deleteGraphNode)
 *  and by the chat/source announcements that feed labels into the snapshot. */
export function invalidateGraphRevisionCache(): void {
	revisionCache = null;
	viewCache = null;
}

// Labels ride store announcements; a rename/organization edit must not leave
// a stale cluster label behind a warm view cache (the graph files themselves
// did not move, so revision alone cannot catch it). Chat deletions also land
// here — that flow rewrites ledgers and returns graphRevision() in the same
// breath, so the revision read must not answer from a pre-deletion TTL hit.
subscribe((event) => {
	if (event.type === "chats-changed" || event.type === "sources-changed") {
		invalidateGraphRevisionCache();
	}
});

function currentGraphView(): GraphViewCacheEntry {
	const revision = graphRevision();
	if (viewCache !== null && viewCache.revision === revision) return viewCache;
	const organization = stores.sourceOrganizationStore.read();
	const names = Object.fromEntries(Object.entries(organization.placements).flatMap(([id, p]) => p.name === undefined ? [] : [[id, p.name]]));
	viewCache = { revision, view: graphSnapshot(stores, names), body: null, counts: null, countsBody: null, names: null, namesBody: null };
	return viewCache;
}

/**
 * Server-side graph entry for the home view (GET /api/graph). A PURE READ:
 * the extraction pipeline (the sole graph writer) is triggered by quiz
 * answers in sessions (turn-service), never from here — the home view
 * reflects whatever the pipeline has merged so far.
 *
 * Memoized by graphRevision (see the cache notes above): the returned object
 * is shared and must not be mutated.
 */
export function graphView(): GraphSnapshot {
	return currentGraphView().view;
}

/** The same snapshot pre-serialized — the route's wire body. Serializing once
 *  per revision keeps the JSON work out of every warm request too. */
export function graphViewBody(): string {
	const cache = currentGraphView();
	return (cache.body ??= JSON.stringify(cache.view));
}

/** The slim count surface (GET /api/graph?fields=counts): the home summary's
 *  numbers without the snapshot. Derivations match MinimalHome's exactly —
 *  propositions are the STORED propositions (not the canvas image with its
 *  derived implication nodes), chains are the stored chains, sessions are
 *  the chats that touched the graph, and importedNotes are the imported
 *  notes files that touched it (`fileSources`, the snapshot field
 *  MinimalHome counts). Computed once per revision from the memoized view
 *  and shared read-only, like the view itself. */
export interface GraphCounts {
	propositions: number;
	chains: number;
	importedNotes: number;
	sessions: number;
}

export function graphCounts(): GraphCounts {
	const cache = currentGraphView();
	return (cache.counts ??= {
		propositions: storedPropositionNodes(cache.view.nodes).length,
		chains: cache.view.chains.length,
		importedNotes: Object.keys(cache.view.fileSources).length,
		sessions: Object.keys(cache.view.sessions).length,
	});
}

/** The counts pre-serialized — the `?fields=counts` wire body. */
export function graphCountsBody(): string {
	const cache = currentGraphView();
	return (cache.countsBody ??= JSON.stringify(graphCounts()));
}

/** One slim name row (GET /api/graph?fields=names). */
export interface GraphNodeName {
	id: string;
	name: string;
}

/** The slim names surface: id+name for STORED propositions only — the same
 *  stored-only semantics the former `propositions` field and the
 *  nodeNameMap/palette consumers always had (derived implication nodes are
 *  canvas geometry, never names a picker shows). Memoized per revision on
 *  the view cache entry and shared read-only. */
export function graphNodeNames(): GraphNodeName[] {
	const cache = currentGraphView();
	return (cache.names ??= storedPropositionNodes(cache.view.nodes).map((node) => ({ id: node.id, name: node.name })));
}

/** The names pre-serialized — the `?fields=names` wire body. */
export function graphNodeNamesBody(): string {
	const cache = currentGraphView();
	return (cache.namesBody ??= JSON.stringify({ nodes: graphNodeNames() }));
}

/** The graph view's cost surface (GET /api/graph/costs — the 2026-09 cost
 *  pill): fold every usage channel into stage totals + recent runs. A pure
 *  read over the chat records (chat-front-door runs), the notes sources
 *  (notes-front-door runs), and the naming ledger (graph-global runs);
 *  dollars are inferred by the pure core fold (core/cost-summary.ts +
 *  prices.ts) — nothing here stores or caches money.
 *
 *  Chat inputs come from the chat summary cache's cost projection
 *  (store/chats.ts listChatCostInputs) instead of a readdir + one full-record
 *  read per chat: the fold needs only {title, extractions}, which the summary
 *  pass already parses. Same inputs, same core fold, same payload. */
export function graphCosts(): GraphCostSummary {
	const chats = listChatCostInputs();
	const sources = stores.graphStore
		.readSources()
		.filter((s) => s.extractions?.length)
		.map((s) => ({ filePath: s.filePath, extractions: s.extractions! }));
	return graphCostSummary({ chats, sources }, callCost);
}

/** The graph's version stamp (session-deletion wave 6): the max mtime
 * across every graph data file — ledgers, positions. Moves on ANY
 * graph write (merge append, settle, or a deletion's atomic rewrite),
 * never moves on reads, and needs no bookkeeping of its own: the fs
 * IS the counter. Consumers poll it (the activity feed
 *  carries it; the DELETE response returns it) to know clusters/layout
 *  must refetch — the "graph changed underneath me" signal.
 *
 *  Cached for GRAPH_REVISION_TTL_MS (see the cache notes at the top): the
 *  five statSync calls collapse to a memory read on warm polls. */
export function graphRevision(): number {
	const now = Date.now();
	if (revisionCache !== null && now - revisionCache.cachedAt < GRAPH_REVISION_TTL_MS) {
		return revisionCache.revision;
	}
	let revision = 0;
	for (const file of [
		LEDGER_FILES.nodes,
		LEDGER_FILES.chains,
		LEDGER_FILES.sessions,
		LEDGER_FILES.coverage,
		POSITIONS_FILE,
	]) {
		try {
			revision = Math.max(revision, fs.statSync(file).mtimeMs);
		} catch {
			/* absent — nothing has ever written it */
		}
	}
	revisionCache = { revision, cachedAt: now };
	return revision;
}

// ─── single-node deletion (node interlude, owner-locked full-death) ──────────

/** What deleteGraphNode did — the route maps it straight to HTTP. */
export type NodeDeleteOutcome =
	| { ok: false; status: 404; code: "not_found"; error: string }
	| { ok: false; status: 409; code: "extraction_running"; error: string }
	| { ok: true; stats: NodeDeletionStats; graphRevision: number };

/**
 * Delete one node by id — FULL DEATH (core/graph-deletion.ts for the
 * ledger semantics). The guard family is deliberately NOT the chat
 * one, and the reasoning is worth writing down:
 *
 *   - No turn/jobs gates. Turns and background jobs never write the
 *     graph ledgers; a turn's follow-up extraction registers as a run,
 *     and every code path here is synchronous — nothing can register
 *     or merge between the gate and the ledger rewrite (the event loop
 *     never yields inside this function).
 *   - THE EXTRACTION GATE — 409 while ANY pipeline run is registered,
 *     anywhere. A mid-flight run holds findings extracted from
 *     transcripts that predate the deletion; its merges could re-add
 *     aliases, provenance, or events to the dying node (the
 *     re-reference risk the dispatch flags). Unlike chat deletion we
 *     do NOT abort the run: it belongs to some session, and killing
 *     that session's spend is outside this deletion's blast radius —
 *     the UI retries once the dock drains. A run that starts AFTER
 *     the deletion is legitimate re-learning: it reads post-deletion
 *     ledgers, mints a fresh node for a re-taught topic, and
 *     mergeFindings ignores linkTo ids that no longer exist (the
 *     existingIds guard) — no dangling edges, no resurrection.
 */
export function deleteGraphNode(nodeId: string): NodeDeleteOutcome {
	if (extractionStatuses().length > 0) {
		return {
			ok: false,
			status: 409,
			code: "extraction_running",
			error: "An extraction is running — try again when it finishes",
		};
	}
	// THE SYNC BLOCK — no awaits below (the doc above): the gate and the
	// rewrite are one atomic stretch of the event loop.
	const stats = deleteNodeTraces(stores.graphStore, nodeId);
	if (stats === null) {
		return { ok: false, status: 404, code: "not_found", error: "No such node" };
	}
	// The rewrite just landed in-process: drop the revision/view caches so the
	// response and the caller's immediate refetch see the post-deletion graph
	// (the TTL cache would otherwise be allowed to answer with the old one).
	invalidateGraphRevisionCache();
	return { ok: true, stats, graphRevision: graphRevision() };
}

