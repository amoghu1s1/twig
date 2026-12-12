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

/** Read index over data/jobs: which chat owns which job, and which jobs are
 *  running. Built lazily from ONE readAllJobs() pass and kept in step by the
 *  write path, so listJobs(chatId) / listRunningJobs() never scan the
 *  directory or re-stat every file. `dirMtimeMs` is the generation stamp: a
 *  directory changed behind our back (another process, a test's direct fs
 *  write) is noticed on the next read and rebuilt. */
interface JobIndex {
	dirMtimeMs: number;
	byChat: Map<string, Set<string>>;
	runningIds: Set<string>;
	jobs: Map<string, JobRecord>;
}

type LhJobCacheGlobal = {
	__lhJobCacheByDir?: Map<string, Map<string, JobCacheEntry>>;
	__lhJobIndexByDir?: Map<string, JobIndex>;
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

function jobIndexMap(): Map<string, JobIndex> {
	const g = globalThis as typeof globalThis & LhJobCacheGlobal;
	return (g.__lhJobIndexByDir ??= new Map());
}

/** The jobs directory's mtime is the index generation. Atomic writes rename a
 *  temp over the target, so every store write (and every external
 *  create/delete/rename) changes it. 0 means the directory is unreadable. */
function jobsDirMtime(): number {
	try {
		return fs.statSync(/* turbopackIgnore: true */ JOBS_DIR).mtimeMs;
	} catch {
		return 0;
	}
}

function indexJob(index: JobIndex, job: JobRecord): void {
	const previous = index.jobs.get(job.id);
	if (previous && previous.chatId !== job.chatId) unindexJob(index, job.id);
	index.jobs.set(job.id, job);
	let ids = index.byChat.get(job.chatId);
	if (!ids) {
		ids = new Set();
		index.byChat.set(job.chatId, ids);
	}
	ids.add(job.id);
	if (job.status === "running") index.runningIds.add(job.id);
	else index.runningIds.delete(job.id);
}

function unindexJob(index: JobIndex, id: string): void {
	const previous = index.jobs.get(id);
	if (!previous) return;
	index.jobs.delete(id);
	const ids = index.byChat.get(previous.chatId);
	if (ids) {
		ids.delete(id);
		if (ids.size === 0) index.byChat.delete(previous.chatId);
	}
	index.runningIds.delete(id);
}

/** Keep a built index in step with a write/delete that just landed. An index
 *  that was already stale (the directory changed since it was built) is
 *  dropped, not patched: the next read rebuilds from disk. */
function syncIndexAfterMutation(preDirMtime: number, mutate: (index: JobIndex) => void): void {
	const byDir = jobIndexMap();
	const index = byDir.get(JOBS_DIR);
	if (!index) return;
	if (index.dirMtimeMs !== preDirMtime) {
		byDir.delete(JOBS_DIR);
		return;
	}
	mutate(index);
	index.dirMtimeMs = jobsDirMtime();
}

function ensureJobIndex(): JobIndex {
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	const byDir = jobIndexMap();
	const existing = byDir.get(JOBS_DIR);
	const mtime = jobsDirMtime();
	if (existing && existing.dirMtimeMs === mtime) return existing;
	const index: JobIndex = { dirMtimeMs: mtime, byChat: new Map(), runningIds: new Set(), jobs: new Map() };
	for (const job of readAllJobs()) indexJob(index, job);
	// readAllJobs only stats files; re-stat so we remember the generation we
	// actually observed (a rebuild must not record a stale stamp).
	index.dirMtimeMs = jobsDirMtime();
	byDir.set(JOBS_DIR, index);
	return index;
}

/** A job's canonical newest-activity-first order (updatedAt descending). */
function newestFirst(a: JobRecord, b: JobRecord): number {
	return b.updatedAt.localeCompare(a.updatedAt);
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
	const preDirMtime = jobsDirMtime();
	// Snapshot BEFORE serializing: the cache (and the read index) must hold
	// exactly what a disk read would produce, and createJob hands the caller
	// the very record it wrote — a later mutation there must not reach later
	// reads. One clone replaces the old stringify-then-parse round trip.
	const saved = structuredClone(record);
	const json = JSON.stringify(saved, null, "\t");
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
		cache.set(record.id, { mtimeMs: stat.mtimeMs, size: stat.size, job: saved });
	} catch {
		cache.delete(record.id);
	}
	syncIndexAfterMutation(preDirMtime, (index) => indexJob(index, saved));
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

/** All jobs for a chat, newest activity first. Index lookup: no directory
 *  scan, no per-file stat once the lazy index is warm. */
function listJobs(chatId: string): JobRecord[] {
	try {
		const index = ensureJobIndex();
		const ids = index.byChat.get(chatId);
		if (!ids || ids.size === 0) return [];
		const jobs: JobRecord[] = [];
		for (const id of ids) {
			const job = index.jobs.get(id);
			if (job) jobs.push(job);
		}
		// Stable sort: ties keep index (readdir) order, as the scan did.
		jobs.sort(newestFirst);
		return jobs.map((job) => structuredClone(job));
	} catch {
		return [];
	}
}

/** All currently running jobs across all chats — one index lookup over the
 *  same pass listJobs() builds (GET /api/activity's hot path). */
export function listRunningJobs(): JobRecord[] {
	try {
		const index = ensureJobIndex();
		const jobs: JobRecord[] = [];
		for (const id of index.runningIds) {
			const job = index.jobs.get(id);
			if (job) jobs.push(job);
		}
		jobs.sort(newestFirst);
		return jobs.map((job) => structuredClone(job));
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
	const jobs = listJobs(chatId); // validates/rebuilds the index first
	const preDirMtime = jobsDirMtime();
	const removedIds: string[] = [];
	for (const job of jobs) {
		const file = jobFile(job.id);
		try {
			fs.unlinkSync(file);
			removeLeftoverTemps(file);
			cache.delete(job.id);
			removedIds.push(job.id);
			removed++;
		} catch {
			cache.delete(job.id);
			/* already gone — the count is best-effort truth */
		}
	}
	syncIndexAfterMutation(preDirMtime, (index) => {
		for (const id of removedIds) unindexJob(index, id);
	});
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
	const preDirMtime = jobsDirMtime();
	const cache = jobCacheFor(JOBS_DIR);
	try {
		fs.unlinkSync(jobFile(id));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			cache.delete(id);
			syncIndexAfterMutation(preDirMtime, (index) => unindexJob(index, id));
			return false; // already gone
		}
		throw err;
	}
	cache.delete(id);
	syncIndexAfterMutation(preDirMtime, (index) => unindexJob(index, id));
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
