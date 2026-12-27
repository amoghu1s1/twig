import test from "node:test";
import assert from "node:assert/strict";
import { inspectSessionNudges } from "../src/core/framework.ts";

test("inspectSessionNudges triggers on miss, don't know, fragile pass, and failed code test, and clears after log_error", () => {
	const missed = [
		{ role: "toolResult", toolName: "quiz", isError: false, details: { kind: "quiz", correct: false, confidence: 70, confidenceTouched: true } },
	];
	const n1 = inspectSessionNudges(missed, "relational_map", false);
	assert.match(n1.pendingErrorLogReason ?? "", /missed/);
	assert.equal(n1.answeredChecks, 1);
	assert.equal(n1.suggestArtifactSave, false);

	const cleared = [
		...missed,
		{ role: "assistant", content: [{ type: "toolCall", name: "learning_path_log_error" }] },
		{ role: "toolResult", toolName: "learning_path_log_error", isError: false, details: { errorId: "err-1" } },
	];
	assert.equal(inspectSessionNudges(cleared, "relational_map", false).pendingErrorLogReason, null);

	// Untouched 50% default must NOT trigger fragile pass nudge; touched 50% MUST trigger it.
	const untouched50 = [
		{ role: "toolResult", toolName: "quiz", isError: false, details: { kind: "quiz", correct: true, confidence: 50, confidenceTouched: false, options: [1, 2, 3, 4] } },
	];
	assert.equal(inspectSessionNudges(untouched50, "none", false).pendingErrorLogReason, null);

	const touched50 = [
		{ role: "toolResult", toolName: "quiz", isError: false, details: { kind: "quiz", correct: true, confidence: 50, confidenceTouched: true, options: [1, 2, 3, 4] } },
	];
	assert.match(inspectSessionNudges(touched50, "none", false).pendingErrorLogReason ?? "", /low confidence/);

	// Failed coding test triggers error-log nudge; 3+ checks without saved artifact triggers save nudge.
	const codingFail = [
		{ role: "toolResult", toolName: "quiz", isError: false, details: { kind: "quiz", correct: true } },
		{ role: "toolResult", toolName: "quiz", isError: false, details: { kind: "quiz", correct: true } },
		{ role: "toolResult", toolName: "coding_question", isError: false, details: { kind: "plugin-question", grading: { result: { status: "failed" } } } },
	];
	const nCoding = inspectSessionNudges(codingFail, "relational_map", false);
	assert.match(nCoding.pendingErrorLogReason ?? "", /failed tests/);
	assert.equal(nCoding.suggestArtifactSave, true);
	assert.equal(inspectSessionNudges(codingFail, "relational_map", true).suggestArtifactSave, false);
});
