/**
 * Crash-safe file replacement for the store adapters (#403).
 *
 * writeFileAtomicSync(file, text) writes a temp beside the target, fsyncs it,
 * and renames it over the target. On this path readers see the old bytes or
 * the complete new bytes. Callers keep building the exact bytes and keep
 * their own mkdirSync. Previously in-place writers explicitly opt into the
 * Windows compatibility fallback; previously atomic writers do not.
 *
 *   writeFileAtomicSync(file, JSON.stringify(record, null, "\t"));
 *   writeFileAtomicSync(AUTH_FILE, text, { mode: 0o600 }); // secrets
 *   removeLeftoverTemps(file); // after deleting `file`
 *
 * writeFileAtomicAsync(file, text) is the same law off the event loop
 * (fs.promises: temp write → handle.sync() → rename, same temp naming,
 * retry and in-place-fallback semantics), plus a per-path promise queue:
 * concurrent async writes to the SAME path string run one at a time in
 * invocation order, so they cannot race or reorder. The queue serializes
 * async-vs-async only — a sync write to the same file can still interleave
 * with an in-flight async write, so one path must not mix the two styles
 * concurrently (callers pass one canonical spelling per file).
 *
 * Limits:
 *  - The rename path protects against process interruption during writes.
 *    The folder is not fsynced: this is not a power-loss durability guarantee.
 *  - No locking: two writers of one file still race, and the last one wins.
 *    (Async-vs-async writes to one path are the exception: they queue.)
 *  - Windows refuses to rename over files another process holds open
 *    (antivirus, the Search indexer, backup tools). The rename is retried for
 *    about 100 ms, blocking the thread. If still held, only callers with
 *    allowInPlaceFallback save in place (the pre-#403 interruption risk),
 *    and never through a symlink.
 *    The fsynced temp stays until that write lands, and is kept if it fails
 *    midway. Other callers throw, leaving the old file untouched.
 *  - Rename replaces the named path, including a symlink, not its referent.
 *  - Crashes can leave `<file>.tmp-<uuid>` beside the target. Store listings
 *    only read names ending in .json or .md, so they skip it.
 *  - New files get `mode` (default 0o666 minus umask), not the old file's.
 */

import fs from "node:fs"; // default import on purpose: tests patch fs.renameSync on this object, namespace imports would not see it
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const TEMP_MARKER = ".tmp-";
const RENAME_RETRY_MS = 100;

/** Replace `file` with `text` (UTF-8). Throws on failure, with the old file
 *  untouched, except when the in-place fallback fails midway: then the temp
 *  file beside it keeps the complete new bytes. */
export function writeFileAtomicSync(file: string, text: string, options?: { mode?: number; allowInPlaceFallback?: boolean }): void {
	const tmp = `${file}${TEMP_MARKER}${randomUUID()}`;
	let target: number;
	try {
		const fd = fs.openSync(tmp, "wx", options?.mode ?? 0o666);
		try {
			if (options?.mode !== undefined) fs.fchmodSync(fd, options.mode); // umask may have cleared bits of the create mode
			fs.writeFileSync(fd, text, "utf-8");
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		// `file` goes to renameSync exactly as given: test fault hooks match on it.
		if (renameRetryingSync(tmp, file, options?.allowInPlaceFallback ?? false)) return;
		target = fs.openSync(file, "w"); // held past the retry: save in place, as before #403
	} catch (error) {
		removeTemp(tmp); // the target was not touched
		throw error;
	}
	try {
		fs.writeFileSync(target, text, "utf-8"); // if this fails, the temp is kept: it is the only complete copy
	} finally {
		fs.closeSync(target);
	}
	console.warn(`[store] ${file} is held open by another program; saved it in place`);
	removeTemp(tmp);
}

/** Per-path async write queues (see the header): path string → the tail
 *  promise of that path's queue. Tails never reject (a failed write must
 *  not poison the writes queued behind it), and a path's entry is dropped
 *  when its tail settles and nothing newer has queued behind it. */
const asyncWriteQueues = new Map<string, Promise<void>>();

/** Async twin of writeFileAtomicSync: same temp naming, fsync-before-rename
 *  and error semantics (old file untouched on failure, except the in-place
 *  fallback's kept temp), without blocking the event loop. Concurrent
 *  calls for the SAME path serialize in invocation order via the per-path
 *  queue — the returned promise resolves only when THIS write has landed
 *  (or rejects with its own failure; queued writes behind it still run).
 *  Deliberately NOT glued to the sync version: a sync write to the same
 *  file does not queue behind this, so mixing both styles on one path
 *  concurrently can still lose updates. */
export function writeFileAtomicAsync(file: string, text: string, options?: { mode?: number; allowInPlaceFallback?: boolean }): Promise<void> {
	// Enqueue synchronously, before any await, so invocation order IS the
	// queue order (single-threaded callers cannot slip between get/set).
	const previous = asyncWriteQueues.get(file) ?? Promise.resolve();
	const run = previous.then(() => writeFileAtomicAsyncUnqueued(file, text, options));
	const tail: Promise<void> = run.then(
		() => undefined,
		() => undefined,
	);
	asyncWriteQueues.set(file, tail);
	void tail.then(() => {
		if (asyncWriteQueues.get(file) === tail) asyncWriteQueues.delete(file);
	});
	return run;
}

async function writeFileAtomicAsyncUnqueued(file: string, text: string, options?: { mode?: number; allowInPlaceFallback?: boolean }): Promise<void> {
	const tmp = `${file}${TEMP_MARKER}${randomUUID()}`;
	let target: FileHandle;
	try {
		const handle = await fs.promises.open(tmp, "wx", options?.mode ?? 0o666);
		try {
			if (options?.mode !== undefined) await handle.chmod(options.mode); // umask may have cleared bits of the create mode
			await handle.writeFile(text, "utf-8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		if (await renameRetryingAsync(tmp, file, options?.allowInPlaceFallback ?? false)) return;
		target = await fs.promises.open(file, "w"); // held past the retry: save in place, as before #403
	} catch (error) {
		await removeTempAsync(tmp); // the target was not touched
		throw error;
	}
	try {
		await target.writeFile(text, "utf-8"); // if this fails, the temp is kept: it is the only complete copy
	} finally {
		await target.close();
	}
	console.warn(`[store] ${file} is held open by another program; saved it in place`);
	await removeTempAsync(tmp);
}

/** Delete temp files that crashes left beside `file`. Call it after deleting `file`,
 *  or leftovers would keep the deleted record's newest bytes on disk. */
export function removeLeftoverTemps(file: string): void {
	const prefix = `${path.basename(file)}${TEMP_MARKER}`;
	let names: string[];
	try {
		names = fs.readdirSync(path.dirname(file));
	} catch (error) {
		// No folder means no leftovers. Anything else is reported, not thrown:
		// the record itself is already deleted.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not look for temp files beside ${file}:`, error);
		return;
	}
	for (const name of names) if (name.startsWith(prefix)) removeTemp(path.join(path.dirname(file), name));
}

/** True when the rename landed. False only when the caller allows the
 *  Windows compatibility fallback and sharing violations outlast the retry. */
function renameRetryingSync(tmp: string, file: string, allowInPlaceFallback: boolean): boolean {
	const deadline = Date.now() + RENAME_RETRY_MS;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		try {
			fs.renameSync(tmp, file);
			return true;
		} catch (error) {
			if (!isSharingViolation(error, file)) throw error;
			if (Date.now() >= deadline) {
				// Opening a symlink with "w" would truncate its referent instead of
				// replacing the named path. Retrying may succeed; fallback must not.
				if (allowInPlaceFallback && !fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
				throw error;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay); // sleep without spinning
		}
	}
}

/** Windows rename errors that held handles explain (on the target, or on
 *  the fresh temp file when scanners open it). Read-only files or folders
 *  at the target fail the same way, but waiting can't fix those. */
function isSharingViolation(error: unknown, file: string): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) return false;
	let stat: fs.Stats | undefined;
	try {
		stat = fs.statSync(file, { throwIfNoEntry: false });
	} catch {
		return false; // can't tell: report the rename error itself
	}
	if (!stat) return true; // no target yet: the handle is on the temp file
	return stat.isFile() && (stat.mode & 0o200) !== 0;
}

function removeTemp(tmp: string): void {
	try {
		fs.unlinkSync(tmp); // not rmSync: on Node 25 for Windows it silently skips paths with non-ASCII characters
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not remove temp file ${tmp}:`, error); // harmless: listings skip it
	}
}

async function removeTempAsync(tmp: string): Promise<void> {
	try {
		await fs.promises.unlink(tmp);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not remove temp file ${tmp}:`, error); // harmless: listings skip it
	}
}

/** Async twin of renameRetryingSync: same ~100 ms budget and backoff shape,
 *  but the waits are timers, not Atomics.wait — the event loop stays live. */
async function renameRetryingAsync(tmp: string, file: string, allowInPlaceFallback: boolean): Promise<boolean> {
	const deadline = Date.now() + RENAME_RETRY_MS;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		try {
			await fs.promises.rename(tmp, file);
			return true;
		} catch (error) {
			if (!(await isSharingViolationAsync(error, file))) throw error;
			if (Date.now() >= deadline) {
				// Opening a symlink with "w" would truncate its referent instead of
				// replacing the named path. Retrying may succeed; fallback must not.
				if (allowInPlaceFallback && !(await isSymlinkAsync(file))) return false;
				throw error;
			}
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
}

async function isSymlinkAsync(file: string): Promise<boolean> {
	try {
		return (await fs.promises.lstat(file)).isSymbolicLink();
	} catch {
		return false; // no target (or unreadable): not a symlink — the sync twin's throwIfNoEntry:false reading
	}
}

/** Async twin of isSharingViolation (same platform/code/stat rules). */
async function isSharingViolationAsync(error: unknown, file: string): Promise<boolean> {
	const code = (error as NodeJS.ErrnoException).code;
	if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) return false;
	let stat: import("node:fs").Stats;
	try {
		stat = await fs.promises.stat(file);
	} catch (statError) {
		// No target yet (the sync twin's throwIfNoEntry:false reading): the
		// handle is on the temp file. Any other failure: report the rename
		// error itself rather than guessing.
		return (statError as NodeJS.ErrnoException).code === "ENOENT";
	}
	return stat.isFile() && (stat.mode & 0o200) !== 0;
}
