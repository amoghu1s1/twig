/**
 * answers — the learner's answer to ANY native question tool.
 */

import { compactAnswerForModel, type QuestionAnswerData } from "./question-core.ts";

export type AnswerData = QuestionAnswerData;

/** The MODEL-VISIBLE form of an answer — only what the learner added. */
export function compactAnswer(answer: AnswerData): Record<string, unknown> {
	return compactAnswerForModel(answer);
}
