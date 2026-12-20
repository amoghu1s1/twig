import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { codeExerciseInputObject } from "../src/core/code-exercise.ts";
import { planTreeToText } from "../src/core/compaction.ts";
import type { PlanTree } from "../src/core/contracts.ts";
import { findMistakes } from "../src/core/mistakes.ts";
import { newMessageId, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { preparePluginQuestionType } from "../src/core/plugin-questions.ts";
import { askInputSchema } from "../src/core/question-core.ts";
import { foldWarrantLedger, formatWarrantLedgerForPrompt } from "../src/core/warrant.ts";

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistantMsg(
	content: AssistantMessage["content"],
	id = newMessageId(),
	stopReason: AssistantMessage["stopReason"] = content.some((b) => b.type === "toolCall") ? "toolUse" : "stop",
): LhMessage {
	return {
		id,
		role: "assistant",
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: USAGE,
		stopReason,
		timestamp: 1,
		content,
	};
}

function resultMsg(
	toolCallId: string,
	toolName: string,
	details: unknown,
	isError = false,
): LhMessage & ToolResultMessage {
	return {
		id: newMessageId(),
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: isError ? "error" : "ok" }],
		details: details as ToolResultMessage["details"],
		isError,
		timestamp: 2,
	};
}

const DIAMOND_TREE: PlanTree = {
	nodes: [
		{ id: "f1", title: "Root A" },
		{ id: "d1", title: "Middle B" },
		{ id: "s1", title: "Join Sink C" },
	],
	edges: [
		{ from: "f1", to: "d1" },
		{ from: "f1", to: "s1" },
		{ from: "d1", to: "s1" },
	],
	version: 1,
};

describe("foldWarrantLedger & formatWarrantLedgerForPrompt", () => {
	it("classifies foundation, derived, and synthesis roles from DAG degrees", () => {
		const ledger = foldWarrantLedger([], DIAMOND_TREE);
		assert.equal(ledger.nodes.get("f1")?.role, "foundation");
		assert.equal(ledger.nodes.get("d1")?.role, "derived");
		assert.equal(ledger.nodes.get("s1")?.role, "synthesis");
		assert.deepEqual(ledger.nodes.get("s1")?.prerequisites, ["f1", "d1"]);

		const prompt = formatWarrantLedgerForPrompt(ledger);
		assert.match(prompt, /\[SYNTHESIS — verify joint derivation from: f1, d1\]/);
	});

	it("handles predict, low-confidence fragile passes, explain priorVerdict closure, and synthesis verification", () => {
		const msgs: LhMessage[] = [
			newUserMessage("Teach me"),
			assistantMsg([{ type: "toolCall", id: "pd", name: "probe_done", arguments: { assessment: { strands: [{ strand: "s", assessment: "ok" }] } } }]),
			resultMsg("pd", "probe_done", { ok: true }),
			assistantMsg([
				{ type: "text", text: "Plan proposed." },
				{ type: "toolCall", id: "pi", name: "plan_init", arguments: {} },
			]),
			resultMsg("pi", "plan_init", { ok: true }),
		];

		// Before user replies after plan_init -> planConfirmed is false
		assert.equal(foldWarrantLedger(msgs, DIAMOND_TREE).planConfirmed, false);

		// User confirms plan
		msgs.push(newUserMessage("Looks good"));
		assert.equal(foldWarrantLedger(msgs, DIAMOND_TREE).planConfirmed, true);

		// Explicit low-confidence MC right answer (50% on 2 options) -> fragile
		const mF1Prose = newMessageId();
		msgs.push(
			assistantMsg([
				{ type: "text", text: "Root A prose." },
				{
					type: "toolCall",
					id: "q_f1_low",
					name: "quiz",
					arguments: { type: "check", nodeId: "f1", question: "Q", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" },
				},
			], mF1Prose),
			resultMsg("q_f1_low", "quiz", {
				kind: "quiz",
				questionText: "Q",
				options: [{ index: 1, label: "A" }, { index: 2, label: "B" }],
				dontKnow: false,
				correct: true,
				confidence: 50,
				confidenceTouched: true,
				answers: [{ index: 1, label: "A" }],
				answeredAt: "t",
			}),
		);
		let ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.nodes.get("f1")?.warrant, "fragile");
		assert.equal(ledger.warrantedMessageIds?.has(mF1Prose), false, "fragile node prose stays excluded from extraction");

		// Reinforcing pass on f1 -> warranted (even untouched 50% counts when confidenceTouched: false)
		msgs.push(
			assistantMsg([
				{ type: "text", text: "Reinforce f1." },
				{
					type: "toolCall",
					id: "q_f1_ok",
					name: "quiz",
					arguments: { type: "check", nodeId: "f1", question: "Q2", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" },
				},
			]),
			resultMsg("q_f1_ok", "quiz", {
				kind: "quiz",
				questionText: "Q2",
				options: [{ index: 1, label: "A" }, { index: 2, label: "B" }],
				dontKnow: false,
				correct: true,
				confidence: 50,
				confidenceTouched: false,
				answers: [{ index: 1, label: "A" }],
				answeredAt: "t",
			}),
		);
		ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.nodes.get("f1")?.warrant, "warranted");
		assert.equal(ledger.warrantedMessageIds?.has(mF1Prose), true, "episode prose unlocks once warranted");

		// Predict on d1 never marks repairing or warranted
		msgs.push(
			assistantMsg([{ type: "toolCall", id: "q_d1_pred", name: "quiz", arguments: { type: "predict", nodeId: "d1", question: "Guess?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" } }]),
			resultMsg("q_d1_pred", "quiz", { kind: "quiz", questionType: "predict", questionText: "Guess?", dontKnow: true, correct: false, answers: [], answeredAt: "t" }),
		);
		ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.nodes.get("d1")?.warrant, "in_progress");
		assert.equal(ledger.nodes.get("d1")?.stepStage, "predicted");

		// Free-recall explain on d1 sets unresolvedExplainCallId until next call sets priorVerdict
		msgs.push(
			assistantMsg([
				{ type: "text", text: "Teaching d1." },
				{ type: "toolCall", id: "e_d1", name: "explain", arguments: { type: "check", nodeId: "d1", question: "Explain B", correctAnswer: "B holds." } },
			]),
			resultMsg("e_d1", "explain", { kind: "explain", questionText: "Explain B", dontKnow: false, answers: [], text: "B holds.", answeredAt: "t" }),
		);
		ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.unresolvedExplainCallId, "e_d1");

		// Next step grades d1 as solid and verifies synthesis s1
		msgs.push(
			assistantMsg([
				{ type: "text", text: "Synthesis connect f1+d1 -> s1." },
				{
					type: "toolCall",
					id: "q_s1",
					name: "quiz",
					arguments: { type: "check", nodeId: "s1", question: "Synth?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A", priorVerdict: "solid" },
				},
			]),
			resultMsg("q_s1", "quiz", {
				kind: "quiz",
				questionText: "Synth?",
				options: [{ index: 1, label: "A" }, { index: 2, label: "B" }],
				dontKnow: false,
				correct: true,
				confidence: 90,
				confidenceTouched: true,
				answers: [{ index: 1, label: "A" }],
				answeredAt: "t",
			}),
		);
		ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.unresolvedExplainCallId, null);
		assert.equal(ledger.nodes.get("d1")?.warrant, "warranted");
		assert.equal(ledger.nodes.get("s1")?.warrant, "warranted");
		assert.equal(ledger.nodes.get("s1")?.synthesisVerified, true);
	});

	it("renders dual [status | warrant] markers in compaction planTreeToText", () => {
		const msgs: LhMessage[] = [
			newUserMessage("Go"),
			assistantMsg([{ type: "toolCall", id: "pd", name: "probe_done", arguments: { assessment: { strands: [{ strand: "s", assessment: "ok" }] } } }]),
			resultMsg("pd", "probe_done", { ok: true }),
			assistantMsg([{ type: "toolCall", id: "pi", name: "plan_init", arguments: {} }]),
			resultMsg("pi", "plan_init", { ok: true }),
			newUserMessage("ok"),
			assistantMsg([
				{ type: "text", text: "Root A" },
				{ type: "toolCall", id: "qf", name: "quiz", arguments: { type: "check", nodeId: "f1", question: "Q", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" } },
			]),
			resultMsg("qf", "quiz", { kind: "quiz", questionText: "Q", dontKnow: true, correct: false, answers: [], answeredAt: "t" }),
		];
		const text = planTreeToText(DIAMOND_TREE, msgs)!;
		assert.match(text, /\[current \| warrant: repairing\] Root A \(f1\)/);
		assert.match(text, /\[upcoming \| warrant: upcoming\] Middle B \(d1\)/);
	});

	it("returns warrantedMessageIds: null when no PlanTree exists", () => {
		const ledger = foldWarrantLedger([assistantMsg([{ type: "text", text: "Hello" }])], undefined);
		assert.equal(ledger.warrantedMessageIds, null);
	});

	it("accepts priorVerdict on askInputSchema and codeExerciseInputObject", () => {
		assert.equal(Value.Check(askInputSchema, { question: "What next?", priorVerdict: "solid" }), true);
		assert.equal(
			Value.Check(codeExerciseInputObject, {
				nodeId: "f1",
				language: "python",
				question: "Write f()",
				starterCode: "",
				explanation: "Return 1.",
				priorVerdict: "fragile",
			}),
			true,
		);
	});

	it("ignores errored/blocked toolCalls and aborted assistant turns when folding warrant ledger and mistakes", () => {
		const mIntroD1 = newMessageId();
		const msgs: LhMessage[] = [
			newUserMessage("Teach me"),
			assistantMsg([{ type: "toolCall", id: "pd", name: "probe_done", arguments: { assessment: { strands: [{ strand: "s", assessment: "ok" }] } } }]),
			resultMsg("pd", "probe_done", { ok: true }),
			assistantMsg([{ type: "toolCall", id: "pi", name: "plan_init", arguments: {} }]),
			resultMsg("pi", "plan_init", { ok: true }),
			newUserMessage("Confirmed"),
			// Warrant f1 first so subsequent intro prose enters pendingProseIndices
			assistantMsg([
				{ type: "text", text: "Teach f1." },
				{ type: "toolCall", id: "q_f1_ok", name: "quiz", arguments: { type: "check", nodeId: "f1", question: "Q A?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" } },
			]),
			resultMsg("q_f1_ok", "quiz", {
				kind: "quiz",
				questionText: "Q A?",
				options: [{ index: 1, label: "A" }, { index: 2, label: "B" }],
				dontKnow: false,
				correct: true,
				confidence: 90,
				confidenceTouched: true,
				answers: [{ index: 1, label: "A" }],
				answeredAt: "t",
			}),
			// f1 also receives an explain check -> sets unresolvedExplainCallId
			assistantMsg([
				{ type: "toolCall", id: "e_f1", name: "explain", arguments: { type: "check", nodeId: "f1", question: "Explain A", correctAnswer: "A." } },
			]),
			resultMsg("e_f1", "explain", { kind: "explain", questionText: "Explain A", dontKnow: false, answers: [], text: "Maybe A?", answeredAt: "t" }),
			// Prose introducing d1 while f1 is warranted -> goes to pendingProseIndices
			assistantMsg([{ type: "text", text: "Now moving to B." }], mIntroD1),
			// Blocked call carrying priorVerdict: "solid" and targeting d1 -> isError: true
			assistantMsg([
				{
					type: "toolCall",
					id: "q_d1_blocked",
					name: "quiz",
					arguments: { type: "check", nodeId: "d1", question: "Q B?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A", priorVerdict: "solid" },
				},
			]),
			resultMsg("q_d1_blocked", "quiz", { error: "blocked" }, true),
			// Aborted partial assistant turn must also be ignored
			assistantMsg(
				[
					{
						type: "toolCall",
						id: "q_d1_aborted",
						name: "quiz",
						arguments: { type: "check", nodeId: "d1", question: "Q B?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A", priorVerdict: "solid" },
					},
				],
				newMessageId(),
				"aborted",
			),
		];

		let ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.unresolvedExplainCallId, "e_f1", "errored/aborted calls do not clear unresolvedExplainCallId");
		assert.equal(ledger.nodes.get("f1")?.warrant, "warranted", "errored priorVerdict did not mutate f1");
		assert.equal(ledger.nodes.get("d1")?.warrant, "upcoming", "errored call does not mark d1 in_progress");
		assert.equal(ledger.nodes.get("d1")?.stepStage, "idle");
		assert.equal(ledger.proseSinceLastQuestion, true, "errored call does not clear proseSinceLastQuestion");
		assert.equal(ledger.nodes.get("d1")?.coveredMessageIds.includes(mIntroD1), false);

		// Subsequent clean check on d1 receives priorVerdict: "missed" and inherits the pending intro prose
		msgs.push(
			assistantMsg([
				{
					type: "toolCall",
					id: "q_d1_ok",
					name: "quiz",
					arguments: { type: "check", nodeId: "d1", question: "Q B?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A", priorVerdict: "missed" },
				},
			]),
			resultMsg("q_d1_ok", "quiz", {
				kind: "quiz",
				questionText: "Q B?",
				options: [{ index: 1, label: "A" }, { index: 2, label: "B" }],
				dontKnow: false,
				correct: true,
				confidence: 90,
				confidenceTouched: true,
				answers: [{ index: 1, label: "A" }],
				answeredAt: "t",
			}),
		);
		ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.unresolvedExplainCallId, null);
		assert.equal(ledger.nodes.get("f1")?.warrant, "repairing");
		assert.equal(ledger.nodes.get("d1")?.warrant, "warranted");
		assert.equal(ledger.warrantedMessageIds?.has(mIntroD1), true, "pending intro prose survived errored call and landed on d1");

		const mistakes = findMistakes("chat1", msgs);
		assert.ok(
			mistakes.some((m) => m.id === "chat1:e_f1" && m.kind === "missed"),
			"clean priorVerdict='missed' still pairs after an earlier errored priorVerdict='solid'",
		);
	});

	it("records MistakeDraft for missed recall answers and ignores errored priorVerdict calls in findMistakes", () => {
		const msgs: LhMessage[] = [
			newUserMessage("Probe me"),
			assistantMsg([{ type: "toolCall", id: "r1", name: "recall", arguments: { question: "What is rank?", correctAnswer: "Number of pivots." } }]),
			resultMsg("r1", "recall", { kind: "explain", questionText: "What is rank?", dontKnow: false, answers: [], text: "Total rows.", answeredAt: "2026-11-30T00:00:00Z" }),
			assistantMsg([{ type: "toolCall", id: "p_err", name: "probe", arguments: { question: "Follow-up", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A", priorVerdict: "solid" } }]),
			resultMsg("p_err", "probe", { error: "validation failed" }, true),
			assistantMsg([{ type: "toolCall", id: "p_ok", name: "probe", arguments: { question: "Follow-up", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A", priorVerdict: "missed" } }]),
			resultMsg("p_ok", "probe", { kind: "quiz", questionText: "Follow-up", options: [{ index: 1, label: "A" }, { index: 2, label: "B" }], dontKnow: false, correct: true, answers: [{ index: 1, label: "A" }], answeredAt: "2026-11-30T00:00:01Z" }),
		];
		const mistakes = findMistakes("c_recall", msgs);
		assert.equal(mistakes.length, 1);
		assert.equal(mistakes[0]?.id, "c_recall:r1");
		assert.equal(mistakes[0]?.origin, "recall");
		assert.equal(mistakes[0]?.kind, "missed");
		assert.equal(mistakes[0]?.yourAnswer, "Total rows.");
		assert.equal(mistakes[0]?.correctAnswer, "Number of pivots.");
	});

	it("tracks plugin probe answers, ignores cancellations/errors, and tracks plugin teach nodeId prose spans", () => {
		const def = preparePluginQuestionType({
			id: "code",
			label: "Code",
			contractVersion: 1,
			showThinking: true,
			questionSchema: Type.Object({ prompt: Type.String() }),
			answerSchema: Type.String(),
			probe: { toolName: "plugin_probe", description: "Probe" },
			teach: { toolName: "plugin_teach", description: "Teach" },
		});

		const makeSnapshot = (messageId: string, toolCallId: string, toolName: string, variant: "probe" | "teach", input: Record<string, unknown>) => ({
			protocolVersion: 1 as const,
			pluginId: "fixture",
			typeId: def.id,
			label: def.label,
			variant,
			questionId: `q_${toolCallId}`,
			occurrence: { messageId, contentIndex: 0, toolCallId, toolName },
			contractVersion: def.contractVersion,
			input,
			questionSchema: def.questionSchema,
			answerSchema: def.answerSchema,
			showThinking: def.showThinking,
			requiresAnswerRefinement: false,
		});

		const mProbeCancel = newMessageId();
		const mProbeOk = newMessageId();
		const mTeachPlugin = newMessageId();

		const msgs: LhMessage[] = [
			newUserMessage("Start"),
			// Cancelled plugin probe must NOT increment probeAnsweredCount
			{
				...assistantMsg([{ type: "toolCall", id: "pp_cancel", name: "plugin_probe", arguments: { question: "Q0", payload: { prompt: "x" } } }], mProbeCancel),
				lhQuestions: { "0": makeSnapshot(mProbeCancel, "pp_cancel", "plugin_probe", "probe", { question: "Q0", payload: { prompt: "x" } }) },
			} as unknown as LhMessage,
			resultMsg("pp_cancel", "plugin_probe", {
				kind: "plugin-question-cancelled",
				questionId: "q_pp_cancel",
				occurrence: { messageId: mProbeCancel, contentIndex: 0, toolCallId: "pp_cancel", toolName: "plugin_probe" },
				reason: "dismissed",
			}),
			// Answered plugin probe increments probeAnsweredCount and clears proseSinceLastQuestion
			{
				...assistantMsg([
					{ type: "toolCall", id: "pp_ok", name: "plugin_probe", arguments: { question: "Q1", payload: { prompt: "x" } } },
					{ type: "text", text: "Probe intro" },
				], mProbeOk),
				lhQuestions: { "0": makeSnapshot(mProbeOk, "pp_ok", "plugin_probe", "probe", { question: "Q1", payload: { prompt: "x" } }) },
			} as unknown as LhMessage,
			{
				...resultMsg("pp_ok", "plugin_probe", {
					kind: "plugin-question",
					questionId: "q_pp_ok",
					pluginId: "fixture",
					typeId: "code",
					contractVersion: 1,
					answer: "42",
					thinking: "",
					answeredAt: "2026-11-30T00:00:00Z",
				}),
				lhQuestionOccurrence: { messageId: mProbeOk, contentIndex: 0, toolCallId: "pp_ok", toolName: "plugin_probe" },
			} as unknown as LhMessage,
			assistantMsg([{ type: "toolCall", id: "pd", name: "probe_done", arguments: { assessment: { strands: [{ strand: "s", assessment: "ok" }] } } }]),
			resultMsg("pd", "probe_done", { ok: true }),
			assistantMsg([{ type: "toolCall", id: "pi", name: "plan_init", arguments: {} }]),
			resultMsg("pi", "plan_init", { ok: true }),
			newUserMessage("ok"),
			// Plugin teach question tags node f1 and associates prose span with f1
			{
				...assistantMsg([
					{ type: "toolCall", id: "pt_f1", name: "plugin_teach", arguments: { type: "check", nodeId: "f1", question: "Teach Q", payload: { prompt: "y" } } },
					{ type: "text", text: "Teach f1 via plugin." },
				], mTeachPlugin),
				lhQuestions: { "0": makeSnapshot(mTeachPlugin, "pt_f1", "plugin_teach", "teach", { type: "check", nodeId: "f1", question: "Teach Q", payload: { prompt: "y" } }) },
			} as unknown as LhMessage,
			{
				...resultMsg("pt_f1", "plugin_teach", {
					kind: "plugin-question",
					questionId: "q_pt_f1",
					pluginId: "fixture",
					typeId: "code",
					contractVersion: 1,
					answer: "sol",
					thinking: "",
					readingThinking: "",
					answeredAt: "2026-11-30T00:00:01Z",
				}),
				lhQuestionOccurrence: { messageId: mTeachPlugin, contentIndex: 0, toolCallId: "pt_f1", toolName: "plugin_teach" },
			} as unknown as LhMessage,
		];

		const ledger = foldWarrantLedger(msgs, DIAMOND_TREE);
		assert.equal(ledger.probeAnsweredCount, 1);
		assert.equal(ledger.proseSinceLastQuestion, false);
		assert.equal(ledger.nodes.get("f1")?.warrant, "upcoming", "ungraded plugin teach question does not deadlock node in in_progress");
		assert.equal(ledger.nodes.get("f1")?.stepStage, "idle");
		assert.equal(ledger.nodes.get("f1")?.coveredMessageIds.includes(mTeachPlugin), true);

		// A graded v2 plugin teach question updates node.warrant cleanly.
		const gradedSnap = {
			...makeSnapshot(mTeachPlugin, "pt_f1", "plugin_teach", "teach", { type: "check", nodeId: "f1", question: "Teach Q", payload: { prompt: "y" } }),
			protocolVersion: 2 as const,
			requiresGrading: true,
		};
		const gradedMsgs: LhMessage[] = [
			...msgs.slice(0, -2),
			{
				...msgs[msgs.length - 2]!,
				lhQuestions: { "0": gradedSnap },
			} as unknown as LhMessage,
			{
				...resultMsg("pt_f1", "plugin_teach", {
					kind: "plugin-question",
					questionId: "q_pt_f1",
					pluginId: "fixture",
					typeId: "code",
					contractVersion: 1,
					answer: "sol",
					grading: { result: { correct: true } },
					thinking: "",
					readingThinking: "",
					answeredAt: "2026-11-30T00:00:01Z",
				}),
				lhQuestionOccurrence: { messageId: mTeachPlugin, contentIndex: 0, toolCallId: "pt_f1", toolName: "plugin_teach" },
			} as unknown as LhMessage,
		];
		assert.equal(foldWarrantLedger(gradedMsgs, DIAMOND_TREE).nodes.get("f1")?.warrant, "warranted");
	});
});
