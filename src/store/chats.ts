/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore, ChatWriteOptions } from "../core/ports.ts";
import { sameAntigravityResume, validAntigravityResume, type AntigravityResumeReference, type StoredChatRecord, type StoredSideChatThread } from "../core/antigravity-resume.ts";
import type {
	AttachmentRecord,
	ChatRecord,
	ChatSettings,
	ChatSummary,
	ExtractionRunUsage,
	ImageSnapshot,
	PlanTree,
	PracticeSessionMeta,
	SideChatThread,
	TurnUsage,
} from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import type { ChatHighlight } from "../core/highlights.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

const MAX_CHAT_RECORD_LRU = 96;

interface ChatSummaryCacheEntry {
	mtimeMs: number;
	size: number;
	summary: ChatSummary;
	/** Server-only retained projection (Part 3.1-costs): the record's
	 *  extraction-usage log, captured at projection time for
	 *  listChatCostInputs. Always the array from the CLONED cached record
	 *  (writeChat's diskRecord / listChats' LRU-or-disk record) — never
	 *  mutated in place (appends replace it on a fresh getChat clone), so
	 *  holding the reference is safe. Never serialized into summaries. */
	extractions?: ExtractionRunUsage[];
}

interface StoredChatWithSideResume extends StoredChatRecord { sideChats?: StoredSideChatThread[] }
const publicSide = ({ antigravityResume: _native, ...thread }: StoredSideChatThread): SideChatThread => thread;
function publicChat(record: StoredChatWithSideResume): StoredChatRecord {
	return { ...record, ...(record.sideChats ? { sideChats: record.sideChats.map(publicSide) } : {}) };
}

function isJsonObject(value: unknown): value is object {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface ChatRecordCacheEntry {
	mtimeMs: number;
	size: number;
	record: StoredChatWithSideResume;
}

interface ChatListCacheState {
	version: number;
	cached: { version: number; dir: string; dirMtimeMs: number; sorted: ChatSummary[] } | null;
}

type LhChatCacheGlobal = {
	__lhChatSummaryCacheByDir?: Map<string, Map<string, ChatSummaryCacheEntry>>;
	__lhChatRecordLruByDir?: Map<string, Map<string, ChatRecordCacheEntry>>;
	__lhChatListCacheByDir?: Map<string, ChatListCacheState>;
};

function summaryCacheFor(dir: string): Map<string, ChatSummaryCacheEntry> {
	const g = globalThis as typeof globalThis & LhChatCacheGlobal;
	const byDir = (g.__lhChatSummaryCacheByDir ??= new Map());
	let map = byDir.get(dir);
	if (!map) {
		map = new Map();
		byDir.set(dir, map);
	}
	return map;
}

function recordLruFor(dir: string): Map<string, ChatRecordCacheEntry> {
	const g = globalThis as typeof globalThis & LhChatCacheGlobal;
	const byDir = (g.__lhChatRecordLruByDir ??= new Map());
	let lru = byDir.get(dir);
	if (!lru) {
		lru = new Map();
		byDir.set(dir, lru);
	}
	return lru;
}

function setLruEntry(lru: Map<string, ChatRecordCacheEntry>, id: string, entry: ChatRecordCacheEntry): void {
	if (lru.has(id)) {
		lru.delete(id);
	} else if (lru.size >= MAX_CHAT_RECORD_LRU) {
		const oldest = lru.keys().next().value;
		if (oldest !== undefined) lru.delete(oldest);
	}
	lru.set(id, entry);
}

function invalidateChatCache(dir: string, id: string): void {
	summaryCacheFor(dir).delete(id);
	recordLruFor(dir).delete(id);
}

// ─── Chat-list version cache (Part 4.4) ─────────────────────────────────────
// listChats() is called by many read surfaces per request burst; its cold
// path (readdir + one stat per chat file) is pure overhead when nothing
// changed. Every in-process write bumps `chatListVersion` (writeChat /
// deleteChat below), and the chats DIRECTORY's mtime moves on any file
// add/remove/rename — so a matching (version, dir, dirMtimeMs) triple
// proves the cached sorted list is still exact and can be served without
// touching a single chat file. Accepted trade (by design): an external
// IN-PLACE truncate edit of an existing record moves neither signal and is
// only picked up at the next in-process write or directory change; every
// store write path (the only writers in the app) bumps the version.
function listCacheFor(dir: string): ChatListCacheState {
	const g = globalThis as typeof globalThis & LhChatCacheGlobal;
	const byDir = (g.__lhChatListCacheByDir ??= new Map());
	let state = byDir.get(dir);
	if (!state) {
		state = { version: 0, cached: null };
		byDir.set(dir, state);
	}
	return state;
}

function chatsDirMtimeMs(dir: string): number | null {
	try {
		return fs.statSync(/* turbopackIgnore: true */ dir).mtimeMs;
	} catch {
		return null;
	}
}

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

function readChatFromDisk(id: string, file: string): StoredChatWithSideResume | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8"));
	} catch {
		return null;
	}
	if (!isJsonObject(parsed)) {
		console.error(`[chat ${id}] expected a JSON object — refusing to read it`);
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = "version" in parsed ? parsed.version : undefined;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	const record = parsed as StoredChatWithSideResume;
	// Refuse malformed side threads before reading resume refs or letting a
	// read-modify-write silently persist a damaged record.
	const { sideChats } = record;
	if (sideChats !== undefined && (!Array.isArray(sideChats) || !sideChats.every(thread =>
		isJsonObject(thread) && Array.isArray(thread.messages) && thread.messages.every(isJsonObject)
	))) {
		console.error(`[chat ${id}] malformed sideChats: expected thread objects with arrays of message objects — refusing to read it`);
		return null;
	}
	if (!validAntigravityResume(record.antigravityResume, record.messages?.length ?? 0)) delete record.antigravityResume;
	for (const thread of record.sideChats ?? []) if (!validAntigravityResume(thread.antigravityResume, thread.messages?.length ?? 0)) delete thread.antigravityResume;
	return record;
}

function projectChatSummary(
	record: StoredChatWithSideResume,
	projectMessages?: (record: StoredChatRecord) => readonly LhMessage[],
): ChatSummary | null {
	const { messages, tree, turns, extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, notes: _notes, attachments: _attachments, antigravityResume: _antigravityResume, ...summary } = record;
	// Per-record isolation (Wave B): a record whose messages fail the
	// projection (e.g. pre-Wave-B UIMessage-format scratch — the
	// zero-back-compat wipe makes these "corrupt") must not blank the
	// whole sidebar — same isolation getChat's per-file catch gives.
	try {
		const projected = projectMessages ? projectMessages(publicChat(record)) : messages;
		return structuredClone({
			// turns and extractions stay out of the list payload (list =
			// summaries; usage aggregates ride the full record, the picker
			// never needs them).
			...summary,
			// Normalized kind: absent record field reads as teach.
			kind: summary.kind ?? "teach",
			messageCount: messages.length,
			// Record-derived status for the session picker: phase from the
			// transcript's explicit events (probe_done concluded / verdict
			// accepted — docs/archive/probe-teach-split.md §4), pending question
			// from the native dangling-call scan. Wave D: both folds read
			// the NATIVE record (core/phases.ts phaseAt3Lh +
			// native-messages.ts danglingQuestionOf). Liveness (busy) is
			// NOT record-derived — the API route merges it (ChatListItem).
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(projected) !== null,
			// Practice: a posed problem with no conclude (the sidebar's
			// "Problem waiting"); false on teaching sessions, which
			// have no problem tool.
			pendingProblem: activeProblemOf(projected) !== null,
		});
	} catch (err) {
		console.error(`[chat ${summary.id}] summary projection failed:`, err);
		return null;
	}
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  saveMessagesWithUsage, appendTurnUsage, appendExtractionUsage,
 *  saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(
	title: string,
	kind?: "practice",
	opts?: { practice?: PracticeSessionMeta },
): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT
		// (absence reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind } : {}),
		...(kind === "practice" && opts?.practice ? { practice: opts.practice } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: StoredChatWithSideResume, opts?: { resummarize?: boolean; requireAtomic?: boolean }): void {
	const resummarize = opts?.resummarize ?? true;
	const file = chatFile(record.id);
	const dir = PATHS.chats;
	// Clone BEFORE stringify (Part 2.1): the cache holds this clone and disk
	// gets the stringified versioned record — identical bytes to the old
	// stringify-then-JSON.parse(json) round-trip, without re-parsing what
	// we just serialized. One semantic difference, deliberately accepted:
	// undefined-valued properties are RETAINED in the cached clone (disk
	// still strips them at stringify); every read treats them identically.
	const versioned: StoredChatWithSideResume = { ...record, version: CURRENT_CHAT_VERSION };
	const diskRecord = structuredClone(versioned);
	const json = JSON.stringify(versioned, null, "\t");
	// resummarize:false is ONLY for writes that touch turns/extractions
	// exclusively (appendTurnUsage / appendExtractionUsage): those fields
	// are stripped by the summary projection and updatedAt is untouched,
	// so the summary provably cannot change. Capture the pre-write stat:
	// a summary entry fresh against the pre-write file may be re-blessed
	// with the new stat (and refreshed retained extractions) instead of
	// re-projected; a stale or absent entry is dropped and rebuilt lazily
	// by listChats from the LRU clone below.
	let preWriteStat: { mtimeMs: number; size: number } | null = null;
	if (!resummarize) {
		try {
			const s = fs.statSync(/* turbopackIgnore: true */ file);
			preWriteStat = { mtimeMs: s.mtimeMs, size: s.size };
		} catch {
			preWriteStat = null;
		}
	}
	// Ordinary saves keep the Windows in-place fallback even if they carry a
	// resume reference forward. Native input, settlement and reference barriers do not.
	writeFileAtomicSync(file, json, { allowInPlaceFallback: !(opts?.requireAtomic === true) });
	listCacheFor(dir).version++;
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		setLruEntry(recordLruFor(dir), record.id, { mtimeMs: stat.mtimeMs, size: stat.size, record: diskRecord });
		const summaries = summaryCacheFor(dir);
		if (resummarize) {
			const summary = projectChatSummary(diskRecord);
			if (summary) summaries.set(record.id, { mtimeMs: stat.mtimeMs, size: stat.size, summary, extractions: diskRecord.extractions });
			else summaries.delete(record.id);
		} else {
			const existing = summaries.get(record.id);
			if (existing && preWriteStat && existing.mtimeMs === preWriteStat.mtimeMs && existing.size === preWriteStat.size) {
				summaries.set(record.id, { mtimeMs: stat.mtimeMs, size: stat.size, summary: existing.summary, extractions: diskRecord.extractions });
			} else {
				summaries.delete(record.id);
			}
		}
	} catch {
		invalidateChatCache(dir, record.id);
	}
}

function getStoredChat(id: string): StoredChatWithSideResume | null {
	const file = chatFile(id);
	const dir = PATHS.chats;
	const lru = recordLruFor(dir);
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
	const parsed = readChatFromDisk(id, file);
	if (!parsed) {
		lru.delete(id);
		return null;
	}
	setLruEntry(lru, id, { mtimeMs: stat.mtimeMs, size: stat.size, record: parsed });
	return structuredClone(parsed);
}

function getChat(id: string): StoredChatRecord | null {
	const record = getStoredChat(id);
	return record && publicChat(record);
}

function listChats(projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): ChatSummary[] {
	try {
		const dir = PATHS.chats;
		fs.mkdirSync(dir, { recursive: true });
		// Part 4.4 fast path: version + directory mtime unchanged ⇒ the
		// cached sorted list is still exact (when no custom projection is passed).
		const listState = listCacheFor(dir);
		const dirMtimeMs = chatsDirMtimeMs(dir);
		if (
			!projectMessages &&
			listState.cached && listState.cached.version === listState.version && listState.cached.dir === dir &&
			dirMtimeMs !== null && listState.cached.dirMtimeMs === dirMtimeMs
		) {
			return [...listState.cached.sorted];
		}
		const files = fs.readdirSync(/* turbopackIgnore: true */ dir).filter((f) => f.endsWith(".json"));
		const summaries = summaryCacheFor(dir);
		const lru = recordLruFor(dir);
		const present = new Set<string>();
		const out: ChatSummary[] = [];

		for (const f of files) {
			const id = f.slice(0, -5);
			const file = chatFile(id);
			present.add(id);
			let stat: fs.Stats;
			try {
				stat = fs.statSync(/* turbopackIgnore: true */ file);
			} catch {
				summaries.delete(id);
				lru.delete(id);
				continue;
			}
			if (!projectMessages) {
				const cached = summaries.get(id);
				if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
					out.push(cached.summary);
					continue;
				}
			}
			const lruCached = lru.get(id);
			const record =
				lruCached && lruCached.mtimeMs === stat.mtimeMs && lruCached.size === stat.size
					? lruCached.record
					: readChatFromDisk(id, file);
			if (!record) {
				if (!projectMessages) summaries.delete(id);
				continue;
			}
			if (typeof record.updatedAt !== "string") {
				console.error(`[chat ${id}] expected updatedAt to be a string — skipping summary`);
				if (!projectMessages) summaries.delete(id);
				continue;
			}
			const summary = projectChatSummary(record, projectMessages);
			if (!summary) {
				if (!projectMessages) summaries.delete(id);
				continue;
			}
			if (!projectMessages) {
				summaries.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, summary, extractions: record.extractions });
			}
			out.push(summary);
		}

		for (const id of summaries.keys()) {
			if (!present.has(id)) summaries.delete(id);
		}
		for (const id of lru.keys()) {
			if (!present.has(id)) lru.delete(id);
		}

		const sorted = out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		if (!projectMessages) {
			listState.cached = { version: listState.version, dir, dirMtimeMs: chatsDirMtimeMs(dir) ?? -1, sorted };
		}
		return [...sorted];
	} catch {
		return [];
	}
}

/** Part 3.1-costs (store half): the chat-front-door inputs of the graph
 *  cost fold — title + extraction-usage log per chat that has any — read
 *  from the summary cache's retained server-only `extractions` instead of
 *  one full-record read per chat. Byte-identical in effect to the old
 *  server/graph.ts graphCosts() chats fold: title ?? id, chats with empty
 *  or absent extractions skipped. Cold cache builds its entries by
 *  scanning the directory exactly as listChats does (the listChats() call
 *  below; on a warm version/dir-mtime hit those entries already exist). */
export function listChatCostInputs(): { title: string; extractions: ExtractionRunUsage[] }[] {
	listChats();
	const summaries = summaryCacheFor(PATHS.chats);
	const out: { title: string; extractions: ExtractionRunUsage[] }[] = [];
	for (const [id, entry] of summaries) {
		if (entry.extractions?.length) {
			out.push({ title: entry.summary.title ?? id, extractions: entry.extractions });
		}
	}
	return out;
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function invalidateResumeOnMessageChange(record: StoredChatWithSideResume, messages: LhMessage[]): void {
	// Invalidate a synchronized prefix on rewrite/truncation or compaction.
	// Ordinary write-ahead append keeps it eligible until runtime verifies
	// the actual projection and invalidates before mutating the native session.
	const count = record.antigravityResume?.messageCount;
	if (count !== undefined && (messages.length < count ||
		JSON.stringify(messages.slice(0, count)) !== JSON.stringify(record.messages.slice(0, count)) ||
		messages.slice(count).some(m => m.role === "custom" && m.customType === "compaction"))) {
		delete record.antigravityResume;
	}
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	const hasSideResume = record.sideChats?.some(thread => thread.antigravityResume) ?? false;
	if (hasSideResume && (messages.length < record.messages.length || JSON.stringify(messages.slice(0, record.messages.length)) !== JSON.stringify(record.messages) || messages.slice(record.messages.length).some(m => m.role === "custom" && m.customType === "compaction"))) {
		for (const thread of record.sideChats ?? []) delete thread.antigravityResume;
	}
}

function saveMessages(id: string, messages: LhMessage[], options?: ChatWriteOptions): void {
	saveMessagesWithUsage(id, messages, undefined, options);
}

/** Persist the message list AND (when given) one turn-usage entry in ONE
 *  read-modify-write (Part 2.1 — the turn-settle path used to pay two
 *  full-record writes: saveMessages here, appendTurnUsage after). The
 *  usage append reuses appendTurnUsage's idempotence rule verbatim (see
 *  appendTurnUsageToRecord); updatedAt bumps like saveMessages, so the
 *  summary IS re-projected (messages feed messageCount/phase/pending). */
function saveMessagesWithUsage(id: string, messages: LhMessage[], usage?: TurnUsage, options?: ChatWriteOptions): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	invalidateResumeOnMessageChange(record, messages);
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	if (usage) appendTurnUsageToRecord(record, usage);
	writeChat(record, { requireAtomic: options?.nativeSettlement === true });
}

/** Persist only a verified native reference, never a transcript or prompt.
 * Silent and not conversation activity. Invalidating is a synchronous write
 * barrier before the native runtime can mutate its session. */
function saveAntigravityResume(id: string, reference?: AntigravityResumeReference): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (reference) {
		if (!validAntigravityResume(reference, record.messages.length)) throw new Error("Invalid Antigravity resume reference");
		record.antigravityResume = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
	} else {
		if (!record.antigravityResume) return;
		delete record.antigravityResume;
	}
	// In particular, a Windows sharing violation must refuse native
	// mutation rather than proceed after a non-atomic in-place cache clear.
	writeChat(record, { resummarize: false, requireAtomic: true });
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** The turn-log append shared by appendTurnUsage and
 *  saveMessagesWithUsage — idempotent per turn id: each REQUEST carries
 *  its own id, so a replay of the same turn's persist appends once, while
 *  continuation turns (which share a response message id) each keep
 *  their usage. Mutates the caller's freshly-cloned record only. */
function appendTurnUsageToRecord(record: ChatRecord, entry: TurnUsage): void {
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
}

/** Append one usage entry to the record's turn log — see
 *  appendTurnUsageToRecord for the idempotence rule. Turns are excluded
 *  from the summary projection and updatedAt is untouched, so the write
 *  skips re-projection (resummarize: false — summary provably unchanged). */
function appendTurnUsage(id: string, entry: TurnUsage, options?: ChatWriteOptions): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	appendTurnUsageToRecord(record, entry);
	writeChat(record, { resummarize: false, requireAtomic: options?.nativeSettlement === true });
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. Extractions are excluded
 * from the summary projection and updatedAt is untouched, so the write
 * skips re-projection (resummarize: false); the retained cost entry is
 * refreshed from the new record inside writeChat. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record, { resummarize: false });
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Update Practice dials metadata without bumping updatedAt. */
function savePracticeMeta(id: string, practice: PracticeSessionMeta): boolean {
	const record = getStoredChat(id);
	if (!record) return false;
	record.practice = practice;
	writeChat(record);
	return true;
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.title = title.trim() || "Untitled session";
	writeChat(record);
	emit("chats-changed", {});
	return publicChat(record);
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	const file = chatFile(id);
	try {
		fs.unlinkSync(file);
		removeLeftoverTemps(file);
		listCacheFor(PATHS.chats).version++;
		invalidateChatCache(PATHS.chats, id);
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		invalidateChatCache(PATHS.chats, id);
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Append attachment records — the files are already on disk (store/
 *  attachments.ts). Not conversation activity: updatedAt stays put. */
function addAttachments(id: string, attachments: AttachmentRecord[]): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.attachments = [...(record.attachments ?? []), ...attachments];
	writeChat(record);
}

/** Detach (soft-remove) or restore one attachment record; idempotent —
 *  detaching twice keeps the first time. Null (no write) when the id isn't
 *  on the chat. Not conversation activity: updatedAt stays put. */
function setAttachmentDetached(id: string, attachmentId: string, detached: boolean): AttachmentRecord | null {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	const attachments = record.attachments ?? [];
	const index = attachments.findIndex((a) => a.id === attachmentId);
	if (index === -1) return null;
	const current = attachments[index]!;
	let updated: AttachmentRecord;
	if (detached) {
		updated = current.detachedAt ? current : { ...current, detachedAt: new Date().toISOString() };
	} else {
		const { detachedAt: _detachedAt, ...rest } = current;
		updated = rest;
	}
	record.attachments = attachments.map((a, i) => (i === index ? updated : a));
	writeChat(record);
	return updated;
}

/** Every attachment blob some chat record names — the sweep's live set.
 *  Reads the raw JSON, NOT getChat/listChats: a record this build refuses
 *  (newer schema) or can't project still holds its files. */
function referencedAttachmentFiles(): Set<string> {
	const files = new Set<string>();
	let names: string[] = [];
	try {
		names = fs.readdirSync(PATHS.chats).filter((f) => f.endsWith(".json"));
	} catch {
		return files;
	}
	for (const name of names) {
		try {
			const record = JSON.parse(fs.readFileSync(path.join(PATHS.chats, name), "utf-8")) as { attachments?: Array<{ file?: unknown }> };
			for (const a of record.attachments ?? []) if (typeof a.file === "string") files.add(a.file);
		} catch {
			// Unreadable record: nothing to learn from it.
		}
	}
	return files;
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Save the session notes; blank text deletes the field. Like saveSettings,
 * no updatedAt bump and no event. False when the id is unknown. */
function saveNotes(id: string, text: string): boolean {
	const record = getStoredChat(id);
	if (!record) return false;
	if (text.trim()) record.notes = text;
	else delete record.notes;
	writeChat(record);
	return true;
}

/** Side-question threads: one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[], options?: ChatWriteOptions): SideChatThread[] | null {
	const record = getStoredChat(id);
	if (!record) return null;
	const previous = record.sideChats ?? [];
	const next = update(previous.map(thread => structuredClone(publicSide(thread)))).map(publicSide);
	const stored = next.map(thread => {
		const old = previous.find(entry => entry.id === thread.id);
		const ref = old?.antigravityResume;
		return ref && JSON.stringify(thread.anchor) === JSON.stringify(old!.anchor) && thread.createdAt === old!.createdAt && JSON.stringify(thread.messages.slice(0, ref.messageCount)) === JSON.stringify(old!.messages.slice(0, ref.messageCount))
			? { ...thread, antigravityResume: ref } : thread;
	});
	if (stored.length > 0) record.sideChats = stored;
	else delete record.sideChats;
	writeChat(record, { resummarize: false, requireAtomic: options?.nativeSettlement === true });
	return next;
}

function getSideAntigravityResume(id: string, threadId: string): AntigravityResumeReference | undefined {
	return getStoredChat(id)?.sideChats?.find(thread => thread.id === threadId)?.antigravityResume;
}

function saveSideAntigravityResume(id: string, thread: SideChatThread, expected: AntigravityResumeReference | undefined, reference?: AntigravityResumeReference, messages?: SideChatThread["messages"]): void {
	const record = getStoredChat(id);
	const stored = record?.sideChats?.find(entry => entry.id === thread.id);
	if (!record || !stored || stored.createdAt !== thread.createdAt || JSON.stringify(stored.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(stored.messages) !== JSON.stringify(thread.messages) || !sameAntigravityResume(stored.antigravityResume, expected)) throw new Error("Native side thread or reference changed or was removed");
	// Optional settlement replacement shares this exact compare-and-save
	// barrier with the private ref, without overwriting the live open flag.
	if (messages) stored.messages = messages;
	if (reference) {
		if (!validAntigravityResume(reference, stored.messages.length)) throw new Error("Invalid Antigravity resume reference");
		stored.antigravityResume = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
	} else delete stored.antigravityResume;
	writeChat(record, { resummarize: false, requireAtomic: true });
}

/** Persisted learner highlights: synchronous read-modify-write, like
 *  updateSideChats. Never bumps updatedAt. */
function updateHighlights(id: string, update: (highlights: ChatHighlight[]) => ChatHighlight[]): ChatHighlight[] | null {
	const record = getStoredChat(id);
	if (!record) return null;
	const next = update(record.highlights ?? []);
	if (next.length > 0) record.highlights = next;
	else delete record.highlights;
	writeChat(record);
	return next;
}

/** Rewind to a retained prefix: messages and tree land in ONE write, so a
 *  crash can never leave a tree that its own transcript does not imply. */
function rewindMessages(id: string, messages: LhMessage[], tree: PlanTree | undefined): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	invalidateResumeOnMessageChange(record, messages);
	record.messages = messages;
	if (tree) record.tree = tree;
	else delete record.tree;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	listChats,
	saveAntigravityResume,
	saveMessages,
	saveMessagesWithUsage,
	saveImageSnapshot,
	saveTree,
	rewindMessages,
	saveSettings,
	savePracticeMeta,
	renameChat,
	saveNotes,
	updateSideChats,
	getSideAntigravityResume,
	saveSideAntigravityResume,
	updateHighlights,
	deleteChat,
	addAttachments,
	setAttachmentDetached,
	referencedAttachmentFiles,
	appendTurnUsage,
	appendExtractionUsage,
};
