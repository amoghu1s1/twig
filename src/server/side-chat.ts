/**
 * SIDE QUESTIONS — the server half (inline side questions). A side answer
 * is NOT an application turn: it never claims turn liveness, never touches
 * `messages`, never steers, never extracts, never compacts. It may run
 * while a teaching turn runs, while a check is pending, while a problem is
 * active.
 *
 * Lifecycle of one ask:
 *   1. Resolve the session's model through the SAME gates as a turn
 *      (configured model, provider key) — before anything is
 *      saved, so a refusal leaves no orphan question.
 *   2. One synchronous section: re-read the record, resolve the thread
 *      (existing by id, or a NEW one at a validated teacher-prose anchor —
 *      a block may carry several), refuse a thread already answering,
 *      save the question, register the run.
 *   3. Stream the answer. The run is server-owned: a closed browser tab
 *      detaches the VIEW, never the run — the answer is saved when it
 *      finishes and announced on the event bus.
 *   4. Settle: append the answer (partial + `stopped` on stop, `error` on
 *      failure), log usage into the session's `turns` (the cost meter —
 *      the compaction precedent: an entry keyed to a non-transcript id;
 *      the context meter reads messages only), announce.
 *
 * The NDJSON wire (one JSON object per line):
 *   {"type":"thread","thread":…}  the saved question (first line)
 *   {"type":"text","text":"…"}    the FULL answer so far (replace, never append)
 *   {"type":"done","thread":…}    the settled thread
 *   {"type":"error","error":"…"}  the run could not start/settle
 */

import { createHash, randomUUID } from "node:crypto";
import { emit } from "../core/events.ts";
import type { ChatRecord, SideChatMessage, SideChatThread } from "../core/contracts.ts";
import type { ChatStore } from "../core/ports.ts";
import { newMessageId } from "../core/native-messages.ts";
import {
	anchorPointsAtProse,
	newSideQuestion,
	newSideThread,
	sideChatLessonDocument,
	sideChatModelTurns,
	sideThreadAwaitsAnswer,
	type SideAskInput,
} from "../core/side-chat.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../core/settings.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { composeSideChatInstructions, nativeSideLessonHandoff, sideNativeMessages, streamSideAnswer } from "../agent/side-chat.ts";
import { closeLiveAcpSession, commitLiveAcpSession, verifyAcpResumePrefix, type RunAcpBinary } from "../agent/antigravity/acp-agent.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";

export type SideStreamEvent =
	| { type: "thread"; thread: SideChatThread }
	| { type: "text"; text: string }
	| { type: "done"; thread: SideChatThread }
	| { type: "error"; error: string };

type SideEngine = PiEngine & { sideUsageAdmitted?: () => boolean };
type CachedSideEngine = SideEngine | "metadata-unavailable" | null;

export interface SideChatDeps {
	chatStore: ChatStore;
	/** The session's engine through the turn gates, or the refusal response. */
	engineFor: (record: ChatRecord) => Promise<SideEngine | Response>;
	/** Pure cached resolution for read projections; never probes a provider. */
	cachedEngineFor?: (record: ChatRecord) => CachedSideEngine;
	/** The side model's system prompt (composed fresh per ask). */
	instructions: () => string;
	/** Host-only offline transport fixture. */
	runAcp?: RunAcpBinary;
}

interface SideRun {
	controller: AbortController;
	text: string;
	listeners: Set<(event: SideStreamEvent) => void>;
	settled: Promise<void>;
	/** Stable id for the in-flight answer, shared with the settled message. */
	answerId: string;
	updatedAt: string;
	model?: string;
}

export interface SideChatService {
	/** The record's threads plus the ids currently answering. Null = unknown chat. */
	list(chatId: string): { threads: SideChatThread[]; answering: Record<string, string> } | null;
	/** Project a record's threads with any in-process unsaved native settlement notices. */
	projectThreads(record: ChatRecord): SideChatThread[];
	/** Pure snapshot, including current streamed text, for the plugin host's
	 *  main-request side-context boundary. */
	snapshot(chatId: string): SideChatThread[];
	/** Ask (or retry) — the NDJSON streaming response, or a JSON refusal. */
	ask(chatId: string, input: SideAskInput): Promise<Response>;
	/** Open/close a thread's window. */
	setOpen(chatId: string, threadId: string, open: boolean): SideChatThread | "unknown-chat" | "unknown-thread";
	/** Delete a thread (stops its answer first). */
	remove(chatId: string, threadId: string): "ok" | "unknown-chat" | "unknown-thread";
	/** Stop a running answer; false when nothing is running. */
	stop(chatId: string, threadId: string): boolean;
	/** Stop every running answer of a chat (session deletion). */
	stopAll(chatId: string): void;
	/** Test seam: resolves when the thread's run (if any) has settled. */
	settled(chatId: string, threadId: string): Promise<void>;
}

const runKey = (chatId: string, threadId: string) => `${chatId}\u0000${threadId}`;
const NATIVE_SIDE_SETTLEMENT_ERROR = "This Antigravity side answer is saved, but its native continuation is not synchronized.";
const nativeSideOwner = (chatId: string, thread: SideChatThread) => JSON.stringify(["side-thread", chatId, thread.id, thread.createdAt, thread.anchor]);
const sideSettlementOccurrence = (record: ChatRecord, thread: SideChatThread) => createHash("sha256")
	.update(JSON.stringify([record.createdAt, nativeSideOwner(record.id, thread), thread.messages])).digest("hex");
function withNativeSideSettlementError(thread: SideChatThread): SideChatThread {
	return { ...thread, messages: [...thread.messages.slice(0, -1), { ...thread.messages.at(-1)!, error: NATIVE_SIDE_SETTLEMENT_ERROR }] };
}

function cachedNativeSideEngine(record: ChatRecord): CachedSideEngine {
	const spec = resolveConversationSpec(record.settings, effectiveSettings().models.strong);
	if (spec?.provider !== ANTIGRAVITY_PROVIDER) return null;
	try { return piEngineForSpec(spec); }
	catch { return "metadata-unavailable"; }
}

export function createSideChatService(deps: SideChatDeps): SideChatService {
	const runs = new Map<string, SideRun>();
	const unsavedSettlementErrors = new Map<string, Map<string, string>>();
	const nativeNamespace = randomUUID();

	function announce(chatId: string): void {
		emit("side-chats-changed", { chatId });
	}

	function read(chatId: string): ChatRecord | null {
		const record = deps.chatStore.getChat(chatId);
		if (!record) unsavedSettlementErrors.delete(chatId);
		return record;
	}

	function clearSettlementError(chatId: string, threadId: string): void {
		const failures = unsavedSettlementErrors.get(chatId);
		if (failures?.delete(threadId) && !failures.size) unsavedSettlementErrors.delete(chatId);
	}

	function projectThreads(record: ChatRecord): SideChatThread[] {
		const threads = record.sideChats ?? [];
		const failures = unsavedSettlementErrors.get(record.id);
		if (!failures) return threads;
		const matched = new Set<string>();
		const projected = threads.map((thread) => {
			const occurrence = failures.get(thread.id);
			if (!occurrence || sideSettlementOccurrence(record, thread) !== occurrence) return thread;
			matched.add(thread.id);
			return withNativeSideSettlementError(thread);
		});
		for (const threadId of failures.keys()) if (!matched.has(threadId)) clearSettlementError(record.id, threadId);
		return projected;
	}

	function selectionStillCurrent(record: ChatRecord, engine: SideEngine): boolean {
		if (!deps.cachedEngineFor) return true;
		const selected = deps.cachedEngineFor(record);
		return !!selected && selected !== "metadata-unavailable" && selected.model.provider === ANTIGRAVITY_PROVIDER && selected.model.id === engine.model.id && selected.level === engine.level;
	}

	function saveNativeSideSettlementError(chatId: string, thread: SideChatThread, unavailable: SideChatThread): boolean {
		try {
			deps.chatStore.saveSideAntigravityResume(chatId, thread, deps.chatStore.getSideAntigravityResume(chatId, thread.id), undefined, unavailable.messages);
			return true;
		} catch (error) {
			console.error(`[chat ${chatId}] could not save native side continuation error`, error);
			return false;
		}
	}

	function list(chatId: string) {
		const record = read(chatId);
		if (!record) return null;
		const answering: Record<string, string> = {};
		for (const thread of record.sideChats ?? []) {
			const run = runs.get(runKey(chatId, thread.id));
			if (run) answering[thread.id] = run.text;
		}
		return { threads: projectThreads(record), answering };
	}

	function snapshot(chatId: string): SideChatThread[] {
		return (deps.chatStore.getChat(chatId)?.sideChats ?? []).map((thread) => {
			const run = runs.get(runKey(chatId, thread.id));
			const messages = run ? [...thread.messages, {
				id: run.answerId, role: "assistant" as const, text: run.text, at: run.updatedAt, model: run.model, pending: true,
			}] : [...thread.messages];
			return { ...thread, messages };
		});
	}

	async function ask(chatId: string, input: SideAskInput): Promise<Response> {
		const initial = deps.chatStore.getChat(chatId);
		if (!initial) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const engineOrRefusal = await deps.engineFor(initial);
		if (engineOrRefusal instanceof Response) return engineOrRefusal;
		const engine = engineOrRefusal;

		// THE SYNCHRONOUS SECTION — no awaits until the run is registered.
		const record = deps.chatStore.getChat(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const threads = record.sideChats ?? [];
		let target: SideChatThread | undefined;
		if (input.threadId !== undefined) {
			target = threads.find((t) => t.id === input.threadId);
			if (!target) return Response.json({ error: "Unknown side thread" }, { status: 404 });
		} else if (input.anchor) {
			if (!anchorPointsAtProse(record.messages, input.anchor)) {
				return Response.json({ error: "The anchor does not point at settled teacher prose in this session" }, { status: 400 });
			}
			// Every first question at an anchor is its own thread (window) —
			// a block may carry several.
			target = newSideThread(input.anchor);
		}
		if (!target) return Response.json({ error: "either threadId or anchor is required" }, { status: 400 });
		const key = runKey(chatId, target.id);
		if (runs.has(key)) return Response.json({ error: "This side question is still being answered" }, { status: 409 });

		const publicTarget = projectThreads(record).find((entry) => entry.id === target.id) ?? target;
		let thread: SideChatThread;
		let modelThread: SideChatThread;
		if (input.retry) {
			// Retry re-answers the last question: drop a failed answer, keep
			// the question. Anything else has nothing to retry.
			const last = publicTarget.messages.at(-1);
			const failed = last?.role === "assistant" && last.error !== undefined;
			if (!failed && !sideThreadAwaitsAnswer(target)) {
				return Response.json({ error: "Nothing to retry in this side thread" }, { status: 409 });
			}
			if (failed && publicTarget !== target) {
				if (!saveNativeSideSettlementError(chatId, target, publicTarget)) {
					return Response.json({ error: "Could not save the previous side answer's failure. Try again when storage is available." }, { status: 503 });
				}
				clearSettlementError(chatId, target.id);
			}
			thread = { ...publicTarget, open: true, messages: failed ? publicTarget.messages.slice(0, -1) : publicTarget.messages };
			modelThread = thread;
		} else {
			thread = { ...target, open: true, messages: [...target.messages, newSideQuestion(input.text, input.quotes)] };
			modelThread = thread;
		}
		const native = engine.model.provider === ANTIGRAVITY_PROVIDER;
		const writeOptions = native ? { nativeSettlement: true } : undefined;
		const reference = native ? deps.chatStore.getSideAntigravityResume(chatId, thread.id) : undefined;
		const inputStart = thread.messages.findLastIndex((message) => message.role === "user");
		if (native && inputStart < 0) return Response.json({ error: "No side question to answer" }, { status: 409 });
		const stored = deps.chatStore.updateSideChats(chatId, (current) =>
			current.some((t) => t.id === thread.id) ? current.map((t) => (t.id === thread.id ? thread : t)) : [...current, thread],
			writeOptions,
		);
		if (!stored) return Response.json({ error: "Unknown chat" }, { status: 404 });
		clearSettlementError(chatId, thread.id);

		const nativeKey = JSON.stringify(["side-thread", nativeNamespace, chatId, thread.id]);
		const nativeOwner = nativeSideOwner(chatId, thread);
		const controller = new AbortController();
		const listeners = new Set<(event: SideStreamEvent) => void>();
		const run: SideRun = { controller, text: "", listeners, settled: Promise.resolve(), answerId: newMessageId(), updatedAt: new Date().toISOString() };
		runs.set(key, run);
		const broadcast = (event: SideStreamEvent) => {
			for (const listener of [...listeners]) {
				try {
					listener(event);
				} catch {
					/* a detached view never breaks the run */
				}
			}
		};
		announce(chatId);

		const modelId = `${engine.model.provider}:${engine.model.id}`;
		run.model = modelId;
		const turns = native ? [] : sideChatModelTurns(modelThread, sideChatLessonDocument(projectNativePoseMessages(record)));
		run.settled = (async () => {
			let settledThread: SideChatThread | undefined;
			let nativePublished = false;
			try {
				const result = await streamSideAnswer({
					engine,
					instructions: deps.instructions(),
					turns,
					// The side thread is its own conversation: keep one stable
					// identity across its questions and retries. OpenCode Go (and
					// Zen) REQUIRE it for the x-opencode-session routing header.
					sessionId: thread.id,
					chatId,
					runId: run.answerId,
					runAcp: deps.runAcp,
					...(native ? {
						nativeThread: {
							messages: thread.messages,
							answerId: run.answerId,
							options: {
								chatId: nativeKey,
								resumeOwner: nativeOwner,
								resume: reference,
								invalidateResume: () => deps.chatStore.saveSideAntigravityResume(chatId, thread, reference),
								historyHandoff: { inputStart },
								sidePromptContext: { freshLesson: () => nativeSideLessonHandoff(projectNativePoseMessages(record), thread, inputStart === 0) },
							},
							prepare: async () => {
								const current = deps.chatStore.getChat(chatId);
								if (!current) throw new Error("The session is gone.");
								const selected = await deps.engineFor(current);
								if (selected instanceof Response || selected.model.provider !== engine.model.provider || selected.model.id !== engine.model.id || selected.level !== engine.level) {
									throw new Error("Native side model selection changed before dispatch");
								}
							},
						},
					} : {}),
					signal: controller.signal,
					onText: (text) => {
						run.text = text;
						run.updatedAt = new Date().toISOString();
						broadcast({ type: "text", text });
					},
				});
				const at = result.nativeAnswerAt ?? new Date().toISOString();
				const answer: SideChatMessage = {
					id: run.answerId,
					role: "assistant",
					text: result.text,
					at,
					model: modelId,
					...(result.outcome === "aborted" ? { stopped: true } : {}),
					...(result.outcome === "error" ? { error: result.errorMessage ?? "The model call failed." } : {}),
				};
				deps.chatStore.updateSideChats(chatId, (current) =>
					current.map((t) => {
						if (t.id !== thread.id || (native && (t.createdAt !== thread.createdAt || JSON.stringify(t.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(t.messages) !== JSON.stringify(thread.messages)))) return t;
						settledThread = { ...t, messages: [...t.messages, answer] };
						return settledThread;
					}),
					writeOptions,
				);
				if (result.usage && usageWasAdmitted(result.usage) && engine.sideUsageAdmitted?.() !== false) {
					try {
						deps.chatStore.appendTurnUsage(chatId, {
							id: run.answerId,
							messageId: answer.id,
							at,
							model: modelId,
							steps: [
								{
									inputTokens: result.usage.input,
									outputTokens: result.usage.output,
									cacheReadTokens: result.usage.cacheRead,
									cacheWriteTokens: result.usage.cacheWrite,
									cacheWrite1hTokens: result.usage.cacheWrite1h ?? 0,
									reasoningTokens: result.usage.reasoning ?? 0,
								},
							],
						}, writeOptions);
					} catch {
						/* the session was deleted mid-answer — nothing to bill against */
					}
				}
				if (native && settledThread && result.outcome === "done") {
					const current = deps.chatStore.getChat(chatId);
					const unchanged = current && selectionStillCurrent(current, engine) && current.createdAt === record.createdAt && JSON.stringify(current.settings) === JSON.stringify(record.settings) && JSON.stringify(current.messages.slice(0, record.messages.length)) === JSON.stringify(record.messages) && !current.messages.slice(record.messages.length).some((message) => message.role === "custom" && message.customType === "compaction");
					try {
						const synchronized = unchanged ? commitLiveAcpSession(nativeKey, sideNativeMessages(settledThread.messages, engine)) : undefined;
						if (synchronized) {
							deps.chatStore.saveSideAntigravityResume(chatId, settledThread, undefined, synchronized);
							const saved = deps.chatStore.getSideAntigravityResume(chatId, settledThread.id);
							nativePublished = verifyAcpResumePrefix({ owner: nativeOwner, reference: saved, messages: sideNativeMessages(settledThread.messages, engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" });
						}
					} catch (error) {
						console.error(`[chat ${chatId}] could not publish native side reference`, error);
					}
				}
			} catch (err) {
				console.error(`[chat ${chatId}] side answer failed to settle:`, err);
				broadcast({ type: "error", error: "The side answer could not be saved." });
			} finally {
				if (native) await closeLiveAcpSession(nativeKey);
				runs.delete(key);
				const finalParent = native ? read(chatId) : null;
				const current = finalParent?.sideChats?.find((entry) => entry.id === thread.id);
				const actualLast = current?.messages.at(-1);
				let terminal = !native ? settledThread : undefined;
				if (finalParent && finalParent.createdAt === record.createdAt && settledThread && current && nativeSideOwner(chatId, current) === nativeOwner && actualLast?.id === run.answerId && JSON.stringify(current.messages) === JSON.stringify(settledThread.messages)) {
					terminal = current;
					if (actualLast.error === undefined && !actualLast.stopped && (!nativePublished || !selectionStillCurrent(finalParent, engine) || !verifyAcpResumePrefix({ owner: nativeOwner, reference: deps.chatStore.getSideAntigravityResume(chatId, current.id), messages: sideNativeMessages(current.messages, engine), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" }))) {
						terminal = withNativeSideSettlementError(current);
						if (!saveNativeSideSettlementError(chatId, current, terminal)) {
							const failures = unsavedSettlementErrors.get(chatId) ?? new Map<string, string>();
							failures.set(current.id, sideSettlementOccurrence(finalParent, current));
							unsavedSettlementErrors.set(chatId, failures);
						}
					}
				}
				announce(chatId);
				// The cost meter lives on the record (turns); idle views refetch.
				emit("record-changed", { chatId });
				if (terminal) broadcast({ type: "done", thread: terminal });
				else if (native) broadcast({ type: "error", error: "The side conversation changed or was removed." });
				listeners.clear();
			}
		})();

		const encoder = new TextEncoder();
		let detach: (() => void) | undefined;
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				let closed = false;
				const write = (event: SideStreamEvent) => {
					try {
						stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
					} catch {
						/* the view went away */
					}
				};
				const close = () => {
					if (closed) return;
					closed = true;
					try {
						stream.close();
					} catch {
						/* already closed */
					}
				};
				const listener = (event: SideStreamEvent) => {
					if (closed) return;
					write(event);
					if (event.type === "done" || event.type === "error") {
						listeners.delete(listener);
						close();
					}
				};
				write({ type: "thread", thread });
				listeners.add(listener);
				detach = () => {
					closed = true;
					listeners.delete(listener);
				};
				// Backstop: a settle that broadcast no terminal (the thread was
				// deleted mid-answer) still ends this view, with stored truth.
				void run.settled.then(() => {
					if (closed) return;
					const latest = deps.chatStore.getChat(chatId)?.sideChats?.find((t) => t.id === thread.id);
					write(latest ? { type: "done", thread: latest } : { type: "error", error: "The side thread is gone." });
					close();
				});
			},
			cancel() {
				// Closing the view detaches it; the answer keeps running and saves.
				detach?.();
			},
		});
		return new Response(body, {
			headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" },
		});
	}

	function setOpen(chatId: string, threadId: string, open: boolean) {
		let found: SideChatThread | undefined;
		const stored = deps.chatStore.updateSideChats(chatId, (current) =>
			current.map((t) => {
				if (t.id !== threadId) return t;
				found = { ...t, open };
				return found;
			}),
		);
		if (!stored) {
			unsavedSettlementErrors.delete(chatId);
			return "unknown-chat" as const;
		}
		if (!found) {
			clearSettlementError(chatId, threadId);
			return "unknown-thread" as const;
		}
		const record = unsavedSettlementErrors.has(chatId) ? read(chatId) : null;
		announce(chatId);
		return (record && projectThreads(record).find((thread) => thread.id === threadId)) ?? found;
	}

	function remove(chatId: string, threadId: string) {
		runs.get(runKey(chatId, threadId))?.controller.abort();
		let existed = false;
		const stored = deps.chatStore.updateSideChats(chatId, (current) => {
			existed = current.some((t) => t.id === threadId);
			return current.filter((t) => t.id !== threadId);
		});
		if (!stored) return "unknown-chat" as const;
		if (!existed) return "unknown-thread" as const;
		announce(chatId);
		return "ok" as const;
	}

	function stop(chatId: string, threadId: string): boolean {
		const run = runs.get(runKey(chatId, threadId));
		if (!run) return false;
		run.controller.abort();
		return true;
	}

	function stopAll(chatId: string): void {
		unsavedSettlementErrors.delete(chatId);
		const prefix = `${chatId}\u0000`;
		for (const [key, run] of runs) if (key.startsWith(prefix)) run.controller.abort();
	}

	function settled(chatId: string, threadId: string): Promise<void> {
		return runs.get(runKey(chatId, threadId))?.settled ?? Promise.resolve();
	}

	return { list, projectThreads, snapshot, ask, setOpen, remove, stop, stopAll, settled };
}

/** The teaching prober slot's retention policy, read fresh per call. */
function strongRetention() {
	return stores.settingsStore.readSettings()?.models?.strong?.cacheRetention;
}

/** The production engine resolution: the turn's own gate sequence for the
 *  conversation chain (chat override → strong slot), as a FOREGROUND call. */
async function productionEngineFor(record: ChatRecord): Promise<SideEngine | Response> {
	const effective = effectiveSettings();
	const conversation = resolveConversationSpec(record.settings, effective.models.strong);
	if (!conversation) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (isSubscriptionProvider(conversation.provider) || conversation.provider === ANTIGRAVITY_PROVIDER) await refreshConnectionCatalog(conversation.provider);
	if (!providerKeyPresent(conversation.provider)) {
		return Response.json(providerKeyMissingEnvelope(conversation.provider, ["strong"]), { status: 503 });
	}
	try {
		let denied = false;
		const engine = piEngineForSpec(conversation, false, { captured() {}, beforeDispatch() {}, noDispatch() { denied = true; } }, strongRetention);
		return { ...engine, sideUsageAdmitted: () => !denied };
	} catch {
		return Response.json({ error: "The selected model is unavailable." }, { status: 503 });
	}
}

interface SideChatGlobal {
	__lhSideChatService?: SideChatService;
}

/** The app's ONE side-chat service — on globalThis so separate Next module
 *  entries in one process share the run registry (the jobs precedent). */
export const sideChats: SideChatService = ((globalThis as typeof globalThis & SideChatGlobal).__lhSideChatService ??=
	createSideChatService({
		chatStore: stores.chatStore,
		engineFor: productionEngineFor,
		cachedEngineFor: cachedNativeSideEngine,
		instructions: () => composeSideChatInstructions(effectiveSettings().agent.prompts),
	}));
