import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it, type TestContext } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-cache-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { PATHS, SETTINGS_FILE } = await import("../config.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore, listRunningJobs } = await import("../src/store/jobs.ts");
const { readSettings, writeSettings, readFileAccessSettings } = await import("../src/store/settings.ts");
const { graphCosts } = await import("../src/server/graph.ts");
const { activityFeed } = await import("../src/server/observability.ts");

const JOBS_DIR = path.join(PATHS.data, "jobs");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

function clearDir(dir: string): void {
	if (!fs.existsSync(dir)) return;
	for (const entry of fs.readdirSync(dir)) {
		fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
	}
}

function countReadsIn(t: TestContext, dirOrFile: string): { count: () => number; reset: () => void } {
	let reads = 0;
	const orig = fs.readFileSync;
	t.mock.method(fs, "readFileSync", ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (typeof file === "string" && (file === dirOrFile || file.startsWith(dirOrFile + path.sep))) {
			reads++;
		}
		return Reflect.apply(orig, fs, [file, ...rest]);
	}) as typeof fs.readFileSync);
	return {
		count: () => reads,
		reset: () => {
			reads = 0;
		},
	};
}

describe("ChatStore summary & 96-entry LRU cache", () => {
	beforeEach(() => {
		clearDir(PATHS.chats);
	});

	it("listChats() populates/reuses summary cache and detects external write/add/unlink", async (t) => {
		const c1 = chatStore.createChat("Alpha");
		const c2 = chatStore.createChat("Beta");
		const counter = countReadsIn(t, PATHS.chats);

		// Write-through from createChat means listChats() does zero disk reads.
		const first = chatStore.listChats();
		assert.equal(counter.count(), 0);
		assert.equal(first.length, 2);

		// Repeated listChats() reuses cached summaries.
		const second = chatStore.listChats();
		assert.equal(counter.count(), 0);
		assert.deepEqual(second.map((s) => s.id), first.map((s) => s.id));

		// External modification of c1 only re-reads c1. The Part 4.4 list
		// cache keys on (store version, chats-dir mtime): an external writer
		// replacing the file atomically (temp + rename, as writeChat itself
		// does) moves the directory mtime and is picked up here; a purely
		// in-place truncate edit is the accepted blind spot of that key
		// (all in-process writes bump the version instead). The sleeps step
		// over the directory timestamp tick (~1ms coarse timestamps): a
		// mutation landing in the SAME tick as the last scan's captured
		// dir-mtime is indistinguishable from no mutation by that key.
		const stepOverTick = () => new Promise((resolve) => setTimeout(resolve, 5));
		await stepOverTick();
		const c1File = path.join(PATHS.chats, `${c1.id}.json`);
		const rawC1 = JSON.parse(fs.readFileSync(c1File, "utf-8")) as Record<string, unknown>;
		counter.reset();
		const later = new Date(Date.now() + 5_000).toISOString();
		const c1Tmp = path.join(PATHS.chats, `${c1.id}.json.external-tmp`);
		fs.writeFileSync(
			c1Tmp,
			JSON.stringify({
				...rawC1,
				title: "Alpha Updated Externally",
				updatedAt: later,
				messages: [{ role: "user", content: "hi", timestamp: 1 }],
			}),
			"utf-8",
		);
		fs.renameSync(c1Tmp, c1File);
		const third = chatStore.listChats();
		assert.equal(counter.count(), 1, "only modified chat file is re-parsed");
		assert.equal(third[0]?.id, c1.id, "sort order reflects updated updatedAt");
		assert.equal(third[0]?.title, "Alpha Updated Externally");
		assert.equal(third[0]?.messageCount, 1);
		assert.equal(third[1]?.id, c2.id);

		// External addition of a new chat file only parses the new file.
		await stepOverTick();
		counter.reset();
		const extId = "chat_external_add";
		fs.writeFileSync(
			path.join(PATHS.chats, `${extId}.json`),
			JSON.stringify({
				id: extId,
				title: "External Chat",
				createdAt: later,
				updatedAt: later,
				messages: [],
			}),
			"utf-8",
		);
		const fourth = chatStore.listChats();
		assert.equal(counter.count(), 1, "only new chat file is parsed");
		assert.ok(fourth.some((s) => s.id === extId));

		// External deletion evicts from summary cache with zero reads.
		await stepOverTick();
		counter.reset();
		fs.unlinkSync(path.join(PATHS.chats, `${c2.id}.json`));
		const fifth = chatStore.listChats();
		assert.equal(counter.count(), 0);
		assert.ok(!fifth.some((s) => s.id === c2.id));
		assert.equal(chatStore.getChat(c2.id), null);
	});

	it("getChat() enforces 96-entry LRU eviction, write-through, external updates, and mutation isolation", (t) => {
		const chats = Array.from({ length: 97 }, (_, i) => chatStore.createChat(`Chat ${i}`));
		const counter = countReadsIn(t, PATHS.chats);

		// chats[1..96] should be in the 96-entry LRU; chats[0] was evicted when chats[96] was written.
		for (let i = 1; i <= 96; i++) {
			assert.equal(chatStore.getChat(chats[i]!.id)?.title, `Chat ${i}`);
		}
		assert.equal(counter.count(), 0, "all 96 MRU entries served from cache");

		// Reading chats[1] promotes it, so reading chats[0] evicts chats[2] (not chats[1]).
		assert.equal(chatStore.getChat(chats[1]!.id)?.title, "Chat 1");
		counter.reset();
		assert.equal(chatStore.getChat(chats[0]!.id)?.title, "Chat 0");
		assert.equal(counter.count(), 1, "evicted entry chats[0] read from disk");

		counter.reset();
		assert.equal(chatStore.getChat(chats[1]!.id)?.title, "Chat 1");
		assert.equal(counter.count(), 0, "promoted entry chats[1] stays in cache");

		assert.equal(chatStore.getChat(chats[2]!.id)?.title, "Chat 2");
		assert.equal(counter.count(), 1, "LRU entry chats[2] was evicted");

		// In-process write-through keeps cache warm. The cached record is a
		// structuredClone of the written record (Part 2.1), so an
		// undefined-valued field is RETAINED in cache (reads treat it
		// identically) while disk still strips it at stringify time.
		counter.reset();
		chatStore.saveSettings(chats[2]!.id, { model: { provider: "openai", id: "gpt-5" }, thinkingLevel: undefined });
		const withSettings = chatStore.getChat(chats[2]!.id)!;
		assert.equal(counter.count(), 0);
		assert.equal(withSettings.settings?.thinkingLevel, undefined);
		const diskSettings = (JSON.parse(fs.readFileSync(path.join(PATHS.chats, `${chats[2]!.id}.json`), "utf-8")) as { settings?: Record<string, unknown> }).settings ?? {};
		assert.equal("thinkingLevel" in diskSettings, false, "disk bytes strip undefined fields, as before");
		counter.reset();
		chatStore.saveSettings(chats[2]!.id, {});
		// Clear settings back to undefined via external write or verify further:
		const callerMsgs = [{ role: "user", content: "first", timestamp: 1 }] as never[];
		chatStore.saveMessages(chats[2]!.id, callerMsgs);
		// Mutating caller-owned array after saveMessages must not corrupt cache.
		callerMsgs.push({ role: "user", content: "mutated-after-save", timestamp: 2 } as never);
		const fetched = chatStore.getChat(chats[2]!.id)!;
		assert.equal(counter.count(), 0);
		assert.equal(fetched.messages.length, 1);

		// Mutating returned record must not corrupt cached entry.
		fetched.messages.push({ role: "user", content: "mutated-after-get", timestamp: 3 } as never);
		fetched.settings = { model: { provider: "mutated", id: "mutated" } };
		fetched.title = "MUTATED";
		const fetchedAgain = chatStore.getChat(chats[2]!.id)!;
		assert.equal(fetchedAgain.messages.length, 1);
		assert.deepEqual(fetchedAgain.settings, {});
		assert.equal(fetchedAgain.title, "Chat 2");

		// External write & unlink are detected via statSync.
		const targetFile = path.join(PATHS.chats, `${chats[2]!.id}.json`);
		const diskRecord = JSON.parse(fs.readFileSync(targetFile, "utf-8")) as Record<string, unknown>;
		counter.reset();
		fs.writeFileSync(targetFile, JSON.stringify({ ...diskRecord, title: "Disk Title Change" }), "utf-8");
		assert.equal(chatStore.getChat(chats[2]!.id)?.title, "Disk Title Change");
		assert.equal(counter.count(), 1);

		fs.unlinkSync(targetFile);
		assert.equal(chatStore.getChat(chats[2]!.id), null);
	});

	it("graphCosts() skips listChats() and reads from cached getChat()", (t) => {
		const c1 = chatStore.createChat("Cost chat");
		chatStore.appendExtractionUsage(c1.id, {
			startedAt: 1000,
			at: "2026-10-01T00:00:00.000Z",
			durationMs: 500,
			stages: {
				extractor: { model: "openrouter:z-ai/glm-5.3-flash", steps: [{ inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }] },
				auditor: { model: "openrouter:z-ai/glm-5.3-flash", steps: [{ inputTokens: 200, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }] },
			},
		});

		const listChatsMock = t.mock.method(chatStore, "listChats");
		const counter = countReadsIn(t, PATHS.chats);

		const summary = graphCosts();
		assert.equal(listChatsMock.mock.callCount(), 0, "graphCosts does not call listChats()");
		assert.equal(counter.count(), 0, "graphCosts reads cached ChatRecord from getChat()");
		assert.equal(summary.runs.length, 1);
		assert.equal(summary.runs[0]?.title, "Cost chat");
	});
});

describe("JobStore statSync cache, listRunningJobs(), and activityFeed()", () => {
	beforeEach(() => {
		clearDir(PATHS.chats);
		clearDir(JOBS_DIR);
	});

	it("caches jobs write-through, detects external write/unlink, and isolates mutations", (t) => {
		const job = jobStore.createJob({ kind: "research", chatId: "chat_j1", toolCallId: "tc_1" });
		const counter = countReadsIn(t, JOBS_DIR);

		const fetched = jobStore.getJob(job.id)!;
		assert.equal(counter.count(), 0);
		assert.equal(fetched.status, "running");

		// Mutation isolation on returned job.
		fetched.activity = "MUTATED";
		assert.equal(jobStore.getJob(job.id)?.activity, "starting");

		// Write-through on updateJob.
		jobStore.updateJob(job.id, { activity: "searching", delivery: { kind: "result", status: "pending" } });
		assert.equal(counter.count(), 0);
		const updated = jobStore.getJob(job.id)!;
		assert.equal(updated.activity, "searching");
		updated.delivery!.status = "delivered";
		assert.equal(jobStore.getJob(job.id)?.delivery?.status, "pending");

		// External fs.writeFileSync detected via statSync.
		const file = path.join(JOBS_DIR, `${job.id}.json`);
		const onDisk = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
		counter.reset();
		fs.writeFileSync(file, JSON.stringify({ ...onDisk, activity: "external edit", status: "done" }), "utf-8");
		const refreshed = jobStore.getJob(job.id)!;
		assert.equal(counter.count(), 1);
		assert.equal(refreshed.activity, "external edit");
		assert.equal(refreshed.status, "done");

		// Second read uses cache.
		counter.reset();
		assert.equal(jobStore.getJob(job.id)?.activity, "external edit");
		assert.equal(counter.count(), 0);

		// External unlinkSync detected.
		fs.unlinkSync(file);
		assert.equal(jobStore.getJob(job.id), null);
	});

	it("listRunningJobs() and activityFeed() serve the shared jobs index without scanning per chat", (t) => {
		const c1 = chatStore.createChat("Chat One");
		const c2 = chatStore.createChat("Chat Two");
		const c3 = chatStore.createChat("Chat Three");

		const j1 = jobStore.createJob({ kind: "research", chatId: c1.id, toolCallId: "tc1" });
		const j2 = jobStore.createJob({ kind: "demo", chatId: c2.id, toolCallId: "tc2" });
		const jDone = jobStore.createJob({ kind: "visual", chatId: c3.id, toolCallId: "tc3" });
		jobStore.updateJob(jDone.id, { status: "done" });
		jobStore.updateJob(j2.id, { activity: "step 2", updatedAt: new Date(Date.now() + 20).toISOString() });

		let jobDirScans = 0;
		const origReaddir = fs.readdirSync;
		t.mock.method(fs, "readdirSync", ((dir: fs.PathLike, ...rest: unknown[]) => {
			if (String(dir) === JOBS_DIR) jobDirScans++;
			return Reflect.apply(origReaddir, fs, [dir, ...rest]);
		}) as typeof fs.readdirSync);
		const listJobsMock = t.mock.method(jobStore, "listJobs");
		const counter = countReadsIn(t, JOBS_DIR);

		const running = listRunningJobs();
		assert.equal(jobDirScans, 1, "the first listing builds the index with one directory scan");
		assert.equal(counter.count(), 0, "cached jobs need zero disk reads");
		assert.deepEqual(running.map((j) => j.id).sort(), [j1.id, j2.id].sort());

		jobDirScans = 0;
		const feed = activityFeed();
		assert.equal(jobDirScans, 0, "activityFeed reuses the warm index — no directory scan");
		assert.equal(listJobsMock.mock.callCount(), 0, "activityFeed does not call listJobs per chat");
		assert.equal(counter.count(), 0);
		assert.deepEqual(feed.jobs.map((j) => j.id), [j1.id, j2.id]);
		assert.equal(feed.jobs[0]?.title, "Chat One");
		assert.equal(feed.jobs[1]?.title, "Chat Two");
	});
});

describe("SettingsStore statSync cache", () => {
	beforeEach(() => {
		fs.rmSync(SETTINGS_FILE, { force: true });
	});

	it("caches write-through, detects external write/unlink, and isolates nested mutations", (t) => {
		assert.equal(readSettings(), null);
		assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });

		const counter = countReadsIn(t, SETTINGS_FILE);
		writeSettings({
			version: 1,
			appearance: { theme: "catppuccin-latte" },
			agent: { fileAccess: { restricted: true, folders: [TMP_DATA] } },
		});

		// Write-through serves both readSettings and readFileAccessSettings without reading disk.
		const s1 = readSettings()!;
		const fa1 = readFileAccessSettings();
		assert.equal(counter.count(), 0);
		assert.equal(s1.appearance?.theme, "catppuccin-latte");
		assert.deepEqual(fa1, { ok: true, settings: { restricted: true, folders: [TMP_DATA] } });

		// Mutation isolation on nested fields.
		s1.appearance!.theme = "default";
		s1.agent!.fileAccess!.folders.push("/mutated");
		if (fa1.ok) fa1.settings.folders.push("/mutated");

		const s2 = readSettings()!;
		const fa2 = readFileAccessSettings();
		assert.equal(counter.count(), 0);
		assert.equal(s2.appearance?.theme, "catppuccin-latte");
		assert.deepEqual(s2.agent?.fileAccess?.folders, [TMP_DATA]);
		assert.deepEqual(fa2, { ok: true, settings: { restricted: true, folders: [TMP_DATA] } });

		// External fs.writeFileSync detected via statSync.
		counter.reset();
		fs.writeFileSync(
			SETTINGS_FILE,
			JSON.stringify({
				version: 1,
				appearance: { theme: "catppuccin-mocha" },
				agent: { fileAccess: { restricted: false, folders: [] } },
			}),
			"utf-8",
		);
		assert.equal(readSettings()?.appearance?.theme, "catppuccin-mocha");
		assert.equal(counter.count(), 1);
		assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });
		assert.equal(counter.count(), 1, "fileAccess reuses cache populated by readSettings");

		// External fs.unlinkSync invalidates cache cleanly.
		fs.unlinkSync(SETTINGS_FILE);
		assert.equal(readSettings(), null);
		assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });
	});
});
