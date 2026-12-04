import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractSessionQuestions } from "@/components/session-outline";
import type { LhViewMessage } from "@/src/core";

describe("extractSessionQuestions", () => {
	it("indexes Practice pose cards with conclude badges, drops voided poses, and preserves Teach cards", () => {
		const messages = [
			{
				id: "m1",
				role: "assistant",
				parts: [
					{
						type: "tool-quiz",
						toolCallId: "q1",
						state: "output-available",
						output: { kind: "quiz", questionText: "What is 2+2?", correct: true },
					},
					{
						type: "tool-practice_check",
						toolCallId: "pc1",
						state: "output-available",
						input: { topic: "Mod arithmetic", statement: "Check $4 \\equiv 0 \\pmod 2$" },
					},
					{
						type: "tool-conclude",
						toolCallId: "c1",
						state: "output-available",
						input: { outcome: "solved" },
					},
					{
						type: "tool-problem",
						toolCallId: "p_void",
						state: "output-available",
						input: { statement: "Bad question to void" },
					},
					{
						type: "tool-conclude",
						toolCallId: "c_void",
						state: "output-available",
						input: { outcome: "voided" },
					},
					{
						type: "tool-practice_match",
						toolCallId: "pm1",
						state: "input-available",
						input: { statement: "Match categories" },
					},
				],
			},
		] as unknown as LhViewMessage[];

		const items = extractSessionQuestions(messages);
		assert.deepEqual(
			items.map((it) => ({ cardId: it.cardId, kindLabel: it.kindLabel, badge: it.badge, excerpt: it.excerpt })),
			[
				{ cardId: "q1", kindLabel: "Check", badge: "correct", excerpt: "What is 2+2?" },
				{ cardId: "pc1", kindLabel: "Check #1", badge: "solved", excerpt: "Mod arithmetic" },
				{ cardId: "pm1", kindLabel: "Match #2", badge: undefined, excerpt: "Match categories" },
			],
		);
	});

	it("maps Practice conclude outcomes to readable outline badges", () => {
		const messages = [
			{
				id: "m2",
				role: "assistant",
				parts: [
					{ type: "tool-problem", toolCallId: "p1", state: "output-available", input: { topic: "Cosets" } },
					{ type: "tool-conclude", toolCallId: "c1", state: "output-available", input: { outcome: "solvedWithHints" } },
					{ type: "tool-practice_check", toolCallId: "pc2", state: "output-available", input: { topic: "Sylow" } },
					{ type: "tool-conclude", toolCallId: "c2", state: "output-available", input: { outcome: "movedOn" } },
					{ type: "tool-practice_code", toolCallId: "pcode1", state: "output-available", input: { topic: "GCD" } },
					{ type: "tool-conclude", toolCallId: "c3", state: "output-available", input: { outcome: "surrendered" } },
				],
			},
		] as unknown as LhViewMessage[];

		const items = extractSessionQuestions(messages);
		assert.deepEqual(
			items.map((it) => ({ cardId: it.cardId, badge: it.badge })),
			[
				{ cardId: "p1", badge: "hints" },
				{ cardId: "pc2", badge: "moved on" },
				{ cardId: "pcode1", badge: "surrendered" },
			],
		);
	});
});
