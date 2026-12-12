/**
 * ReadingStore — the fs JSON adapter: one file per reading in
 * data/readings/ (docs/readings.md). Implements core/ports.ts ReadingStore.
 * Idioms (the job store's): sync fs, id-guarded filenames, tab-indented
 * JSON, notify-after-write on the events channel. Read-modify-write
 * sections contain no awaits, so they are atomic within the event loop.
 *
 * Schema stamp (the chat store's discipline): every write stamps the
 * current version; a record stamped NEWER than this build is refused on
 * read and never rewritten.
 *
 * Crash safety (#403): writes go through the shared atomic-write helper —
 * the same temp-beside-target discipline every record store uses.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ReadingStore } from "../core/ports.ts";
import { CURRENT_READING_VERSION, type ReadingRecord } from "../core/contracts.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

function readingsDir(): string {
	return path.join(PATHS.data, "readings");
}

const MAX_READING_RECORD_LRU = 16;

interface ReadingCacheEntry {
	mtimeMs: number;
	size: number;
	record: ReadingRecord;
}

type LhReadingCacheGlobal = {
	__lhReadingCacheByDir?: Map<string, Map<string, ReadingCacheEntry>>;
};

function readingCacheFor(dir: string): Map<string, ReadingCacheEntry> {
	const g = globalThis as typeof globalThis & LhReadingCacheGlobal;
	const byDir = (g.__lhReadingCacheByDir ??= new Map());
	let map = byDir.get(dir);
	if (!map) {
		map = new Map();
		byDir.set(dir, map);
	}
	return map;
}

function setLruEntry(lru: Map<string, ReadingCacheEntry>, id: string, entry: ReadingCacheEntry): void {
	if (lru.has(id)) {
		lru.delete(id);
	} else if (lru.size >= MAX_READING_RECORD_LRU) {
		const oldest = lru.keys().next().value;
		if (oldest !== undefined) lru.delete(oldest);
	}
	lru.set(id, entry);
}

function readingFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid reading id: ${id}`);
	return path.join(readingsDir(), `${id}.json`);
}

function readReadingFromDisk(id: string, file: string): ReadingRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"));
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > CURRENT_READING_VERSION) {
		console.error(`[reading ${id}] stamped with schema version ${v} > ${CURRENT_READING_VERSION} — refusing to read it`);
		return null;
	}
	const r = parsed as ReadingRecord;
	if (typeof r.id !== "string" || typeof r.kind !== "string" || typeof r.status !== "string" || !r.anchor || !r.snapshot) return null;
	return r;
}

function write(record: ReadingRecord): void {
	const dir = readingsDir();
	fs.mkdirSync(dir, { recursive: true });
	const file = readingFile(record.id);
	const saved = { ...record, version: CURRENT_READING_VERSION };
	writeFileAtomicSync(file, JSON.stringify(saved, null, "\t"), {
		allowInPlaceFallback: true,
	});
	const lru = readingCacheFor(dir);
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		// Clone before caching: the caller keeps (and may mutate) `record` and
		// its nested values; the cache must hold exactly the disk bytes' shape.
		setLruEntry(lru, record.id, { mtimeMs: stat.mtimeMs, size: stat.size, record: structuredClone(saved) });
	} catch {
		lru.delete(record.id);
	}
}

function getReading(id: string): ReadingRecord | null {
	let file: string;
	try {
		file = readingFile(id);
	} catch {
		return null; // invalid id reads as absent, never throws (route params)
	}
	const dir = readingsDir();
	const lru = readingCacheFor(dir);
	let stat: fs.Stats;
	try {
		stat = fs.statSync(/* turbopackIgnore: true */ file);
	} catch {
		lru.delete(id);
		return null;
	}
	const cached = lru.get(id);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		// Promote to most-recently-used without mutating the cached record.
		lru.delete(id);
		lru.set(id, cached);
		return structuredClone(cached.record);
	}
	const parsed = readReadingFromDisk(id, file);
	if (!parsed) {
		lru.delete(id);
		return null;
	}
	setLruEntry(lru, id, { mtimeMs: stat.mtimeMs, size: stat.size, record: parsed });
	return structuredClone(parsed);
}

function createReading(record: ReadingRecord): void {
	write(record);
	emit("readings-changed", record.anchor.chatId ? { chatId: record.anchor.chatId } : {});
}

function updateReading(
	id: string,
	patch: Partial<Omit<ReadingRecord, "id" | "kind" | "createdAt">>,
): ReadingRecord | null {
	const record = getReading(id);
	if (!record) return null;
	const next: ReadingRecord = { ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
	write(next);
	emit("readings-changed", next.anchor.chatId ? { chatId: next.anchor.chatId } : {});
	return next;
}

function listReadings(): ReadingRecord[] {
	let files: string[];
	try {
		files = fs.readdirSync(/* turbopackIgnore: true */ readingsDir());
	} catch {
		return [];
	}
	return files
		.filter((f) => f.endsWith(".json"))
		.map((f) => getReading(f.slice(0, -5)))
		.filter((r): r is ReadingRecord => r !== null)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function deleteReading(id: string): boolean {
	const record = getReading(id);
	const file = readingFile(id);
	const lru = readingCacheFor(readingsDir());
	try {
		fs.unlinkSync(file);
	} catch {
		lru.delete(id); // a racing/absent file must never serve a cached copy
		return false;
	}
	removeLeftoverTemps(file);
	lru.delete(id);
	emit("readings-changed", record?.anchor.chatId ? { chatId: record.anchor.chatId } : {});
	return true;
}

export const readingStore: ReadingStore = {
	createReading,
	getReading,
	updateReading,
	listReadings,
	deleteReading,
};
