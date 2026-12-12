/**
 * Job store read index (Part 4.1): byChat / runningIds built lazily from ONE
 * directory pass, maintained across writeJob/delete, and rebuilt when the
 * jobs directory changes on disk. Every assertion here is about consistency:
 * the index must answer exactly what a full scan answered before.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it, type TestContext } from "node:test";
import type { JobRecord } from "../src/core/contracts.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-jobs-index-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { PATHS } = await import("../config.ts");
const { jobStore, listRunningJobs } = await import("../src/store/jobs.ts");

const JOBS_DIR = path.join(PATHS.data, "jobs");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

function externalJob(over: Partial<JobRecord> & Pick<JobRecord, "id" | "chatId">): JobRecord {
	const now = new Date().toISOString();
	return {
		kind: "research",
		toolCallId: `tc_${over.id}`,
		status: "running",
		activity: "starting",
		createdAt: now,
		updatedAt: now,
		...over,
	} as JobRecord;
}

function countDirScans(t: TestContext): { readdirs: () => number; reads: () => number } {
	let readdirs = 0;
	let reads = 0;
	const origReaddir = fs.readdirSync;
	const origRead = fs.readFileSync;
	t.mock.method(fs, "readdirSync", ((dir: fs.PathLike, ...rest: unknown[]) => {
		if (String(dir) === JOBS_DIR) readdirs++;
		return Reflect.apply(origReaddir, fs, [dir, ...rest]);
	}) as typeof fs.readdirSync);
	t.mock.method(fs, "readFileSync", ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (typeof file === "string" && file.startsWith(JOBS_DIR + path.sep)) reads++;
		return Reflect.apply(origRead, fs, [file, ...rest]);
	}) as typeof fs.readFileSync);
	return { readdirs: () => readdirs, reads: () => reads };
}

describe("job store read index (Part 4.1)", () => {
	it("listJobs is scoped to the chat, newest activity first", () => {
		const a = jobStore.createJob({ kind: "research", chatId: "chat_idx_a", toolCallId: "tc_a" });
		const b = jobStore.createJob({ kind: "demo", chatId: "chat_idx_b", toolCallId: "tc_b" });
		const c = jobStore.createJob({ kind: "visual", chatId: "chat_idx_a", toolCallId: "tc_c" });
		jobStore.updateJob(a.id, { activity: "bumped", updatedAt: new Date(Date.now() + 1_000).toISOString() });

		assert.deepEqual(jobStore.listJobs("chat_idx_a").map((j) => j.id), [a.id, c.id]);
		assert.deepEqual(jobStore.listJobs("chat_idx_b").map((j) => j.id), [b.id]);
		assert.deepEqual(jobStore.listJobs("chat_idx_absent"), [], "unknown chat → empty, not an error");
	});

	it("listRunningJobs follows status flips through the index", () => {
		const running = jobStore.createJob({ kind: "research", chatId: "chat_idx_run", toolCallId: "tc_run" });
		const done = jobStore.createJob({ kind: "demo", chatId: "chat_idx_run", toolCallId: "tc_done" });
		jobStore.updateJob(done.id, { status: "done" });

		let ids = listRunningJobs().map((j) => j.id);
		assert.ok(ids.includes(running.id), "a created job is running");
		assert.ok(!ids.includes(done.id), "a settled job leaves the running set");

		jobStore.updateJob(running.id, { status: "done" });
		assert.ok(!listRunningJobs().some((j) => j.id === running.id));

		jobStore.updateJob(running.id, { status: "running" });
		assert.ok(listRunningJobs().some((j) => j.id === running.id), "re-entering running re-indexes the job");
	});

	it("both listings sort by updatedAt descending", () => {
		const older = jobStore.createJob({ kind: "research", chatId: "chat_idx_order", toolCallId: "tc_old" });
		const newer = jobStore.createJob({ kind: "research", chatId: "chat_idx_order", toolCallId: "tc_new" });
		jobStore.updateJob(older.id, { updatedAt: "2026-01-01T00:00:00.000Z" });
		jobStore.updateJob(newer.id, { updatedAt: "2026-02-01T00:00:00.000Z" });

		assert.deepEqual(jobStore.listJobs("chat_idx_order").map((j) => j.id), [newer.id, older.id]);
		assert.deepEqual(
			listRunningJobs()
				.filter((j) => j.chatId === "chat_idx_order")
				.map((j) => j.id),
			[newer.id, older.id],
		);
	});

	it("a warm listing is a pure index lookup: no directory scan, no file reads", (t) => {
		const job = jobStore.createJob({ kind: "research", chatId: "chat_idx_warm", toolCallId: "tc_warm" });
		jobStore.listJobs("chat_idx_warm"); // builds the index

		const counter = countDirScans(t);
		assert.deepEqual(jobStore.listJobs("chat_idx_warm").map((j) => j.id), [job.id]);
		assert.deepEqual(listRunningJobs().filter((j) => j.chatId === "chat_idx_warm").map((j) => j.id), [job.id]);
		assert.equal(counter.readdirs(), 0, "warm listJobs/listRunningJobs never read the directory");
		assert.equal(counter.reads(), 0, "warm listJobs/listRunningJobs never parse a job file");
	});

	it("rebuilds when the jobs directory changes externally", () => {
		const chatId = "chat_idx_ext";
		jobStore.createJob({ kind: "research", chatId, toolCallId: "tc_ext_seed" });
		jobStore.listJobs(chatId); // warm the index

		const external = externalJob({ id: "job_idx_external", chatId });
		fs.writeFileSync(path.join(JOBS_DIR, `${external.id}.json`), JSON.stringify(external, null, "\t"), "utf-8");
		assert.ok(jobStore.listJobs(chatId).some((j) => j.id === external.id), "an externally added job appears");
		assert.ok(listRunningJobs().some((j) => j.id === external.id), "and it joins the running set");

		fs.unlinkSync(path.join(JOBS_DIR, `${external.id}.json`));
		assert.ok(!jobStore.listJobs(chatId).some((j) => j.id === external.id), "an externally removed job disappears");
		assert.ok(!listRunningJobs().some((j) => j.id === external.id));

		// An external write of an existing (still-present) job file, done with
		// an atomic rename, is a directory change too.
		const seed = jobStore.listJobs(chatId).find((j) => j.toolCallId === "tc_ext_seed")!;
		const next = externalJob({ ...seed, id: seed.id, chatId, status: "done", activity: "external settle" });
		const tmp = path.join(JOBS_DIR, `${seed.id}.json.tmp-test`);
		fs.writeFileSync(tmp, JSON.stringify(next, null, "\t"), "utf-8");
		fs.renameSync(tmp, path.join(JOBS_DIR, `${seed.id}.json`));
		assert.equal(jobStore.listJobs(chatId).find((j) => j.id === seed.id)?.activity, "external settle");
		assert.ok(!listRunningJobs().some((j) => j.id === seed.id), "the external settle leaves the running set");
	});

	it("deleteJobsForChat and deleteJob drop indexed entries", () => {
		const chatId = "chat_idx_del";
		const one = jobStore.createJob({ kind: "research", chatId, toolCallId: "tc_del_1" });
		const two = jobStore.createJob({ kind: "demo", chatId, toolCallId: "tc_del_2" });
		assert.equal(jobStore.listJobs(chatId).length, 2);

		assert.equal(jobStore.deleteJobsForChat(chatId), 2);
		assert.deepEqual(jobStore.listJobs(chatId), []);
		assert.equal(jobStore.getJob(one.id), null);
		assert.ok(!listRunningJobs().some((j) => j.id === one.id || j.id === two.id));

		const three = jobStore.createJob({ kind: "visual", chatId, toolCallId: "tc_del_3" });
		assert.ok(listRunningJobs().some((j) => j.id === three.id));
		assert.equal(jobStore.deleteJob(three.id), true);
		assert.equal(jobStore.deleteJob(three.id), false, "an already-gone id reads as not deleted");
		assert.deepEqual(jobStore.listJobs(chatId), []);
	});

	it("listings return clones, never the indexed record", () => {
		const job = jobStore.createJob({ kind: "research", chatId: "chat_idx_clone", toolCallId: "tc_clone" });
		const listed = jobStore.listJobs("chat_idx_clone");
		listed[0]!.activity = "MUTATED";
		listed[0]!.status = "done";

		assert.equal(jobStore.listJobs("chat_idx_clone")[0]!.activity, "starting");
		assert.ok(listRunningJobs().some((j) => j.id === job.id), "a mutated clone never touches the running index");
	});
});
