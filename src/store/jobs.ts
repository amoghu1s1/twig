/**
 * JobStore — the fs JSON adapter: one file per background sub-agent job in
 * data/jobs/ (contracts.ts "THE ASYNC PROTOCOL"). Keyed by toolCallId for
 * dedup: the chat-handler spawn hook never creates two jobs for the same
 * tool part. Implements core/ports.ts JobStore. Idioms: sync fs, id-guarded
 * filenames, JSON with tab indentation. Writes are small and rare (activity
 * line updates); read-modify-write sections contain no awaits. Plugin-linked
 * jobs require atomic replacement before linkage is acknowledged. Native jobs
 * retain the Windows held-file compatibility fallback (owner integration q22).
 */

import fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { JobStore } from "../core/ports.ts";
import type { CreateJobInit, JobPatch } from "../core/ports.ts";
import type { JobRecord } from "../core/contracts.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** Background jobs (data/jobs). Not in config.ts PATHS (orchestrator-owned). */
const JOBS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "jobs");

interface JobCacheEntry {
	mtimeMs: number;
	size: number;
	job: JobRecord;
}

type LhJobCacheGlobal = {
	__lhJobCacheByDir?: Map<string, Map<string, JobCacheEntry>>;
};

function jobCacheFor(dir: string): Map<string, JobCacheEntry> {
	const g = globalThis as typeof globalThis & LhJobCacheGlobal;
	const byDir = (g.__lhJobCacheByDir ??= new Map());
	let map = byDir.get(dir);
	if (!map) {
		map = new Map();
		byDir.set(dir, map);
	}
	return map;
}

function jobFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
	return path.join(/* turbopackIgnore: true */ JOBS_DIR, `${id}.json`);
}

/** Use the shared retry/cleanup law, but never truncate a plugin-linked job.
 * Metadata also makes a builtin job strict: accepted plugin linkage must stay
 * readable even when its worker is native. A malformed/missing plugin identity
 * cannot grant plugin-kind jobs permission to fall back in place. */
function writeJob(record: JobRecord): void {
	const file = jobFile(record.id);
	const json = JSON.stringify(record, null, "\t");
	const strict = record.kind === "plugin" || record.plugin !== undefined;
	writeFileAtomicSync(file, json, {
		allowInPlaceFallback: !strict,
		...(strict ? { mode: 0o600 } : {}),
	});
	if (strict && process.platform !== "win32") {
		const directory = fs.openSync(JOBS_DIR, "r");
		try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
	}
	const cache = jobCacheFor(JOBS_DIR);
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		cache.set(record.id, { mtimeMs: stat.mtimeMs, size: stat.size, job: JSON.parse(json) as JobRecord });
	} catch {
		cache.delete(record.id);
	}
}

/** Writes announce on the events channel AFTER the write lands (the
 *  notify-after-write law, beginTurn precedent) — jobs-changed is what
 *  retires the view's interval poll (push S4, 2026-10-02): dispatch cards,
 *  progress lines, settles, and aborts all surface as one fetch. */
function createJob(init: CreateJobInit): JobRecord {
	const now = new Date().toISOString();
	const record: JobRecord = {
		id: `job_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		kind: init.kind,
		chatId: init.chatId,
		toolCallId: init.toolCallId,
		...(init.input !== undefined ? { input: init.input } : {}),
		status: "running",
		activity: init.activity ?? "starting",
		createdAt: now,
		updatedAt: now,
		...(init.plugin ? { plugin: init.plugin } : {}),
	};
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	writeJob(record);
	emit("jobs-changed", { chatId: init.chatId });
	return record;
}

function getJob(id: string): JobRecord | null {
	const file = jobFile(id);
	const cache = jobCacheFor(JOBS_DIR);
	let stat: fs.Stats;
	try {
		stat = fs.statSync(/* turbopackIgnore: true */ file);
	} catch {
		cache.delete(id);
		return null;
	}
	const cached = cache.get(id);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		return structuredClone(cached.job);
	}
	try {
		const job = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as JobRecord;
		cache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, job });
		return structuredClone(job);
	} catch {
		cache.delete(id);
		return null;
	}
}

/** Merge a partial patch into the record (identity fields are immutable).
 *  An explicit patch.updatedAt is honored (tests pin deterministic order);
 *  otherwise the merge bumps it to now. */
function updateJob(id: string, patch: JobPatch): JobRecord | null {
	const record = getJob(id);
	if (!record) return null;
	const next: JobRecord = { ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
	writeJob(next);
	// EVERY write, not just status flips: progress-line updates must reach
	// the dispatch cards (the view debounces the fetch bursts). A missing id
	// wrote nothing and stays silent.
	emit("jobs-changed", { chatId: next.chatId });
	return next;
}

function readAllJobs(): JobRecord[] {
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	const files = fs.readdirSync(/* turbopackIgnore: true */ JOBS_DIR).filter((f) => f.endsWith(".json"));
	const cache = jobCacheFor(JOBS_DIR);
	const present = new Set<string>();
	const jobs: JobRecord[] = [];
	for (const f of files) {
		const id = f.slice(0, -5);
		present.add(id);
		const job = getJob(id);
		if (job) jobs.push(job);
	}
	for (const id of cache.keys()) {
		if (!present.has(id)) cache.delete(id);
	}
	return jobs;
}

/** All jobs for a chat, newest activity first. */
function listJobs(chatId: string): JobRecord[] {
	try {
		return readAllJobs()
			.filter((j) => j.chatId === chatId)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** All currently running jobs across all chats, scanned in a single pass. */
export function listRunningJobs(): JobRecord[] {
	try {
		return readAllJobs()
			.filter((j) => j.status === "running")
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
function findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null {
	return listJobs(chatId).find((j) => j.toolCallId === toolCallId) ?? null;
}

/** Delete every job record file for a chat (session-deletion wave 6) —
 *  running or finished, they are the chat's records and die with it.
 *  Returns how many files were removed. The deletion route refuses while
 *  jobs are still running, so every record here is terminal. */
function deleteJobsForChat(chatId: string): number {
	let removed = 0;
	const cache = jobCacheFor(JOBS_DIR);
	for (const job of listJobs(chatId)) {
		const file = jobFile(job.id);
		try {
			fs.unlinkSync(file);
			removeLeftoverTemps(file);
			cache.delete(job.id);
			removed++;
		} catch {
			cache.delete(job.id);
			/* already gone — the count is best-effort truth */
		}
	}
	// Only when something actually died — a zero-file delete wrote nothing
	// (the endTurn present-entry law).
	if (removed > 0) emit("jobs-changed", { chatId });
	return removed;
}

/** Delete one job record file; false when it was already gone. Any other
 *  failure (a locked or unwritable file) throws: it must never read as deleted. */
function deleteJob(id: string): boolean {
	const job = getJob(id);
	if (!job) return false;
	const cache = jobCacheFor(JOBS_DIR);
	try {
		fs.unlinkSync(jobFile(id));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			cache.delete(id);
			return false; // already gone
		}
		throw err;
	}
	cache.delete(id);
	emit("jobs-changed", { chatId: job.chatId });
	return true;
}

export const jobStore: JobStore = {
	createJob,
	getJob,
	updateJob,
	listJobs,
	findJobByToolCallId,
	deleteJobsForChat,
	deleteJob,
};
