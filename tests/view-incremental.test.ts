import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import {
	createIncrementalViewProjector,
	projectView,
	SEND_TO_USER_TOOL,
	type LhMarkerMessage,
	type LhMessage,
	type LiveTurnState,
} from "../src/core/index.ts";
import { SessionModel } from "../components/session-core.ts";

function userMsg(id: string, text: string, timestamp = 1): LhMessage {
	return { id, role: "user", content: text, timestamp } as UserMessage & { id: string };
}

function assistantMsg(
	id: string,
	content: AssistantMessage["content"],
	extra: Partial<AssistantMessage> = {},
): LhMessage {
	return {
		id,
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-6",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 2,
		...extra,
	} as AssistantMessage & { id: string };
}

function toolResultMsg(
	id: string,
	toolCallId: string,
	toolName: string,
	details: unknown,
	opts: { isError?: boolean; text?: string } = {},
): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: opts.text ?? "ok" }],
		details,
		isError: opts.isError ?? false,
		timestamp: 3,
	} as ToolResultMessage & { id: string };
}

function markerMsg(
	id: string,
	customType: LhMarkerMessage["customType"],
	content: string,
	details: unknown,
): LhMarkerMessage {
	return {
		id,
		role: "custom",
		customType,
		content,
		display: true,
		details,
		timestamp: 4,
	};
}

describe("createIncrementalViewProjector", () => {
	it("preserves exact object identity for settled messages and parts across streaming tail updates", () => {
		const projector = createIncrementalViewProjector();
		const base: LhMessage[] = [
			userMsg("u1", "Explain Bayes' theorem"),
			assistantMsg("a1", [
				{ type: "thinking", thinking: "Step by step." },
				{ type: "text", text: "Bayes' theorem relates prior and posterior." },
			]),
			userMsg("u2", "Give an example"),
		];

		const chunk1: LhMessage[] = [
			assistantMsg("c_1", [{ type: "text", text: "Suppose" }]),
		];
		const live1: LiveTurnState = {
			inFlight: true,
			streamingIds: new Set(["c_1"]),
			executions: new Map(),
		};

		const view1 = projector.project(base, chunk1, live1);
		assert.deepEqual(view1, projectView([...base, ...chunk1], live1));
		assert.equal(view1.length, 4);

		const settled0 = view1[0]!;
		const settled1 = view1[1]!;
		const settled2 = view1[2]!;
		const settled1Parts = [...settled1.parts];

		// Simulate streaming text chunks arriving in tail while base is unchanged
		const chunk2: LhMessage[] = [
			assistantMsg("c_1", [{ type: "text", text: "Suppose a test has 99% sensitivity." }]),
		];
		const view2 = projector.project(base, chunk2, live1);
		assert.deepEqual(view2, projectView([...base, ...chunk2], live1));
		assert.equal(view2[0], settled0);
		assert.equal(view2[1], settled1);
		assert.equal(view2[2], settled2);
		for (let i = 0; i < settled1Parts.length; i++) {
			assert.equal(view2[1]!.parts[i], settled1Parts[i]);
		}

		// Even if base gets a new array wrapper with identical message objects (e.g. copyImmutableData)
		const wrappedBase = [...base];
		const chunk3: LhMessage[] = [
			assistantMsg("c_1", [{ type: "text", text: "Suppose a test has 99% sensitivity and 5% false positive." }]),
		];
		const view3 = projector.project(wrappedBase, chunk3, live1);
		assert.deepEqual(view3, projectView([...wrappedBase, ...chunk3], live1));
		assert.equal(view3[0], settled0);
		assert.equal(view3[1], settled1);
		assert.equal(view3[2], settled2);
	});

	it("re-projects from the exact affected message when a toolResult in tail targets an earlier call in base", () => {
		const projector = createIncrementalViewProjector();
		const quizArgs = {
			question: "What is 2+2?",
			options: [{ label: "3" }, { label: "4" }],
			correctAnswer: "4",
		};
		const base: LhMessage[] = [
			userMsg("u1", "Quiz me"),
			assistantMsg("a1", [
				{ type: "text", text: "Sure, here is a question:" },
				{ type: "toolCall", id: "q1", name: "quiz", arguments: quizArgs },
			]),
		];

		const beforeAnswer = projector.project(base, []);
		assert.deepEqual(beforeAnswer, projectView(base));
		const u1View = beforeAnswer[0]!;
		const a1ViewBefore = beforeAnswer[1]!;

		// Learner answers q1 in tail -> toolResult targets a1 in base
		const answerResult = toolResultMsg("tr1", "q1", "quiz", {
			question: "What is 2+2?",
			options: [{ label: "3", selected: false }, { label: "4", selected: true }],
			correct: true,
		});
		const tail: LhMessage[] = [
			answerResult,
			assistantMsg("c_2", [{ type: "text", text: "Correct!" }]),
		];
		const withAnswer = projector.project(base, tail);
		assert.deepEqual(withAnswer, projectView([...base, ...tail]));
		// u1 is unaffected and retains exact identity; a1 updated cleanly without mutating old snapshot
		assert.equal(withAnswer[0], u1View);
		assert.notEqual(withAnswer[1], a1ViewBefore);
		assert.equal(a1ViewBefore.parts.find((p) => p.toolCallId === "q1")?.state, "input-available");
		assert.equal(withAnswer[1]!.parts.find((p) => p.toolCallId === "q1")?.state, "output-available");
	});

	it("re-projects from the exact affected message when a SEND_TO_USER_TOOL error in tail targets base", () => {
		const projector = createIncrementalViewProjector();
		const base: LhMessage[] = [
			userMsg("u1", "Hi"),
			assistantMsg("a1", [
				{ type: "toolCall", id: "out1", name: SEND_TO_USER_TOOL, arguments: { text: "Hello" } },
			]),
		];

		const before = projector.project(base, []);
		assert.deepEqual(before, projectView(base));
		const u1View = before[0]!;

		const errResult = toolResultMsg("tr1", "out1", SEND_TO_USER_TOOL, undefined, {
			isError: true,
			text: "Failed output",
		});
		const after = projector.project(base, [errResult]);
		assert.deepEqual(after, projectView([...base, errResult]));
		assert.equal(after[0], u1View);
		assert.equal(after[1]!.parts.find((p) => p.toolCallId === "out1")?.state, "output-error");
	});

	it("splices plan-block from tail into preceding assistant group in base without mutating cached base", () => {
		const projector = createIncrementalViewProjector();
		const base: LhMessage[] = [
			userMsg("u1", "Make a plan"),
			assistantMsg("a1", [
				{ type: "text", text: "Here is our plan." },
				{ type: "toolCall", id: "p1", name: "plan_init", arguments: { title: "Calculus" } },
			]),
			toolResultMsg("tr1", "p1", "plan_init", { ok: true }),
		];

		const before = projector.project(base, []);
		assert.deepEqual(before, projectView(base));
		const u1View = before[0]!;
		const a1ViewBefore = before[1]!;
		const prevLen = a1ViewBefore.parts.length;

		const planMarker = markerMsg("pm1", "plan-block", "Plan", {
			planCallId: "p1",
			block: { title: "Calculus", nodes: [] },
		});
		const after = projector.project(base, [planMarker]);
		assert.deepEqual(after, projectView([...base, planMarker]));
		assert.equal(after[0], u1View);
		assert.notEqual(after[1], a1ViewBefore);
		assert.equal(a1ViewBefore.parts.length, prevLen, "cached baseView message is never mutated in place");
		assert.ok(after[1]!.parts.some((p) => p.type === "data-plan-block"));
	});

	it("invalidates from firstKeptMessageId when compaction arrives in tail", () => {
		const projector = createIncrementalViewProjector();
		const base: LhMessage[] = [
			userMsg("u1", "First turn"),
			assistantMsg("a1", [{ type: "text", text: "First reply" }]),
			userMsg("u2", "Second turn"),
			assistantMsg("a2", [{ type: "text", text: "Second reply" }]),
		];

		const before = projector.project(base, []);
		assert.deepEqual(before, projectView(base));
		const u1View = before[0]!;
		const a1View = before[1]!;

		const compaction = markerMsg("cmp1", "compaction", "Summary of first turn", {
			firstKeptMessageId: "u2",
			tokensBefore: 1000,
		});
		const after = projector.project(base, [compaction]);
		assert.deepEqual(after, projectView([...base, compaction]));
		assert.equal(after[0], u1View);
		assert.equal(after[1], a1View);
		assert.equal(after[2]!.parts[0]!.type, "data-compaction-cut");
		assert.deepEqual(after[3], before[2], "kept message after cut matches projectView");
	});

	it("preserves earlier settled groups when tail assistant message joins an unclosed assistant group in base", () => {
		const projector = createIncrementalViewProjector();
		const base: LhMessage[] = [
			userMsg("u1", "First"),
			assistantMsg("a1", [{ type: "text", text: "Part 1" }]),
		];
		const before = projector.project(base, []);
		const u1View = before[0]!;
		const a1View = before[1]!;

		const tail: LhMessage[] = [assistantMsg("a2", [{ type: "text", text: "Part 2" }])];
		const after = projector.project(base, tail);
		assert.deepEqual(after, projectView([...base, ...tail]));
		assert.equal(after[0], u1View);
		assert.notEqual(after[1], a1View);
		assert.equal(a1View.parts.filter((p) => p.type === "text").length, 1);
		assert.equal(after[1]!.parts.filter((p) => p.type === "text").length, 2);
	});

	it("SessionModel.getState() keeps settled message identities across streaming message_update flushes", async () => {
		const initialMessages: LhMessage[] = [
			userMsg("u1", "What is a derivative?"),
			assistantMsg("a1", [{ type: "text", text: "Rate of change." }]),
		];

		const encoder = new TextEncoder();
		const streamBody = [
			`data: ${JSON.stringify({ type: "message_start", message: assistantMsg("s1", []) })}\n\n`,
			`data: ${JSON.stringify({ type: "message_update", message: assistantMsg("s1", [{ type: "text", text: "Think of slope" }]) })}\n\n`,
			`data: ${JSON.stringify({ type: "message_update", message: assistantMsg("s1", [{ type: "text", text: "Think of slope of a tangent." }]) })}\n\n`,
			`data: ${JSON.stringify({ type: "message_end", message: assistantMsg("s1", [{ type: "text", text: "Think of slope of a tangent." }]) })}\n\n`,
			`data: ${JSON.stringify({ type: "done" })}\n\n`,
		].join("");

		let streamFetches = 0;
		let postTurnReconcileStarted = false;
		const streamingSnapshots: ReturnType<SessionModel["getState"]>[] = [];
		let model!: SessionModel;
		model = new SessionModel({
			chatId: "chat-inc-test",
			initialMessages,
			onChange: () => {
				const state = model.getState();
				if (state.status === "streaming" && !postTurnReconcileStarted) {
					streamingSnapshots.push(state);
				}
			},
			fetch: async (input) => {
				const url = String(input);
				if (url.endsWith("/stream")) {
					streamFetches++;
					return new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(encoder.encode(streamBody));
								controller.close();
							},
						}),
						{ status: 200, headers: { "content-type": "text/event-stream" } },
					);
				}
				if (streamFetches === 0) {
					return Response.json({
						turnInFlight: true,
						messages: [...initialMessages, userMsg("u2", "More")],
					});
				}
				postTurnReconcileStarted = true;
				return Response.json({
					turnInFlight: false,
					messages: [
						...initialMessages,
						userMsg("u2", "More"),
						assistantMsg("a2", [{ type: "text", text: "Think of slope of a tangent." }]),
					],
				});
			},
		});

		const initialView = model.getState().messages;
		assert.equal(initialView.length, 2);

		await model.send({ type: "text", text: "More" });

		const chunkSnapshots = streamingSnapshots.filter((s) => s.messages.length === 4);
		assert.ok(chunkSnapshots.length >= 3, "observed multiple streaming message_update snapshots");
		const firstStreaming = chunkSnapshots[0]!;
		for (const state of chunkSnapshots.slice(1)) {
			assert.equal(state.messages[0], firstStreaming.messages[0], "first user message keeps === identity across chunks");
			assert.equal(state.messages[1], firstStreaming.messages[1], "first assistant message keeps === identity across chunks");
			assert.equal(state.messages[2], firstStreaming.messages[2], "second user message keeps === identity across chunks");
		}
	});
});
