/**
 * GraphStore — the fs JSONL adapter: the append-only ledgers at
 * config.LEDGER_FILES (contracts.ts "v1 emission").
 *   nodes.jsonl     GraphNode        — one line per node write: the FIRST
 *                                      line for an id defines it; a later
 *                                      line with a REPEATED id is a
 *                                      link-append (session phrasings join
 *                                      aliases, provenance unions); reads
 *                                      merge by id (core/graph.ts getGraph)
 *   chains.jsonl    GraphChain       — one line per chain ASSERTION (a second
 *                                      session asserting the same
 *                                      (premises, conclusion) appends
 *                                      another line; readers merge)
 *   sessions.jsonl  SessionCheckpoint— emission checkpoints (foldedAt)
 *   coverage.jsonl  CoverageEntry    — per-message extraction coverage
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): there is NO edges ledger — the edge
 * view (implication nodes + untyped arrows) is derived in core/graph.ts on
 * every read and never persisted. A stale edges.jsonl left by a pre-chains
 * build is deleted once, here, at adapter load (same doctrine as the
 * events-ledger purge below).
 *
 * Plus config.SOURCES_FILE (sources.json): the imported-notes bookkeeping
 * (NOT a ledger) — one JSON map, src-id → NotesSource, read-modify-write
 * like a chat file. The format-agnostic front door (2026-09-13).
 *
 * Implements core/ports.ts GraphStore. data/graph/* is exclusively this
 * adapter's. Reads are strict against the contracts.ts shapes (the 2026-09-02
 * graph redesign): corrupt lines are skipped, never guessed at — the ledgers
 * are the source of truth and everything else is derived (core/graph.ts,
 * which takes this port as a parameter). Same idioms as src/store/chats.ts:
 * sync fs, no framework.
 */

import fs from "node:fs";
import * as path from "node:path";
import { LEDGER_FILES, POSITIONS_FILE, SOURCES_FILE } from "../../config.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type {
	GraphChain,
	GraphNode,
	ExtractionRunUsage,
	NotesSource,
	Position,
	ProvenancePoint,
	CoverageEntry,
	SessionCheckpoint,
} from "../core/contracts.ts";
import type { GraphStore } from "../core/ports.ts";

// ─── globalThis stat-validated cache ─────────────────────────────────────────

const GRAPH_STORE_CACHE_KEY = "__lhGraphStoreCache";

interface GraphCacheEntry<T> {
	mtimeMs: number;
	size: number;
	value: T;
}

function getGraphStoreCache(): Map<string, GraphCacheEntry<unknown>> {
	const g = globalThis as typeof globalThis & { [GRAPH_STORE_CACHE_KEY]?: Map<string, GraphCacheEntry<unknown>> };
	return (g[GRAPH_STORE_CACHE_KEY] ??= new Map());
}

function safeStat(file: string): fs.Stats | null {
	try {
		return fs.statSync(file);
	} catch {
		return null;
	}
}

const cloneNode = (n: GraphNode): GraphNode => ({
	...n,
	aliases: [...n.aliases],
	provenance: n.provenance.map((p) => ({ ...p })),
});

const cloneChain = (c: GraphChain): GraphChain => ({
	...c,
	premises: [...c.premises],
	provenance: c.provenance.map((p) => ({ ...p })),
});

const cloneCheckpoint = (c: SessionCheckpoint): SessionCheckpoint => ({ ...c });

const cloneCoverage = (c: CoverageEntry): CoverageEntry => ({ ...c });

const cloneSource = (s: NotesSource): NotesSource => ({
	...s,
	...(s.extractions !== undefined ? { extractions: structuredClone(s.extractions) } : {}),
});

function cloneSourceMap(map: Record<string, NotesSource>): Record<string, NotesSource> {
	const out: Record<string, NotesSource> = {};
	for (const [id, value] of Object.entries(map)) out[id] = cloneSource(value);
	return out;
}

function clonePositions(map: Record<string, Position>): Record<string, Position> {
	const out: Record<string, Position> = {};
	for (const [id, value] of Object.entries(map)) out[id] = { x: value.x, y: value.y };
	return out;
}

function sanitizePositions(raw: Record<string, unknown>): Record<string, Position> {
	const out: Record<string, Position> = {};
	for (const [id, value] of Object.entries(raw)) {
		if (isPosition(value)) out[id] = { x: value.x, y: value.y };
	}
	return out;
}

function writeThroughCache<T>(file: string, buildValue: () => T): void {
	const cache = getGraphStoreCache();
	const stat = safeStat(file);
	if (stat) cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value: buildValue() });
	else cache.delete(file);
}

function readCachedJson<T>(file: string, parse: (parsed: unknown) => T, clone: (v: T) => T, empty: () => T): T {
	purgeLegacyLedgersOnce();
	const cache = getGraphStoreCache();
	const stat = safeStat(file);
	if (!stat) {
		cache.delete(file);
		return empty();
	}
	const cached = cache.get(file) as GraphCacheEntry<T> | undefined;
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		return clone(cached.value);
	}
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		cache.delete(file);
		return empty();
	}
	let value: T;
	try {
		value = parse(JSON.parse(raw));
	} catch {
		value = empty();
	}
	cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value });
	return clone(value);
}

// ─── JSONL primitives ────────────────────────────────────────────────────────

function appendLine<T>(file: string, record: T, clone: (v: T) => T): void {
	purgeLegacyLedgersOnce();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	const cache = getGraphStoreCache();
	const preStat = safeStat(file);
	const cached = cache.get(file) as GraphCacheEntry<T[]> | undefined;
	const canWriteThrough =
		!preStat || (cached !== undefined && cached.mtimeMs === preStat.mtimeMs && cached.size === preStat.size);
	fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
	const postStat = safeStat(file);
	if (!postStat) {
		cache.delete(file);
		return;
	}
	if (canWriteThrough) {
		if (cached && preStat) {
			cached.value.push(clone(record));
			cached.mtimeMs = postStat.mtimeMs;
			cached.size = postStat.size;
		} else {
			cache.set(file, { mtimeMs: postStat.mtimeMs, size: postStat.size, value: [clone(record)] });
		}
	} else {
		cache.delete(file);
	}
}

function readRawLines(file: string): unknown[] | null {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return null; // no ledger yet — nothing has ever been emitted
	}
	const out: unknown[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			out.push(JSON.parse(trimmed));
		} catch {
			// Corrupt line: skip rather than fail the whole read — a torn
			// append must never take the home graph down with it.
		}
	}
	return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

/** Strict shape guards — anything not matching a W4 ledger shape is skipped. */
function readValid<T>(file: string, isValid: (v: unknown) => v is T, clone: (v: T) => T): T[] {
	purgeLegacyLedgersOnce();
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	const cache = getGraphStoreCache();
	const stat = safeStat(file);
	if (!stat) {
		cache.delete(file);
		return [];
	}
	const cached = cache.get(file) as GraphCacheEntry<T[]> | undefined;
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		return cached.value.map(clone);
	}
	const rawLines = readRawLines(file);
	if (!rawLines) {
		cache.delete(file);
		return [];
	}
	const parsed = rawLines.filter(isValid);
	cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed });
	return parsed.map(clone);
}

/** Provenance points are (chatId, messageId) pairs — message-granular. */
const isProvenancePoint = (v: unknown): v is ProvenancePoint =>
	isRecord(v) && isString(v.chatId) && isString(v.messageId);


const isGraphNode = (v: unknown): v is GraphNode =>
	isRecord(v) &&
	isString(v.id) &&
	isString(v.name) &&
	isString(v.statement) &&
	Array.isArray(v.aliases) &&
	v.aliases.every(isString) &&
	isString(v.createdAt) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint);

/** A chain line: premises ≥ 1 (a chain IS an argument — bare propositions
 *  ride the node ledger alone), every member a string, conclusion a string.
 *  Endpoint EXISTENCE is the derivation's concern (it drops dangling
 *  chains); the store only shapes. */
const isGraphChain = (v: unknown): v is GraphChain =>
	isRecord(v) &&
	isString(v.id) &&
	Array.isArray(v.premises) &&
	v.premises.length > 0 &&
	v.premises.every(isString) &&
	isString(v.conclusion) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint) &&
	isString(v.createdAt);

const isCheckpoint = (v: unknown): v is SessionCheckpoint =>
	isRecord(v) && isString(v.chatId) && isString(v.foldedAt);

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isRecord(v) && isString(v.chatId) && isString(v.fp) && typeof v.tokens === "number" && isString(v.foldedAt);

// ─── the port implementation ────────────────────────────────────────────────

export const graphStore: GraphStore = {
	appendNode(node: GraphNode): void {
		appendLine(LEDGER_FILES.nodes, node, cloneNode);
	},
	/** Raw node lines in append order. A node id may appear on more than
	 *  one line (a later session's LINK-append: phrasings + provenance); the
	 *  derivation (core/graph.ts getGraph) merges lines by id. */
	readNodes(): GraphNode[] {
		return readValid(LEDGER_FILES.nodes, isGraphNode, cloneNode);
	},

	/** Append one chain ASSERTION; readers merge lines by (premises,
	 *  conclusion). */
	appendChain(assertion: GraphChain): void {
		appendLine(LEDGER_FILES.chains, assertion, cloneChain);
	},
	readChains(): GraphChain[] {
		return readValid(LEDGER_FILES.chains, isGraphChain, cloneChain);
	},

	appendCheckpoint(checkpoint: SessionCheckpoint): void {
		appendLine(LEDGER_FILES.sessions, checkpoint, cloneCheckpoint);
	},
	readCheckpoints(): SessionCheckpoint[] {
		return readValid(LEDGER_FILES.sessions, isCheckpoint, cloneCheckpoint);
	},

	appendCoverage(entry: CoverageEntry): void {
		appendLine(LEDGER_FILES.coverage, entry, cloneCoverage);
	},
	readCoverage(): CoverageEntry[] {
		return readValid(LEDGER_FILES.coverage, isCoverageEntry, cloneCoverage);
	},

	// ── imported-notes bookkeeping (config.SOURCES_FILE — a JSON map) ──

	/** Upsert: keeps the existing record's usage log when re-importing. */
	upsertSource(source: NotesSource): void {
		const all = readSourceMap();
		const prev = all[source.id];
		all[source.id] = prev ? { ...source, extractions: prev.extractions } : source;
		writeSourceMap(all);
	},
	readSources(): NotesSource[] {
		return Object.values(readSourceMap());
	},
	deleteSources(ids: ReadonlySet<string>): number {
		if (ids.size === 0) return 0;
		const all = readSourceMap();
		let removed = 0;
		for (const id of ids) if (Object.hasOwn(all, id)) { delete all[id]; removed++; }
		if (removed === 0) return 0;
		writeFileAtomicSync(SOURCES_FILE, JSON.stringify(all, null, "\t"));
		removeLeftoverTemps(SOURCES_FILE); // crash leftovers would still hold the deleted sources
		writeThroughCache(SOURCES_FILE, () => cloneSourceMap(all));
		return removed;
	},
	/** Idempotent per startedAt — same discipline as chats.appendExtractionUsage. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
		const all = readSourceMap();
		const source = all[id];
		if (!source) return; // no such source — nothing to bill against
		source.extractions = source.extractions?.some((r) => r.startedAt === entry.startedAt)
			? source.extractions
			: [...(source.extractions ?? []), entry];
		writeSourceMap(all);
	},

	// ── the layout ledger (config.POSITIONS_FILE — a JSON map) ──
	readPositions(): Record<string, Position> {
		return readPositionMap();
	},
	writePositions(positions: Record<string, Position>): void {
		writePositionMap(positions);
	},

	/** THE DESTRUCTIVE SEAM (wave 6 session deletion): atomic full-content
	 *  replacement per provided ledger (atomic-write.ts: crashes mid-write
	 *  leave the original ledger and orphan .tmp-* files, never torn
	 *  ledger). Empty arrays write an empty file — a purged ledger reads
	 *  as "nothing yet", same as never-emitted. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void {
		purgeLegacyLedgersOnce();
		const files = {
			nodes: LEDGER_FILES.nodes,
			chains: LEDGER_FILES.chains,
			coverage: LEDGER_FILES.coverage,
			checkpoints: LEDGER_FILES.sessions,
		} as const;
		const cloners = {
			nodes: cloneNode,
			chains: cloneChain,
			coverage: cloneCoverage,
			checkpoints: cloneCheckpoint,
		} as const;
		for (const [key, records] of Object.entries(next) as [keyof typeof files, unknown[] | undefined][]) {
			if (!records) continue;
			const file = files[key];
			fs.mkdirSync(path.dirname(file), { recursive: true });
			// JSONL: one record per line, trailing newline — the reader
			// must see exactly what appendLine would have written.
			const body = records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
			writeFileAtomicSync(file, body);
			removeLeftoverTemps(file); // crash leftovers would still hold the purged records
			const clone = cloners[key] as (v: unknown) => unknown;
			writeThroughCache(file, () => records.map(clone));
		}
	},
};

/** positions.json — { positions, updatedAt }. Read-modify-write, NOT
 *  append-only: the settle is a full-graph computation, so it replaces the
 *  whole map. The updatedAt stamp exists for future live-physics conflict
 *  handling (a browser commit must be able to detect "the graph changed
 *  underneath me"); reads just return the map. */
function readPositionMap(): Record<string, Position> {
	return readCachedJson(
		POSITIONS_FILE,
		(parsed) => (isRecord(parsed) && isRecord(parsed.positions) ? sanitizePositions(parsed.positions) : {}),
		clonePositions,
		() => ({}),
	);
}

function writePositionMap(positions: Record<string, Position>): void {
	purgeLegacyLedgersOnce();
	fs.mkdirSync(path.dirname(POSITIONS_FILE), { recursive: true });
	writeFileAtomicSync(POSITIONS_FILE, JSON.stringify({ positions, updatedAt: new Date().toISOString() }, null, "\t"));
	writeThroughCache(POSITIONS_FILE, () => sanitizePositions(positions));
}

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

/** sources.json — { id: NotesSource }. Read-modify-write, NOT append-only:
 *  the usage log lives inside the record (like a chat's JSON file). */
function readSourceMap(): Record<string, NotesSource> {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	return readCachedJson(
		SOURCES_FILE,
		(parsed) => {
			const out: Record<string, NotesSource> = {};
			if (isRecord(parsed)) {
				for (const [id, value] of Object.entries(parsed)) {
					if (isNotesSource(value)) out[id] = value;
				}
			}
			return out;
		},
		cloneSourceMap,
		() => ({}),
	);
}

function writeSourceMap(map: Record<string, NotesSource>): void {
	purgeLegacyLedgersOnce();
	fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	writeFileAtomicSync(SOURCES_FILE, JSON.stringify(map, null, "\t"), { allowInPlaceFallback: true });
	writeThroughCache(SOURCES_FILE, () => cloneSourceMap(map));
}

// ─── one-way purges: dead ledgers are exactly the confusion the cleanup
// removes (owner doctrine — nothing reads them, nothing writes them, a stale
// file lying around is a lie). Runs ONCE, lazily on the first store
// operation (performance wave 2): module load must not stat/existsSync — a
// route that merely imports this store should pay no boot I/O.
let legacyLedgersPurged = false;

function purgeLegacyLedgersOnce(): void {
	if (legacyLedgersPurged) return;
	legacyLedgersPurged = true;
	const graphDir = path.dirname(LEDGER_FILES.nodes);
	for (const legacy of ["edges.jsonl", "events.jsonl"]) {
		// Runtime user records are not assets for instrumentation's build trace.
		const file = path.join(/* turbopackIgnore: true */ graphDir, legacy);
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ file)) {
				fs.rmSync(file);
				console.info(`[graph-store] purged legacy ledger: ${file}`);
			}
		} catch (err) {
			console.warn(`[graph-store] could not purge legacy ledger ${file}:`, err);
		}
	}
}

const isNotesSource = (v: unknown): v is NotesSource =>
	isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);
