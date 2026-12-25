/**
 * The UI parse seam — parse, don't cast (the rule born of the 2026-09-12
 * live crashes).
 *
 * WHY THIS EXISTS. Validation IS first at the model-facing boundary — pi
 * validates arguments against the tool's TypeBox schema before execute,
 * and the authoring refinements run in the execute seam; a failure
 * returns to the model as an error tool result, same turn. But the same bytes have two other consumers, and there they
 * exist UNVALIDATED BY DESIGN:
 *
 *   - the live wire streams raw tool-input deltas while the model is still
 *     typing the call (validation cannot run before the call is complete);
 *   - the transcript keeps the raw input of REJECTED calls too (transcript
 *     honesty + the replay invariant: every toolCall followed by a result).
 *
 * So invalid input is always observable, and part STATES carry the verdict
 * (input-streaming = partial, input-available = validated, output-error =
 * garbage). The flaw that made the crashes possible: consumers trusted
 * those shapes via TypeScript CASTS — `part.input as X` is a compile-time
 * lie the checker believes, with no runtime check behind it.
 *
 * THE RULE (mechanical, not vigilance): model-authored INPUT is consumed
 * only through these parsers, each running the SAME TypeBox schema the model
 * faced — boundary-valid ⇔ consumer-parseable, structurally. Server- and
 * learner-authored OUTPUT stays trusted (our own code authors it: the
 * execute acks, the learner's buildAnswer). A parse failure renders the
 * quiet fallback, never a crash.
 */

import { Value } from "typebox/value";
import type { TSchema } from "typebox";
import { quizDisplayInputSchema, askInputSchema, askOptionProblems, quizInputProblems, explainInputProblems, explainDisplayInputSchema, type AskToolInput, type QuizToolInput, type ExplainToolInput } from "./question-core.ts";
import { repairMathForDisplay } from "./math-delims.ts";
import { healEncodedArguments } from "./argument-heal.ts";
import { CODE_EXERCISE_TOOL, codeExerciseDisplayInputSchema, codeExerciseInputProblems, type CodeExerciseDisplayInput } from "./code-exercise.ts";
import { probeDoneInputSchema, type ProbeDoneInput } from "./contracts/probe.ts";
import { readPluginQuestionSnapshot, type PluginQuestionSnapshot } from "./plugin-questions.ts";
import {
	practiceCheckInputProblems,
	practiceCheckInputSchema,
	practiceCodeInputProblems,
	practiceCodeInputSchema,
	practiceMatchInputProblems,
	practiceMatchInputSchema,
	repairPracticeCheckDisplay,
	repairPracticeCodeDisplay,
	repairPracticeMatchDisplay,
	type PracticeCheckInput,
	type PracticeCodeInput,
	type PracticeMatchInput,
} from "./practice-formats.ts";

/** View metadata, not model arguments, owns plugin question role/position. */
export function posedPluginQuestionOfPart(part: { pluginQuestion?: unknown }): PluginQuestionSnapshot | undefined {
	const annotation = part.pluginQuestion;
	if (!annotation || typeof annotation !== "object" || (annotation as { status?: unknown }).status !== "posed") return undefined;
	return readPluginQuestionSnapshot((annotation as { snapshot?: unknown }).snapshot) ?? undefined;
}

/** The pi-boundary parse step, mirrored here (live-smoke fix, 2026-09-26):
 *  pi-ai's validateToolArguments runs TypeBox's Value.Convert on the model's
 *  raw arguments before Value.Check — a correctAnswer sent as the NUMBER 17
 *  (what the live smoke's model actually emitted) converts to "17" at the
 *  boundary, so the tool poses the quiz fine. But the persisted record keeps
 *  the RAW arguments, so a parse seam that skips Convert would reject the
 *  exact input the boundary accepted — an invisible pending quiz and a
 *  learner lockout. Every display parse converts first, exactly like the
 *  boundary; Convert mutates, so the input is cloned before touching. */
function boundaryParse<T>(schema: TSchema, input: unknown): T | undefined {
	if (typeof input !== "object" || input === null) return undefined;
	const converted = structuredClone(input);
	Value.Convert(schema, converted);
	if (!Value.Check(schema, converted)) return undefined;
	return Value.Clean(schema, converted) as T;
}

/**
 * Quiz parse for DISPLAY: the shared authoring base, pre-refinement.
 * Both boundaries (the prober's quizInputBase, the teacher's quizInputObject
 * over base + optional nodeId) share THE SAME quizInputBase fields, so
 * anything that passed either boundary parses here; the teacher-only
 * `nodeId` is an unknown key Value.Clean strips (zod's old strip behavior,
 * kept so the display shape stays exactly what the dock always saw). This
 * is deliberately the LENIENT common core — the strict per-agent authoring
 * checks are the boundary's job — but it runs the shared grading
 * refinement (quizInputProblems) after Convert, mirroring the boundary's
 * full chain: pi accepts `correctAnswer: 17` structurally (Convert →
 * "17") and execute's refinement is what makes it a posed-or-rejected
 * call. The display parse follows the same order so an input that could
 * never have been posed (e.g. `correctAnswer: undefined`, which Convert
 * widens to "") renders as a quiet fallback, not a broken quiz.
 */
/** Shape parsing never repairs authored text. The dock builds its answer
 * data from this source copy; recovery belongs exclusively to presentation
 * (ToolContentResponse), never option identities, grading, or snapshots. */
export function parseQuizInput(input: unknown): QuizToolInput | undefined {
	// quizDisplayInputSchema (question-core, owner 2026-10-03): base + the
	// OPTIONAL `type` — new teach-phase records carry predict|check and the
	// dock renders/gates by it (normalizeQuizType at the read seam); old and
	// probe records carry none. nodeId stays an unknown key Value.Clean
	// strips, exactly as before.
	// The display mirror of the boundary heal (whitehead, 2026-10-09): the
	// record keeps RAW arguments, so the recorded `type: "\"predict\""`
	// wobble must heal HERE too or a posed quiz renders invisible (the
	// tool-parts law). healEncodedArguments is the same pure pass the
	// boundary's withArgumentHeal runs.
	const healedInput = healEncodedArguments(input, quizDisplayInputSchema);
	const cleaned = boundaryParse<QuizToolInput>(quizDisplayInputSchema, healedInput);
	if (!cleaned) return undefined;
	if (quizInputProblems(cleaned).length > 0) return undefined;
	return cleaned;
}

/**
 * Ask parse for DISPLAY: the full ask schema (options optional — free-text
 * mode is the options-less shape), plus the option-sanity refinement the
 * boundary enforced (askOptionProblems — duplicate values break the dock's
 * keying, so they parse to undefined exactly like the zod seam did).
 */
export function parseAskInput(input: unknown): AskToolInput | undefined {
	const cleaned = boundaryParse<AskToolInput>(askInputSchema, healEncodedArguments(input, askInputSchema));
	if (!cleaned) return undefined;
	if (askOptionProblems(cleaned.options ?? []).length > 0) return undefined;
	return cleaned;
}

/** Explain parse for DISPLAY: the display schema (base + OPTIONAL
 *  lenient `type`, exactly the quiz pattern — teach explain calls carry
 *  the role since 2026-10-09; the commitment refinement
 *  (explainInputProblems) mirrors the boundary chain). Both explain
 *  variants share the same fields; the teacher's nodeId is an unknown
 *  key Value.Clean strips, same as the quiz seam. */
export function parseExplainInput(input: unknown): ExplainToolInput | undefined {
	const cleaned = boundaryParse<ExplainToolInput>(explainDisplayInputSchema, healEncodedArguments(input, explainDisplayInputSchema));
	if (!cleaned) return undefined;
	if (explainInputProblems(cleaned).length > 0) return undefined;
	return cleaned;
}

/** Code-exercise parse for DISPLAY: the display schema (the tool's fields
 *  minus nodeId, which Value.Clean strips) after the boundary's heal, plus
 *  the authoring refinement. Math-escape repair covers the PROSE fields
 *  only — `starterCode` and `tests` are code, where a backslash is content
 *  (`"\n"` must not be "repaired"). */
export function parseCodeExerciseInput(input: unknown): CodeExerciseDisplayInput | undefined {
	const healed = healEncodedArguments(input, codeExerciseDisplayInputSchema);
	const cleaned = boundaryParse<CodeExerciseDisplayInput>(codeExerciseDisplayInputSchema, healed);
	if (!cleaned) return undefined;
	if (codeExerciseInputProblems(cleaned).length > 0) return undefined;
	return {
		...cleaned,
		question: repairMathForDisplay(cleaned.question),
		explanation: repairMathForDisplay(cleaned.explanation),
	};
}

/** One display-validity decision for dock authority and recovery. Does not
 * mutate the recorded input or invent missing authoring fields. Code
 * exercises are a fork tool upstream no longer ships, so their parse is
 * wired here too — the native question scan must still see them as
 * answerable. */
export function parseQuestionInput(tool: string, input: unknown): QuizToolInput | AskToolInput | ExplainToolInput | CodeExerciseDisplayInput | undefined {
	switch (tool) {
		case "quiz": case "probe": return parseQuizInput(input);
		case "explain": case "recall": return parseExplainInput(input);
		case "ask_user_question": return parseAskInput(input);
		case CODE_EXERCISE_TOOL: return parseCodeExerciseInput(input);
		default: return undefined;
	}
}

/** probe_done parse — the core-owned schema the tool itself declares. */
export function parseProbeDoneInput(input: unknown): ProbeDoneInput | undefined {
	return boundaryParse<ProbeDoneInput>(probeDoneInputSchema, input);
}

export function parsePracticeCheckInput(input: unknown): PracticeCheckInput | undefined {
	const healed = healEncodedArguments(input, practiceCheckInputSchema);
	const cleaned = boundaryParse<PracticeCheckInput>(practiceCheckInputSchema, healed);
	if (!cleaned) return undefined;
	if (practiceCheckInputProblems(cleaned).length > 0) return undefined;
	return repairPracticeCheckDisplay(cleaned);
}

/** Display-safe parser for client views where commitments (modelSolution, correctAnswer)
 *  are stripped while the problem is active. */
export function parsePracticeCheckPrompt(input: unknown): (Omit<PracticeCheckInput, "modelSolution" | "correctAnswer"> & Partial<Pick<PracticeCheckInput, "modelSolution" | "correctAnswer">>) | undefined {
	const full = parsePracticeCheckInput(input);
	if (full) return full;
	const healed = healEncodedArguments(input, practiceCheckInputSchema);
	if (!healed || typeof healed !== "object" || Array.isArray(healed)) return undefined;
	const r = healed as Record<string, unknown>;
	if (typeof r.statement !== "string" || !r.statement.trim() || !Array.isArray(r.options) || r.options.length < 2) return undefined;
	const stub = { ...r, modelSolution: typeof r.modelSolution === "string" && r.modelSolution.trim() ? r.modelSolution : "(hidden)", correctAnswer: r.correctAnswer ?? (r.options[0] as { value?: string; label?: string })?.value ?? (r.options[0] as { label?: string })?.label ?? "a" };
	const parsed = parsePracticeCheckInput(stub);
	if (!parsed) return undefined;
	const { modelSolution: _m, correctAnswer: _c, ...rest } = parsed;
	void _m; void _c;
	return { ...rest, ...(typeof r.modelSolution === "string" ? { modelSolution: parsed.modelSolution } : {}), ...(r.correctAnswer !== undefined ? { correctAnswer: parsed.correctAnswer } : {}) };
}

export function parsePracticeMatchInput(input: unknown): PracticeMatchInput | undefined {
	const healed = healEncodedArguments(input, practiceMatchInputSchema);
	const cleaned = boundaryParse<PracticeMatchInput>(practiceMatchInputSchema, healed);
	if (!cleaned) return undefined;
	if (practiceMatchInputProblems(cleaned).length > 0) return undefined;
	return repairPracticeMatchDisplay(cleaned);
}

/** Display-safe parser for client views where commitments (modelSolution, correctMapping)
 *  are stripped while the problem is active. */
export function parsePracticeMatchPrompt(input: unknown): (Omit<PracticeMatchInput, "modelSolution" | "correctMapping"> & Partial<Pick<PracticeMatchInput, "modelSolution" | "correctMapping">>) | undefined {
	const full = parsePracticeMatchInput(input);
	if (full) return full;
	const healed = healEncodedArguments(input, practiceMatchInputSchema);
	if (!healed || typeof healed !== "object" || Array.isArray(healed)) return undefined;
	const r = healed as Record<string, unknown>;
	if (typeof r.statement !== "string" || !r.statement.trim() || !Array.isArray(r.categories) || !Array.isArray(r.items) || r.categories.length < 2 || r.items.length < 2) return undefined;
	const defaultCat = (r.categories[0] as { id?: string })?.id?.trim();
	if (typeof defaultCat !== "string" || !defaultCat) return undefined;
	const stubMapping: Record<string, string> = {};
	for (const it of r.items) {
		const id = (it as { id?: string })?.id?.trim();
		if (typeof id === "string" && id) stubMapping[id] = defaultCat;
	}
	const stub = { ...r, modelSolution: typeof r.modelSolution === "string" && r.modelSolution.trim() ? r.modelSolution : "(hidden)", correctMapping: r.correctMapping ?? stubMapping };
	const parsed = parsePracticeMatchInput(stub);
	if (!parsed) return undefined;
	const { modelSolution: _m, correctMapping: _c, ...rest } = parsed;
	void _m; void _c;
	return { ...rest, ...(typeof r.modelSolution === "string" ? { modelSolution: parsed.modelSolution } : {}), ...(r.correctMapping !== undefined ? { correctMapping: parsed.correctMapping } : {}) };
}

export function parsePracticeCodeInput(input: unknown): PracticeCodeInput | undefined {
	const healed = healEncodedArguments(input, practiceCodeInputSchema);
	const cleaned = boundaryParse<PracticeCodeInput>(practiceCodeInputSchema, healed);
	if (!cleaned) return undefined;
	if (practiceCodeInputProblems(cleaned).length > 0) return undefined;
	return repairPracticeCodeDisplay(cleaned);
}

/** Display-safe parser for client views where modelSolution is stripped while active. */
export function parsePracticeCodePrompt(input: unknown): (Omit<PracticeCodeInput, "modelSolution"> & Partial<Pick<PracticeCodeInput, "modelSolution">>) | undefined {
	const full = parsePracticeCodeInput(input);
	if (full) return full;
	if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
	const r = input as Record<string, unknown>;
	if (typeof r.statement !== "string" || !r.statement.trim()) return undefined;
	const stub = { ...r, modelSolution: typeof r.modelSolution === "string" && r.modelSolution.trim() ? r.modelSolution : "(hidden)" };
	const parsed = parsePracticeCodeInput(stub);
	if (!parsed) return undefined;
	const { modelSolution: _m, ...rest } = parsed;
	void _m;
	return { ...rest, ...(typeof r.modelSolution === "string" ? { modelSolution: parsed.modelSolution } : {}) };
}