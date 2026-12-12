/** data/mistakes.json — the learner's mistakes (read-modify-write; every
 *  rule lives in core/mistakes.ts). Synchronous on purpose: one call is one
 *  atomic read-modify-write in a single-threaded process.
 *
 *  Reads are stat-cached (mtime + size): mistakes.json is the largest plain
 *  data file (≈76 KB) and the scan/backfill path reads it once per session,
 *  so the parse happens once per file change, not per read. The write path
 *  refreshes the cache in place. */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { MistakeRecord } from "../core/mistakes.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

interface MistakesCacheEntry {
	mtimeMs: number;
	size: number;
	records: MistakeRecord[];
}

type LhMistakesCacheGlobal = {
	__lhMistakesCacheByFile?: Map<string, MistakesCacheEntry>;
};

function file(): string {
	return path.join(PATHS.data, "mistakes.json");
}

function mistakesCache(): Map<string, MistakesCacheEntry> {
	const g = globalThis as typeof globalThis & LhMistakesCacheGlobal;
	return (g.__lhMistakesCacheByFile ??= new Map());
}

export function readMistakes(): MistakeRecord[] {
	const filePath = file();
	const cache = mistakesCache();
	let stat: fs.Stats;
	try {
		stat = fs.statSync(filePath);
	} catch {
		cache.delete(filePath);
		return []; // never written / deleted → empty, never crash the tab
	}
	const cached = cache.get(filePath);
	// A shallow copy: callers sort/filter/drop from the returned array, and
	// those must never reorder the cached one. The records themselves are
	// treated as immutable by every reader.
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return [...cached.records];
	let records: MistakeRecord[] = [];
	try {
		const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as { mistakes?: unknown };
		if (Array.isArray(raw.mistakes)) {
			records = (raw.mistakes as MistakeRecord[]).filter((r) => r && typeof r.id === "string" && typeof r.chatId === "string");
		}
	} catch {
		records = []; // corrupt → empty, never crash the tab
	}
	cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, records });
	return [...records];
}

function write(records: MistakeRecord[]): void {
	const filePath = file();
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const json = JSON.stringify({ version: 1, mistakes: records }, null, "\t");
	writeFileAtomicSync(filePath, json);
	const cache = mistakesCache();
	try {
		const stat = fs.statSync(filePath);
		// Clone: `records` is caller-owned (updateMistakes returns it) and the
		// cache must not follow a later mutation.
		cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, records: structuredClone(records) });
	} catch {
		cache.delete(filePath);
	}
}

/** Replace the whole mistakes file with one atomic write and announce it.
 *  Callers that already hold the merged records (the backfill's single-load
 *  pass) use this instead of paying a read-modify-write per session. */
export function writeMistakes(records: MistakeRecord[]): void {
	write(records);
	emit("mistakes-changed", {});
}

/** Transform the stored records and persist; announces the change. */
export function updateMistakes(transform: (records: MistakeRecord[]) => MistakeRecord[]): MistakeRecord[] {
	const next = transform(readMistakes());
	writeMistakes(next);
	return next;
}
