import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type FauxResponseStep,
} from "@earendil-works/pi-ai";
import { PATHS } from "../config.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { createProberAgent, createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { findMistakes } from "../src/core/mistakes.ts";
import { newMessageId, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { foldWarrantLedger } from "../src/core/warrant.ts";
import { handleChatRequest } from "../src/server/chat-handler.ts";
import { runningTurn } from "../src/server/turn-runs.ts";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";

process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* ignore */
		}
	}
});

function createTestChat(title: string) {
	const chat = chatStore.createChat(title);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "google/gemini-2.5-flash" } });
	createdChats.push(chat.id);
	return chat;
}

function post(chatId: string, input: unknown): Request {
	return new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
}

async function drainTurn(req: Request, factory: Parameters<typeof handleChatRequest>[1]): Promise<void> {
	const cloned = req.clone();
	const ack = await handleChatRequest(req, factory);
	if (ack.status !== 200) {
		assert.fail(`Expected 200, got ${ack.status}: ${await ack.text()}`);
	}
	const { chatId } = (await cloned.json()) as { chatId: string };
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
}

function nonClaudeEngine(steps: FauxResponseStep[]): { engine: PiEngine; toolResultErrors: string[] } {
	const faux = createFauxCore({});
	const toolResultErrors: string[] = [];
	faux.setResponses(
		steps.map((step) => async (ctx, ...rest) => {
			for (const m of ctx.messages) {
				if ((m as { role?: string; isError?: boolean }).role === "toolResult" && (m as { isError?: boolean }).isError) {
					const text = JSON.stringify((m as { content?: unknown }).content);
					if (!toolResultErrors.includes(text)) toolResultErrors.push(text);
				}
			}
			return typeof step === "function" ? await step(ctx, ...rest) : step;
		}),
	);
	const model = { ...faux.getModel(), provider: "openrouter", id: "google/gemini-2.5-flash" };
	return { engine: { model, streamFn: faux.streamSimple }, toolResultErrors };
}

function seedPlanSession(chatId: string, extra: LhMessage[] = []) {
	const tree = {
		nodes: [
			{ id: "a", title: "Step A" },
			{ id: "b", title: "Step B" },
		],
		edges: [{ from: "a", to: "b" }],
		version: 1,
	};
	chatStore.saveTree(chatId, tree);
	const msgs: LhMessage[] = [
		newUserMessage("Teach me topic"),
		{
			id: newMessageId(),
			role: "assistant",
			api: "faux",
			provider: "faux",
			model: "faux",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: 1,
			content: [{ type: "toolCall", id: "pd1", name: "probe_done", arguments: { assessment: { strands: [{ strand: "base", assessment: "gap" }] } } }],
		},
		{ id: newMessageId(), role: "toolResult", toolCallId: "pd1", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2 },
		{
			id: newMessageId(),
			role: "assistant",
			api: "faux",
			provider: "faux",
			model: "faux",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: 3,
			content: [{ type: "toolCall", id: "pi1", name: "plan_init", arguments: { nodes: tree.nodes, edges: tree.edges } }],
		},
		{ id: newMessageId(), role: "toolResult", toolCallId: "pi1", toolName: "plan_init", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 4 },
		...extra,
	];
	chatStore.saveMessages(chatId, msgs);
}

describe("WarrantGate invariants (G1–G5)", () => {
	it("G5: blocks Prober probe_done with zero learner answers on a live chat, then unblocks after 1 answered probe", async () => {
		const chat = createTestChat("WG G5");
		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([fauxToolCall("probe_done", { assessment: { strands: [{ strand: "svd", assessment: "guessing" }] } }, { id: "pd_early" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("probe", { question: "What is rank?", options: [{ label: "Independent columns" }, { label: "Rows" }], explanation: "E", correctAnswer: "Independent columns" }, { id: "pq1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("probe_done", { assessment: { strands: [{ strand: "svd", assessment: "knows rank" }] } }, { id: "pd_ok" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Handing off to teacher.")]),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createProberAgent(
				{
					chatId: chat.id,
					chatStore,
					deliver: () => {},
					jobStore,
					spawn: () => {},
				},
				{ engine, messages: opts.messages },
			);

		await drainTurn(post(chat.id, { type: "text", text: "Teach me SVD" }), factory);
		assert.ok(toolResultErrors.some((e) => e.includes("diagnostic probe/recall/ask")));

		// Learner answers pq1
		await drainTurn(
			post(chat.id, { type: "answer", toolCallId: "pq1", answer: { values: ["Independent columns"], dontKnow: false, confidence: 80, confidenceTouched: true } }),
			factory,
		);
		const record = chatStore.getChat(chat.id)!;
		assert.ok(
			record.messages.some((m) => m.role === "toolResult" && m.toolName === "probe_done" && !m.isError),
			"probe_done succeeds once probe evidence >= 1",
		);
	});

	it("G2: blocks same-turn plan_init + quiz before learner confirmation pause", async () => {
		const chat = createTestChat("WG G2");
		chatStore.saveMessages(chat.id, [
			newUserMessage("Teach me"),
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 1,
				content: [{ type: "toolCall", id: "pd1", name: "probe_done", arguments: { assessment: { strands: [{ strand: "a", assessment: "gap" }] } } }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "pd1", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2 },
		]);

		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([fauxText("Here is the plan."), fauxToolCall("plan_init", { nodes: [{ id: "a", title: "A" }], edges: [] }, { id: "pi1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Starting immediately!"), fauxToolCall("quiz", { type: "check", nodeId: "a", question: "Q?", options: [{ label: "1" }, { label: "2" }], explanation: "E", correctAnswer: "1" }, { id: "q_rush" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Pausing for your confirmation on the plan.")]),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages },
			);

		// Kick teacher off after probe_done
		await drainTurn(post(chat.id, { type: "text", text: "start plan" }), factory);
		assert.ok(toolResultErrors.some((e) => e.includes("Plan was just initialized")));
	});

	it("G1: blocks batched parallel quizzes in one turn", async () => {
		const chat = createTestChat("WG G1");
		seedPlanSession(chat.id, [newUserMessage("Plan confirmed, begin!")]);
		const QUIZ_A = { type: "check", nodeId: "a", question: "What is A?", options: [{ label: "True" }, { label: "False" }], explanation: "E", correctAnswer: "True" };
		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([
				fauxText("Here is why A is true."),
				fauxToolCall("quiz", QUIZ_A, { id: "qa_ok" }),
				fauxToolCall("quiz", QUIZ_A, { id: "qa_dup" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Waiting on your single answer for A.")]),
		]);
		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages },
			);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
		assert.ok(toolResultErrors.some((e) => e.includes("Only ONE question tool call per turn")));
	});

	it("G3, G4b: blocks prose-less non-Claude checks and unverified DAG prerequisites until repaired or pruned", async () => {
		const chat = createTestChat("WG G3/G4b");
		seedPlanSession(chat.id, [newUserMessage("Plan confirmed, begin!")]);

		const QUIZ_A = { type: "check", nodeId: "a", question: "What is A?", options: [{ label: "True" }, { label: "False" }], explanation: "E", correctAnswer: "True" };
		const QUIZ_B = { type: "check", nodeId: "b", question: "What is B?", options: [{ label: "True" }, { label: "False" }], explanation: "E", correctAnswer: "True" };

		const { engine, toolResultErrors } = nonClaudeEngine([
			// Turn 1: prose-less check -> blocked by G4b; then prose + qa_ok -> stops cleanly
			() => fauxAssistantMessage([fauxToolCall("quiz", QUIZ_A, { id: "qa_noprose" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxText("Here is why A is true."),
				fauxToolCall("quiz", QUIZ_A, { id: "qa_ok" }),
			], { stopReason: "toolUse" }),
			// Turn 2 (after learner misses qa_ok): try B (blocked by G3), then repair A (allowed)
			() => fauxAssistantMessage([
				fauxText("Now moving on to B."),
				fauxToolCall("quiz", QUIZ_B, { id: "qb_blocked" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxText("Let's repair A first."),
				fauxToolCall("quiz", { ...QUIZ_A, question: "Retry A?" }, { id: "qa_retry" }),
			], { stopReason: "toolUse" }),
			// Turn 3 (after learner passes qa_retry): advancing to B is unblocked!
			() => fauxAssistantMessage([
				fauxText("Great, now onto B."),
				fauxToolCall("quiz", QUIZ_B, { id: "qb_ok" }),
			], { stopReason: "toolUse" }),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages },
			);

		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
		assert.ok(toolResultErrors.some((e) => e.includes("visible prose")));

		// Miss qa_ok -> a is now repairing
		await drainTurn(
			post(chat.id, {
				type: "answer",
				toolCallId: "qa_ok",
				answer: { kind: "quiz", questionText: "What is A?", dontKnow: true, correct: false, answers: [], answeredAt: "t" },
			}),
			factory,
		);
		assert.ok(toolResultErrors.some((e) => e.includes("Prerequisite 'a' is currently 'repairing'")));

		// Pass qa_retry -> a becomes warranted -> qb_ok executes!
		await drainTurn(
			post(chat.id, {
				type: "answer",
				toolCallId: "qa_retry",
				answer: { kind: "quiz", questionText: "Retry A?", dontKnow: false, correct: true, confidence: 90, confidenceTouched: true, answers: [{ index: 1, label: "True" }], answeredAt: "t" },
			}),
			factory,
		);
		const record = chatStore.getChat(chat.id)!;
		assert.equal(foldWarrantLedger(record.messages, record.tree).nodes.get("a")?.warrant, "warranted");
		assert.ok(record.messages.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.id === "qb_ok")));
	});

	it("G4a: requires priorVerdict after explain/recall answer, enforces G3 preview, and records MistakeDraft on missed", async () => {
		const chat = createTestChat("WG G4a");
		seedPlanSession(chat.id, [newUserMessage("Plan confirmed, begin!")]);

		const EXP_A = { type: "check", nodeId: "a", question: "Explain A", correctAnswer: "A holds because X." };
		const EXP_B = { type: "check", nodeId: "b", question: "Explain B", correctAnswer: "B holds because Y." };

		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([
				fauxText("Here is why A holds."),
				fauxToolCall("explain", EXP_A, { id: "ea1" }),
			], { stopReason: "toolUse" }),
			// Turn 2 (after poor free-recall answer to ea1):
			// 1) missing priorVerdict -> blocked by G4a
			// 2) priorVerdict: "missed" + nodeId: "b" -> blocked by G3 preview (a becomes repairing)
			// 3) priorVerdict: "missed" + nodeId: "a" -> allowed and records MistakeDraft!
			() => fauxAssistantMessage([
				fauxText("Follow-up check."),
				fauxToolCall("explain", EXP_A, { id: "ea_noverdict" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxText("Trying to skip to B."),
				fauxToolCall("explain", { ...EXP_B, priorVerdict: "missed" }, { id: "eb_skip" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxText("Repairing A after miss."),
				fauxToolCall("explain", { ...EXP_A, priorVerdict: "missed" }, { id: "ea_repair" }),
			], { stopReason: "toolUse" }),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages, toolToggles: { explain: true } },
			);

		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
		await drainTurn(
			post(chat.id, {
				type: "answer",
				toolCallId: "ea1",
				answer: { kind: "explain", questionText: "Explain A", dontKnow: false, answers: [], text: "I guess Y instead of X", answeredAt: "t" },
			}),
			factory,
		);
		assert.ok(toolResultErrors.some((e) => e.includes("Provide `priorVerdict`")));
		assert.ok(toolResultErrors.some((e) => e.includes("Prerequisite 'a' is currently 'repairing'")));

		const record = chatStore.getChat(chat.id)!;
		const ledger = foldWarrantLedger(record.messages, record.tree);
		assert.equal(ledger.nodes.get("a")?.warrant, "repairing");
		const mistakes = findMistakes(chat.id, record.messages);
		assert.ok(
			mistakes.some((m) => m.id === `${chat.id}:ea1` && m.origin === "explain"),
			"explain answered poorly + priorVerdict='missed' records a MistakeDraft",
		);
	});

	it("G1: keeps blocking subsequent question calls in later recovery assistantMessages within the same turn ([q1_ok, q2_blocked] -> [q3_blocked])", async () => {
		const chat = createTestChat("WG G1 multi-step");
		seedPlanSession(chat.id, [newUserMessage("Plan confirmed, begin!")]);
		const QUIZ_A = { type: "check", nodeId: "a", question: "What is A?", options: [{ label: "True" }, { label: "False" }], explanation: "E", correctAnswer: "True" };
		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([
				fauxText("Here is why A is true."),
				fauxToolCall("quiz", QUIZ_A, { id: "q1_ok" }),
				fauxToolCall("quiz", QUIZ_A, { id: "q2_blocked" }),
			], { stopReason: "toolUse" }),
			// Recovery step tries another question in a new assistantMessage -> MUST STILL BE BLOCKED
			() => fauxAssistantMessage([
				fauxText("Trying a third question in recovery."),
				fauxToolCall("quiz", QUIZ_A, { id: "q3_blocked" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Waiting for your answer to q1.")]),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages },
			);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);

		const record = chatStore.getChat(chat.id)!;
		const blockedResults = record.messages.filter((m) => m.role === "toolResult" && m.isError);
		assert.deepEqual(
			blockedResults.map((m) => (m as { toolCallId?: string }).toolCallId),
			["q2_blocked", "q3_blocked"],
			"both q2_blocked and recovery q3_blocked must be rejected",
		);
		assert.ok(toolResultErrors.some((e) => e.includes("Only ONE question tool call per turn")));
	});

	it("G4b: Step 1 visible text survives into Step 2 retry after an errored/blocked tool call", async () => {
		const chat = createTestChat("WG G4b retry prose");
		seedPlanSession(chat.id, [newUserMessage("Plan confirmed, begin!")]);
		const QUIZ_A = { type: "check", nodeId: "a", question: "What is A?", options: [{ label: "True" }, { label: "False" }], explanation: "E", correctAnswer: "True" };
		const QUIZ_B = { type: "check", nodeId: "b", question: "What is B?", options: [{ label: "True" }, { label: "False" }], explanation: "E", correctAnswer: "True" };

		const { engine, toolResultErrors } = nonClaudeEngine([
			// Step 1: delivers teaching text, but targets downstream b -> blocked by G3
			() => fauxAssistantMessage([
				fauxText("Here is the teaching prose for A."),
				fauxToolCall("quiz", QUIZ_B, { id: "qb_blocked" }),
			], { stopReason: "toolUse" }),
			// Step 2: retries with A without repeating prose -> must NOT be blocked by G4b!
			() => fauxAssistantMessage([
				fauxToolCall("quiz", QUIZ_A, { id: "qa_retry" }),
			], { stopReason: "toolUse" }),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages },
			);
		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);

		assert.ok(toolResultErrors.some((e) => e.includes("Prerequisite 'a' is currently 'upcoming'")));
		assert.equal(toolResultErrors.some((e) => e.includes("visible prose")), false, "Step 1 text must satisfy G4b in Step 2");
		const record = chatStore.getChat(chat.id)!;
		assert.ok(
			record.messages.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.id === "qa_retry")),
			"qa_retry succeeded after Step 1 text",
		);
	});

	it("G4a: ask_user_question and code-exercises accept priorVerdict without schema deadlock", async () => {
		const chat = createTestChat("WG G4a ask/code-exercise");
		seedPlanSession(chat.id, [newUserMessage("Plan confirmed, begin!")]);
		const EXP_A = { type: "check", nodeId: "a", question: "Explain A", correctAnswer: "A holds." };

		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([
				fauxText("Here is A."),
				fauxToolCall("explain", EXP_A, { id: "ea1" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxText("Good, quick preference check."),
				fauxToolCall("ask_user_question", { question: "Ready for coding?", priorVerdict: "solid" }, { id: "ask1" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxText("Now try coding B."),
				fauxToolCall("code-exercises", {
					nodeId: "b",
					language: "python",
					question: "Return 1",
					starterCode: "",
					explanation: "Return 1.",
					priorVerdict: "solid",
				}, { id: "ce1" }),
			], { stopReason: "toolUse" }),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createTeacherAgent(
				{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
				{ engine, messages: opts.messages, toolToggles: { explain: true } },
			);

		await drainTurn(post(chat.id, { type: "text", text: "go" }), factory);
		await drainTurn(
			post(chat.id, {
				type: "answer",
				toolCallId: "ea1",
				answer: { kind: "explain", questionText: "Explain A", dontKnow: false, answers: [], text: "A holds.", answeredAt: "t" },
			}),
			factory,
		);
		assert.equal(toolResultErrors.length, 0, `unexpected errors: ${toolResultErrors.join("; ")}`);
		const afterAsk = chatStore.getChat(chat.id)!;
		assert.equal(foldWarrantLedger(afterAsk.messages, afterAsk.tree).unresolvedExplainCallId, null);
		assert.equal(foldWarrantLedger(afterAsk.messages, afterAsk.tree).nodes.get("a")?.warrant, "warranted");

		await drainTurn(
			post(chat.id, {
				type: "answer",
				toolCallId: "ask1",
				answer: { kind: "ask", questionText: "Ready for coding?", dontKnow: false, answers: [], text: "Yes", answeredAt: "t" },
			}),
			factory,
		);
		assert.equal(toolResultErrors.length, 0);
		assert.ok(
			chatStore.getChat(chat.id)!.messages.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.id === "ce1")),
		);
	});

	it("G4a + mistakes: prober recall answered poorly + priorVerdict='missed' emits MistakeDraft", async () => {
		const chat = createTestChat("WG recall mistake");
		const { engine, toolResultErrors } = nonClaudeEngine([
			() => fauxAssistantMessage([
				fauxToolCall("recall", { question: "What is SVD?", correctAnswer: "A = U Sigma V^T" }, { id: "rec1" }),
			], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([
				fauxToolCall("recall", {
					question: "What does Sigma contain?",
					correctAnswer: "Singular values on the diagonal.",
					priorVerdict: "missed",
				}, { id: "rec2" }),
			], { stopReason: "toolUse" }),
		]);

		const factory: Parameters<typeof handleChatRequest>[1] = (opts) =>
			createProberAgent(
				{ chatId: chat.id, chatStore, jobStore, deliver: () => {}, spawn: () => {} },
				{ engine, messages: opts.messages, toolToggles: { explain: true } },
			);

		await drainTurn(post(chat.id, { type: "text", text: "Teach me SVD" }), factory);
		await drainTurn(
			post(chat.id, {
				type: "answer",
				toolCallId: "rec1",
				answer: { kind: "explain", questionText: "What is SVD?", dontKnow: false, answers: [], text: "Not sure", answeredAt: "t" },
			}),
			factory,
		);
		assert.equal(toolResultErrors.length, 0);
		const mistakes = findMistakes(chat.id, chatStore.getChat(chat.id)!.messages);
		assert.ok(
			mistakes.some((m) => m.id === `${chat.id}:rec1` && m.origin === "recall" && m.kind === "missed"),
			"missed recall answer emits MistakeDraft",
		);
	});
});
