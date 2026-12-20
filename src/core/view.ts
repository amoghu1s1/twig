/**
 * THE VIEW MODEL (Wave D, owner-approved 2026-09-26): the client's transcript
 * view — native record messages (+ the live turn's working messages) grouped
 * into today's exact render shape. The golden master is the pre-Wave-D UI
 * (owner fork 1): everything the agent produces is ONE continuous document
 * per run — step separators between the loop's steps, artifact and answered
 * cards inline, the teacher's reaction continuing below an answered quiz.
 *
 * This is the grouping canon of the deleted server-side projection
 * (core/projection.ts, Wave B), moved client-side, app-owned, with zero AI-SDK
 * types — plus the LIVE-TURN layer the projection never had: mid-turn tool
 * execution states (input-streaming → input-available/output-error/output),
 * so the dock mounts only after a call clears the validation boundary
 * (tool_execution_end) and the shimmer names the running activity.
 *
 * GROUPING RULE: one assistant view message per GROUP — consecutive assistant
 * + toolResult messages, bounded by user/marker messages; toolResults attach
 * to the tool part of their call (searching backward — an answered quiz's
 * result lands on the part that asked it, even turns later); a group's id is
 * its FIRST assistant message's id.
 *
 * Plan blocks: a plan-block marker has no message of its own — its data part
 * splices into the preceding assistant group, IN FLOW right after the last
 * successful plan_init call (the presentation moment).
 *
 * Question tools on the wire (owner fork 2): the agent's closing
 * tool_execution_end carries the in-memory "Question posed" placeholder —
 * projectView IGNORES clean question executions (the part stays
 * input-available; the learner's answer arrives as a real toolResult). The
 * placeholder never persists, so settled records never see it.
 *
 * Pure and deterministic: client-safe (no node deps), same input → same view.
 */

import type { AssistantMessage, ImageContent, ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMarkerMessage, LhMessage } from "./native-messages.ts";
import { activeProblemOf, isPracticePoseTool, modelSolutionForConclude, nativePoseBlocked, PRACTICE_CONCLUDE_TOOL, problemInputForConclude, SEND_TO_USER_TOOL, sendToUserText, pluginQuestionResultMatches } from "./native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionCancellation, type PluginQuestionAnnotationRead } from "./plugin-questions.ts";
import { pluginProblemForCall, type PluginProblemSnapshot } from "./plugin-problems.ts";
import { activeCompactionOf, type CompactionDetails } from "./compaction.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import type { SubagentArtifactData, SubagentResultMeta } from "./contracts/jobs.ts";
import type { PlanBlockData } from "./contracts/chat.ts";
import { imageUrl } from "./images.ts";

/** One projected transcript part consumed by host renderers and phase/input
 * scanners. type selects the part vocabulary; common fields are optional
 * because text, tools and data parts carry different payloads. Additional
 * fields remain unknown through the index signature and require narrowing. */
export interface LhViewPart extends Record<string, unknown> {
	type: string;
	id?: string;
	text?: string;
	state?: string;
	toolCallId?: string;
	/** Native location, retained across display grouping (client-only). */
	sourceMessageId?: string;
	sourceContentIndex?: number;
	/** Must be selected before any generic tool renderer; never a raw trace. */
	pluginQuestion?: Exclude<PluginQuestionAnnotationRead, { status: "absent" }>;
	pluginProblem?: PluginProblemSnapshot;
	input?: unknown;
	output?: unknown;
	/** Native result images, separate from the tool's presentation metadata. */
	images?: ImageContent[];
	rawInput?: unknown;
	errorText?: string;
	/** Native result retained for public plugin renderers and readable fallbacks. */
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
	data?: unknown;
}

/** A view message: user (bubble) or assistant (one continuous run). */
export interface LhViewMessage {
	id: string;
	role: "user" | "assistant";
	parts: LhViewPart[];
	/** The subagentResult meta the steer cards read (marker details). */
	metadata?: unknown;
}

/** A tool call's live execution outcome (from tool_execution_end). */
export interface LiveExecution {
	isError: boolean;
	/** The clean result's details payload (the card's output). */
	output?: unknown;
	/** Native tool-result image blocks, kept separate from presentation metadata. */
	images?: ImageContent[];
	/** The failure text (output-error parts). */
	errorText?: string;
	result?: Pick<ToolResultMessage, "content" | "details" | "isError">;
}

/** The live turn's execution layer, maintained by the session hook. */
export interface LiveTurnState {
	/** toolCallId → its execution outcome seen so far. */
	executions: ReadonlyMap<string, LiveExecution>;
	/** True while the turn runs — calls with no execution yet render
	 *  input-streaming (the shimmer); settled dangling calls render
	 *  input-available (the dock mounts from the record). */
	inFlight: boolean;
	/** Ids of the messages THIS consume is streaming (optimistic round 3,
	 *  2026-10-02): an arrived-but-empty streaming message projects one
	 *  empty reasoning part — the thinking row — so the placeholder's
	 *  handoff is seamless; settled empty messages stay hidden. */
	streamingIds: ReadonlySet<string>;
}

function textPart(text: string): LhViewPart {
	return { type: "text", text, state: "done" };
}

/** The result a tool part should show, from a native toolResult. */
function applyResult(part: LhViewPart, result: ToolResultMessage): void {
	const images = nativeImageContent(result.content);
	if (images.length) part.images = images;
	else delete part.images;
	if (part.pluginQuestion) {
		// Authored payload/error prose must never escape through generic trace.
		if (result.isError) { part.state = "output-error"; return; }
		part.state = "output-available";
		part.output = result.details;
		return;
	}
	part.result = { content: result.content, details: result.details, isError: result.isError };
	if (result.isError) {
		part.state = "output-error";
		part.rawInput = part.input;
		const text = result.content.find((c) => c.type === "text");
		part.errorText = text && text.type === "text" ? text.text : "The tool call failed.";
	} else {
		part.state = "output-available";
		part.output = result.details ?? (images.length ? { text: result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n") } : result.details);
	}
}

/** Native image content is already stored in the record. Project references
 *  to those strings, not another base64 copy inside a tool's details object. */
export function nativeImageContent(content: unknown): ImageContent[] {
	if (!Array.isArray(content)) return [];
	return content.flatMap((value) => {
		const c = value as Partial<ImageContent> | null;
		return c?.type === "image" && typeof c.data === "string" && c.data.length > 0 && typeof c.mimeType === "string"
			? [{ type: "image" as const, data: c.data, mimeType: c.mimeType }]
			: [];
	});
}

/** Does this assistant group carry a successful plan_init (the splice target)? */
function lastSuccessfulPlanInit(parts: LhViewPart[]): number {
	let idx = -1;
	parts.forEach((p, i) => {
		if (p.type !== "tool-plan_init") return;
		const ok = (p.output as { ok?: unknown } | undefined)?.ok;
		if (ok === true) idx = i;
	});
	return idx;
}

const EMITTING_USER_MARKERS = new Set<string>([
	"graph-context",
	"mistakes-context",
	"probe-handoff",
	"subagent-steer",
	"subagent-abort",
	"plugin-problem-submission",
	"practice-thinking",
	"practice-structured-submit",
	"practice-next",
	"reading-discussion",
	"compaction",
]);

function collectOutputErrors(messages: readonly LhMessage[]): Map<string, ToolResultMessage> {
	const outputErrors = new Map<string, ToolResultMessage>();
	for (const message of messages) {
		if (message.role === "toolResult" && message.toolName === SEND_TO_USER_TOOL && message.isError) {
			outputErrors.set(message.toolCallId, message);
		}
	}
	return outputErrors;
}

function findToolPartEntry(
	out: readonly LhViewMessage[],
	result: LhMessage & ToolResultMessage,
): { viewIndex: number; part: LhViewPart } | undefined {
	for (let i = out.length - 1; i >= 0; i--) {
		// NEWEST-FIRST part scan within a group (the Lacan heal, 2026-10-04):
		// a result pairs with the most RECENT call carrying its id. Unique
		// ids (the uniquifier guarantees them for new turns) make scan order
		// irrelevant; for legacy duplicate-id records (DeepSeek's per-response
		// `call_0`) this routes each answer to its own call instead of letting
		// a later result overwrite an earlier question's card.
		const parts = out[i]!.parts;
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p]!;
			if (!part.type.startsWith("tool-") || part.toolCallId !== result.toolCallId) continue;
			if (part.pluginQuestion) {
				const occurrence = {
					messageId: part.sourceMessageId!,
					contentIndex: part.sourceContentIndex!,
					toolCallId: part.toolCallId!,
					toolName: part.type.slice(5),
				};
				if (pluginQuestionResultMatches(result, occurrence, part.pluginQuestion) || (result.isError && part.pluginQuestion.status !== "posed")) {
					return { viewIndex: i, part };
				}
				continue;
			}
			if (!result.lhQuestionOccurrence && !readPluginQuestionCancellation(result.details)) {
				return { viewIndex: i, part };
			}
		}
	}
	return undefined;
}

interface ProjectionTracker {
	onPushView(viewIndex: number, baseIndex: number, isCompactionCut: boolean): void;
	onMutateView(viewIndex: number, baseIndex: number): void;
	onSkippedAssistantWithOpenGroup(baseIndex: number): void;
}

function projectRange(
	messages: readonly LhMessage[],
	startIndex: number,
	live: LiveTurnState | undefined,
	out: LhViewMessage[],
	compaction: (LhMarkerMessage & { details: CompactionDetails }) | null,
	outputErrors: ReadonlyMap<string, ToolResultMessage>,
	tracker?: ProjectionTracker,
): LhViewMessage[] {
	const lastAssistant = (): LhViewMessage | undefined => {
		const last = out[out.length - 1];
		return last && last.role === "assistant" ? last : undefined;
	};

	const activePoseId = activeProblemOf(messages)?.toolCallId ?? null;
	for (let mi = startIndex; mi < messages.length; mi++) {
		const m = messages[mi]!;
		const role = (m as { role?: string }).role;

		if (compaction && m.id === compaction.details.firstKeptMessageId) {
			const vIdx = out.length;
			out.push({
				id: `cut_${compaction.id}`,
				role: "user",
				parts: [
					{
						type: "data-compaction-cut",
						id: `cc_${compaction.id}`,
						data: { content: compaction.content, details: compaction.details },
					},
				],
			});
			tracker?.onPushView(vIdx, mi, true);
		}

		if (role === "user") {
			// Session-attachment ids ride a data part; a legacy inline image
			// block projects as a native image part (kept in send order).
			const content = m.content as string | Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
			const parts: LhViewPart[] = [];
			if (typeof content === "string") parts.push(textPart(content));
			else {
				content.forEach((c, i) => {
					if (c.type === "text") parts.push({ ...textPart(c.text ?? ""), id: `${m.id}-t${i}` });
					else if (c.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string") {
						parts.push({ type: "image", id: `${m.id}-i${i}`, url: imageUrl({ type: "image", mimeType: c.mimeType, data: c.data }), alt: "Attached image" });
					}
				});
			}
			const attachmentIds = (m as LhMessage).attachmentIds;
			if (attachmentIds?.length) parts.push({ type: "data-attachments", data: { ids: attachmentIds } });
			const vIdx = out.length;
			out.push({ id: m.id, role: "user", parts });
			tracker?.onPushView(vIdx, mi, false);
			continue;
		}

		if (role === "custom") {
			const marker = m as LhMarkerMessage;
			if (marker.customType === "plan-block") {
				const group = out[out.length - 1];
				const prevPartsLen = group?.parts.length ?? 0;
				projectMarker(marker, out);
				if (group && group.parts.length !== prevPartsLen) {
					tracker?.onMutateView(out.length - 1, mi);
				}
			} else {
				const prevLen = out.length;
				projectMarker(marker, out);
				if (out.length > prevLen) {
					tracker?.onPushView(prevLen, mi, false);
				}
			}
			continue;
		}

		if (role === "toolResult") {
			const entry = findToolPartEntry(out, m as LhMessage & ToolResultMessage);
			applyResultTo(entry?.part, m as ToolResultMessage);
			if (entry) {
				tracker?.onMutateView(entry.viewIndex, mi);
			}
			continue;
		}

		if (role === "assistant") {
			const assistant = m as AssistantMessage;
			// OWNER RULING (2026-09-26): reasoning ALWAYS renders above the
			// message it belongs to. Providers emit trailing reasoning tokens
			// (GLM fires a final reasoning burst after the answer), which
			// lands the thinking block AFTER the text in the persisted
			// content — presenting arrival order verbatim put the reasoning
			// UNDER the message. The view canon owns presentation order:
			// stable-partition each assistant message, reasoning parts first
			// (their own order kept), then everything else.
			const rest: LhViewPart[] = [];
			const reasoning: LhViewPart[] = [];
			let textN = 0;
			let reasoningN = 0;
			// LIVE IS POSITIVE EVIDENCE (owner, 2026-10-05): a call renders
			// live ONLY when its own message is streaming THIS turn — session
			// busyness alone can never resurrect a settled call (the practice
			// bug: a thinking submission flipped the POSE turn's problem call
			// back to a spinner mid-transcript; live cards belong at the
			// bottom, and this gate is what puts them there by construction).
			const streamingMessage = live?.streamingIds.has(m.id) === true;
			for (const [contentIndex, block] of assistant.content.entries()) {
				if (block.type === "text") {
					rest.push({ type: "text", id: `${m.id}-t${textN++}`, text: block.text, state: "done" });
				} else if (block.type === "thinking") {
					reasoning.push({ type: "reasoning", id: `${m.id}-r${reasoningN++}`, text: block.thinking, state: "done" });
				} else if (block.type === "toolCall") {
					const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
					if (annotation.status !== "absent") {
						// Source position, not reasoning-partitioned/grouped view index.
						rest.push({ type: `tool-${block.name}`, toolCallId: block.id,
							sourceMessageId: m.id, sourceContentIndex: contentIndex, pluginQuestion: annotation,
							state: nativePoseBlocked(m, messages.slice(mi + 1)) ? "output-error" : annotation.status === "posed" ? "input-available" : streamingMessage ? "input-streaming" : "output-error" });
						continue;
					}
					const part = toolPartOf(block, live, streamingMessage);
					if (isPracticePoseTool(block.name) && block.id === activePoseId && part.input && typeof part.input === "object" && !Array.isArray(part.input)) {
						const { modelSolution: _m, correctAnswer: _a, correctMapping: _cm, ...stripped } = part.input as Record<string, unknown>;
						void _m; void _a; void _cm;
						part.input = stripped;
					}
					const pluginProblem = pluginProblemForCall(messages, { messageId: m.id, contentIndex, toolCallId: block.id, toolName: block.name });
					if (pluginProblem) { part.pluginProblem = pluginProblem; part.input = pluginProblem.input; }
					if (
						(QUESTION_TOOLS as readonly string[]).includes(block.name) ||
						isPracticePoseTool(block.name) ||
						block.name === PRACTICE_CONCLUDE_TOOL ||
						block.name === "practice_summary"
					) {
						part.sourceMessageId = m.id;
						part.sourceContentIndex = contentIndex;
					}
					if (block.name === SEND_TO_USER_TOOL) {
						// Failed/aborted generations never execute their calls;
						// the provider error/abort UI already owns that outcome.
						if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
						const error = outputErrors.get(block.id);
						if (error) applyResult(part, error);
						if (part.state === "output-error") {
							rest.push(part);
						} else {
							const text = sendToUserText(block);
							if (text !== undefined) {
								rest.push({ type: "text", id: `${m.id}-t${textN++}`, text, state: "done" });
							}
						}
						// No live tool card or acknowledgement: this channel is
						// ordinary prose, including while its arguments stream.
						continue;
					}
					// The conclusion's reveal join (owner round, 2026-10-05): the
					// hero of a conclude card is the modelSolution committed at POSE
					// time — a record fold, enriched here so the card renders pure.
					if (block.name === PRACTICE_CONCLUDE_TOOL) {
						part.reveal = modelSolutionForConclude(messages, block.id);
						part.problemInput = problemInputForConclude(messages, block.id);
					}
					rest.push(part);
				}
			}
			const parts: LhViewPart[] = [...reasoning, ...rest];
			if (parts.length === 0) {
				// An arrived-but-silent STREAMING message (owner, optimistic
				// round 3, 2026-10-02): the turn's first applied event can
				// carry empty content — project ONE empty reasoning part so
				// the message's ARRIVAL renders the thinking row (chat.tsx's
				// Reasoning isStreamings the last part: the same spinner +
				// shimmer as the placeholder it replaces — the handoff is
				// seamless and the two can never double). Settled empty
				// messages stay hidden (presentation-only).
				if (live?.streamingIds.has(m.id)) {
					parts.push({ type: "reasoning", id: `${m.id}-r0`, text: "", state: "done" });
				} else {
					if (out.length > 0 && out[out.length - 1]!.role === "assistant") {
						tracker?.onSkippedAssistantWithOpenGroup(mi);
					}
					continue;
				}
			}
			const group = lastAssistant();
			if (group) {
				// Same group: the step separator renders between the steps.
				group.parts.push({ type: "step-start", sourceMessageId: m.id }, ...parts);
				tracker?.onMutateView(out.length - 1, mi);
			} else {
				const vIdx = out.length;
				out.push({ id: m.id, role: "assistant", parts: [{ type: "step-start", sourceMessageId: m.id }, ...parts] });
				tracker?.onPushView(vIdx, mi, false);
			}
			continue;
		}
	}

	return out;
}

/** Project the native record (+ live turn working list) into the client's
 *  view messages. Pure: the same input always projects to the same list. */
export function projectView(messages: readonly LhMessage[], live?: LiveTurnState): LhViewMessage[] {
	// Output calls become text rather than tool parts, so read settled
	// failures up front: a failed call must retain the normal error path.
	const outputErrors = collectOutputErrors(messages);
	// The active compaction (owner round 14): the fold emits the CUT
	// DIVIDER — the longer, at-the-seam marker — immediately BEFORE the
	// first kept message, so the transcript shows exactly where history
	// was summarized away. Everything before it stays visible to the
	// user (full history is never hidden); only the MODEL's context jumps.
	const compaction = activeCompactionOf(messages);
	return projectRange(messages, 0, live, [], compaction, outputErrors);
}

interface BaseProjectionCache {
	base: readonly LhMessage[];
	baseView: LhViewMessage[];
	viewStartBaseIndex: number[];
	viewEndBaseIndex: number[];
	baseMessageIdToIndex: Map<string, number>;
	baseToolCallToIndex: Map<string, number>;
	compaction: (LhMarkerMessage & { details: CompactionDetails }) | null;
	cutBaseIndex: number;
	outputErrors: Map<string, ToolResultMessage>;
}

function assistantEmitsParts(
	assistant: AssistantMessage,
	live: LiveTurnState | undefined,
	outputErrors: ReadonlyMap<string, ToolResultMessage>,
): boolean {
	const id = (assistant as { id?: string }).id;
	if (id !== undefined && live?.streamingIds.has(id)) return true;
	for (const block of assistant.content) {
		if (block.type === "text" || block.type === "thinking") return true;
		if (block.type === "toolCall") {
			if (block.name !== SEND_TO_USER_TOOL) return true;
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") continue;
			if (outputErrors.has(block.id) || sendToUserText(block) !== undefined) return true;
		}
	}
	return false;
}

function buildBaseCache(
	base: readonly LhMessage[],
	prev: BaseProjectionCache | null,
): BaseProjectionCache {
	let common = 0;
	if (prev) {
		const limit = Math.min(prev.base.length, base.length);
		while (common < limit && prev.base[common] === base[common]) common++;
	}

	const canReusePrefix = prev !== null && common === prev.base.length;
	const suffix = canReusePrefix ? base.slice(common) : base;

	let k = 0;
	let restart = 0;
	let baseView: LhViewMessage[] = [];
	let viewStartBaseIndex: number[] = [];
	let viewEndBaseIndex: number[] = [];
	let baseMessageIdToIndex = new Map<string, number>();
	let baseToolCallToIndex = new Map<string, number>();
	let cutBaseIndex = -1;
	const compaction = activeCompactionOf(base);
	const outputErrors = canReusePrefix ? new Map(prev.outputErrors) : collectOutputErrors(base);

	if (canReusePrefix) {
		for (const m of suffix) {
			if (m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && m.isError) {
				outputErrors.set(m.toolCallId, m);
			}
		}
		if (suffix.length === 0) {
			return { ...prev, base };
		}
		const affected = computeAffectedBaseIndex(prev, suffix, undefined, outputErrors);
		({ k, restart } = findSafePrefixBoundary(prev, affected));
		baseView = prev.baseView.slice(0, k);
		viewStartBaseIndex = prev.viewStartBaseIndex.slice(0, k);
		viewEndBaseIndex = prev.viewEndBaseIndex.slice(0, k);
		if (restart > 0) {
			for (const [id, idx] of prev.baseMessageIdToIndex) {
				if (idx < restart) baseMessageIdToIndex.set(id, idx);
			}
			for (const [id, idx] of prev.baseToolCallToIndex) {
				if (idx < restart) baseToolCallToIndex.set(id, idx);
			}
			if (prev.cutBaseIndex !== -1 && prev.cutBaseIndex < restart && compaction?.id === prev.compaction?.id) {
				cutBaseIndex = prev.cutBaseIndex;
			}
		}
	}

	for (let mi = restart; mi < base.length; mi++) {
		const m = base[mi]!;
		if (typeof m.id === "string" && !baseMessageIdToIndex.has(m.id)) {
			baseMessageIdToIndex.set(m.id, mi);
		}
		if ((m as { role?: string }).role === "assistant") {
			for (const block of (m as AssistantMessage).content) {
				if (block.type === "toolCall" && !baseToolCallToIndex.has(block.id)) {
					baseToolCallToIndex.set(block.id, mi);
				}
			}
		}
	}

	const tracker: ProjectionTracker = {
		onPushView(viewIndex, baseIndex, isCompactionCut) {
			viewStartBaseIndex[viewIndex] = baseIndex;
			viewEndBaseIndex[viewIndex] = baseIndex;
			if (isCompactionCut && cutBaseIndex === -1) cutBaseIndex = baseIndex;
		},
		onMutateView(viewIndex, baseIndex) {
			if (baseIndex > (viewEndBaseIndex[viewIndex] ?? -1)) {
				viewEndBaseIndex[viewIndex] = baseIndex;
			}
		},
		onSkippedAssistantWithOpenGroup(baseIndex) {
			const lastIdx = baseView.length - 1;
			if (lastIdx >= 0 && baseIndex > (viewEndBaseIndex[lastIdx] ?? -1)) {
				viewEndBaseIndex[lastIdx] = baseIndex;
			}
		},
	};

	projectRange(base, restart, undefined, baseView, compaction, outputErrors, tracker);

	return {
		base,
		baseView,
		viewStartBaseIndex,
		viewEndBaseIndex,
		baseMessageIdToIndex,
		baseToolCallToIndex,
		compaction,
		cutBaseIndex,
		outputErrors,
	};
}

function computeAffectedBaseIndex(
	cache: BaseProjectionCache,
	tail: readonly LhMessage[],
	live: LiveTurnState | undefined,
	fullOutputErrors: ReadonlyMap<string, ToolResultMessage>,
): number {
	let affected = cache.base.length;

	const tailCompaction = activeCompactionOf(tail);
	if (tailCompaction) {
		if (cache.cutBaseIndex !== -1) {
			affected = Math.min(affected, cache.cutBaseIndex);
		}
		const newCutIdx = cache.baseMessageIdToIndex.get(tailCompaction.details.firstKeptMessageId);
		if (newCutIdx !== undefined) {
			affected = Math.min(affected, newCutIdx);
		}
	}

	if (live) {
		for (const id of live.streamingIds) {
			const idx = cache.baseMessageIdToIndex.get(id);
			if (idx !== undefined && idx < affected) affected = idx;
		}
		for (const toolCallId of live.executions.keys()) {
			const idx = cache.baseToolCallToIndex.get(toolCallId);
			if (idx !== undefined && idx < affected) affected = idx;
		}
	}

	for (const m of tail) {
		if ((m as { role?: string }).role === "toolResult") {
			const tr = m as ToolResultMessage;
			const idx = cache.baseToolCallToIndex.get(tr.toolCallId);
			if (idx !== undefined && idx < affected) affected = idx;
		}
	}

	const lastView = cache.baseView[cache.baseView.length - 1];
	if (lastView && lastView.role === "assistant") {
		const lastGroupStart = cache.viewStartBaseIndex[cache.baseView.length - 1]!;
		if (lastGroupStart < affected) {
			const effectiveCompaction = tailCompaction ?? (cache.cutBaseIndex === -1 ? cache.compaction : null);
			for (const m of tail) {
				if (effectiveCompaction && m.id === effectiveCompaction.details.firstKeptMessageId) {
					break;
				}
				const role = (m as { role?: string }).role;
				if (role === "user") break;
				if (role === "custom") {
					const customType = (m as LhMarkerMessage).customType;
					if (customType === "plan-block") {
						affected = Math.min(affected, lastGroupStart);
						break;
					}
					if (EMITTING_USER_MARKERS.has(customType)) break;
					continue;
				}
				if (role === "assistant") {
					if (assistantEmitsParts(m as AssistantMessage, live, fullOutputErrors)) {
						affected = Math.min(affected, lastGroupStart);
						break;
					}
				}
			}
		}
	}

	return affected;
}

function findSafePrefixBoundary(cache: BaseProjectionCache, affectedBaseIndex: number): { k: number; restart: number } {
	let k = cache.baseView.length;
	let restart = affectedBaseIndex;
	while (k > 0 && cache.viewEndBaseIndex[k - 1]! >= restart) {
		k--;
		const start = cache.viewStartBaseIndex[k]!;
		if (start < restart) restart = start;
	}
	return { k, restart };
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) return false;
	for (const item of a) if (!b.has(item)) return false;
	return true;
}

function mapsEqual(a: ReadonlyMap<string, LiveExecution>, b: ReadonlyMap<string, LiveExecution>): boolean {
	if (a.size !== b.size) return false;
	for (const [k, v] of a) {
		if (!b.has(k) || b.get(k) !== v) return false;
	}
	return true;
}

export interface IncrementalViewProjector {
	project(base: readonly LhMessage[], tail: readonly LhMessage[], live?: LiveTurnState): LhViewMessage[];
}

/**
 * Prefix-memoized view projector for SessionModel: caches the settled
 * `base` projection and metadata so updates to `tail` (e.g. streaming chunks)
 * preserve exact `===` object identity on all unaffected settled LhViewMessages
 * and their parts, while re-projecting from the exact affected boundary
 * whenever `tail` or `live` targets `base` or joins an unclosed assistant group.
 * Output is always deep-equal to `projectView([...base, ...tail], live)`.
 */
export function createIncrementalViewProjector(): IncrementalViewProjector {
	let cache: BaseProjectionCache | null = null;
	let lastTail: readonly LhMessage[] | null = null;
	let lastLiveActive = false;
	let lastStreamingIds = new Set<string>();
	let lastExecutions = new Map<string, LiveExecution>();
	let lastResult: LhViewMessage[] | null = null;

	return {
		project(base: readonly LhMessage[], tail: readonly LhMessage[], live?: LiveTurnState): LhViewMessage[] {
			const liveActive = live !== undefined;
			if (
				cache !== null &&
				cache.base === base &&
				lastTail === tail &&
				lastResult !== null &&
				lastLiveActive === liveActive &&
				(!live || (setsEqual(lastStreamingIds, live.streamingIds) && mapsEqual(lastExecutions, live.executions)))
			) {
				return lastResult;
			}

			if (cache === null || cache.base !== base) {
				cache = buildBaseCache(base, cache);
			}

			let outputErrors: ReadonlyMap<string, ToolResultMessage> = cache.outputErrors;
			let tailHasOutputError = false;
			for (const m of tail) {
				if (m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && m.isError) {
					tailHasOutputError = true;
					break;
				}
			}
			if (tailHasOutputError) {
				const merged = new Map(cache.outputErrors);
				for (const m of tail) {
					if (m.role === "toolResult" && m.toolName === SEND_TO_USER_TOOL && m.isError) {
						merged.set(m.toolCallId, m);
					}
				}
				outputErrors = merged;
			}

			const affected = computeAffectedBaseIndex(cache, tail, live, outputErrors);
			const { k, restart } = findSafePrefixBoundary(cache, affected);
			const out = cache.baseView.slice(0, k);

			if (tail.length > 0 || restart < base.length) {
				const fullMessages = tail.length === 0 ? base : [...base, ...tail];
				const compaction = activeCompactionOf(tail) ?? cache.compaction;
				projectRange(fullMessages, restart, live, out, compaction, outputErrors);
			}

			lastTail = tail;
			lastLiveActive = liveActive;
			lastStreamingIds = live ? new Set(live.streamingIds) : new Set();
			lastExecutions = live ? new Map(live.executions) : new Map();
			lastResult = out;
			return out;
		},
	};
}

/** The dock-owned tools: question tools (client-owned results — the dock
 *  mounts on the dangling call) and the practice pose (its ack is FINAL —
 *  details: null, never replaced — and the card + dock read the call's
 *  input; the placeholder must never flip the part to output-available).
 *  PRACTICE (2026-10-04): problem joins the placeholder fork; conclude is
 *  a NORMAL tool part (its result acks with no payload, details null —
 *  but the ConcludeCard reads the call's input, and output-available with
 *  output undefined renders fine). */
function isPlaceholderResultTool(name: string): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name) || isPracticePoseTool(name);
}

/** A tool call block → its view part, with the live execution layer.
 * `streamingMessage` — POSITIVE EVIDENCE (owner, 2026-10-05): this call's
 * own message is streaming THIS turn. The input-streaming shimmer keys on
 * it, never on session busyness: a call from a settled message can never
 * render live, whatever else is running. */
function toolPartOf(
	block: { id: string; name: string; arguments?: unknown },
	live: LiveTurnState | undefined,
	streamingMessage: boolean,
): LhViewPart {
	const part: LhViewPart = {
		type: `tool-${block.name}`,
		toolCallId: block.id,
		input: block.arguments,
	};
	const exec = live?.executions.get(block.id);
	const isQuestion = isPlaceholderResultTool(block.name);
	if (exec) {
		// Plugin/host renderers read the native content/details/isError, not
		// only the presentation `output`; live and restored parts must agree.
		if (exec.result) part.result = exec.result;
		if (exec.images?.length && (!isQuestion || exec.isError)) part.images = exec.images;
		if (exec.isError) {
			// An invalid call NEVER becomes input-available — the dock's mount
			// gate keys on the clean execution end (the live modal-realism
			// crash: a malformed quiz must never mount).
			part.state = "output-error";
			part.rawInput = block.arguments;
			part.errorText = exec.errorText ?? "The tool call failed.";
		} else if (isQuestion) {
			// Fork 2: the clean "Question posed" placeholder is IGNORED —
			// question tools are client-owned; the dock mounts on the clean
			// end, the answer arrives as a real toolResult.
			part.state = "input-available";
		} else {
			part.state = "output-available";
			part.output = exec.output;
		}
	} else {
		// No execution yet: live ONLY on positive evidence — the call's own
		// message is streaming this turn (its arguments may literally be
		// mid-write). Anything else is a dangling call from a settled
		// message — the dock's pending state, never a shimmer.
		part.state = streamingMessage ? "input-streaming" : "input-available";
	}
	return part;
}

function applyResultTo(part: LhViewPart | undefined, result: ToolResultMessage): void {
	if (part) {
		// Fork 2 (owner, Wave D): the clean "Question posed" placeholder
		// (details: null — tool-execute questionResult) is client-owned
		// question territory. The dock mounts on the dangling call; the
		// AnsweredCard renders only the learner's REAL answer (details set).
		// Flipping the part to output-available on the placeholder would hand
		// AnsweredCard a null and crash the render (the live crash, 2026-09-26).
		const tool = part.type.startsWith("tool-") ? part.type.slice("tool-".length) : part.type;
		const isQuestion = isPlaceholderResultTool(tool);
		if (!result.isError && ((isQuestion && result.details == null) || part.pluginProblem)) {
			// The placeholder fork (fork 2) stands: the clean pose/ask ack carries
			// no card data — NEVER output-available. But the call IS settled
			// (the practice bug, 2026-10-05: this early-return left the part on
			// whatever toolPartOf guessed, which mid-turn resurrected a settled
			// problem as a live spinner). input-available is the settled truth:
			// the ProblemCard reads the call's input, the dock keys on the
			// native fold — neither wants the ack's (null) payload.
			part.state = "input-available";
			return;
		}
		applyResult(part, result);
	}
	// A result with no visible part (e.g. a call whose assistant message
	// rendered nothing) is dropped from the view — the record keeps it.
}

/** A marker's projected message (handoff/steers) or splice (plan block). */
function projectMarker(marker: LhMarkerMessage, out: LhViewMessage[]): void {
	switch (marker.customType) {
		case "graph-context": {
			// The session's map context (owner, 2026-10-04): user-side —
			// a minimal collapsible card ABOVE the first user message;
			// never a text bubble (scaffolding, like the thinking card).
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-graph-context", id: `gc_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "mistakes-context": {
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-mistakes-context", id: `mc_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "probe-handoff": {
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-probe-handoff", id: `ph_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "subagent-steer": {
			const meta = marker.details as SubagentResultMeta;
			const artifact = marker.details as {
				kind: SubagentArtifactData["kind"];
				result: SubagentArtifactData["result"];
				ui?: SubagentArtifactData["ui"];
			};
			out.push({
				id: marker.id,
				role: "user",
				metadata: { subagentResult: meta },
				parts: [
					textPart(marker.content),
					{
						type: "data-subagent-artifact",
						id: `sa_${marker.id}`,
						data: { kind: artifact.kind, result: artifact.result, ui: artifact.ui },
					},
				],
			});
			return;
		}
		case "subagent-abort": {
			const meta = marker.details as SubagentResultMeta & { aborted: true };
			out.push({
				id: marker.id,
				role: "user",
				metadata: { subagentResult: meta },
				parts: [textPart(marker.content), { type: "data-subagent-aborted", id: `sa_${marker.id}`, data: meta }],
			});
			return;
		}
		case "plugin-problem-submission": {
			out.push({ id: marker.id, role: "user", parts: [{ type: "data-plugin-problem-submission", id: `ps_${marker.id}`, data: marker.details }] });
			return;
		}
		case "practice-thinking": {
			// The learner's working trace / committed answer (practice
			// sessions): a user-side card keyed on the structured details
			// (problemCallId, commit, text) — the register lives in the card,
			// not re-parsed from content.
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-thinking", id: `pt_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "practice-structured-submit": {
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-structured-submit", id: `pss_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "practice-next": {
			// The learner's explicit move-on signal (owner round 16): a compact
			// centered system line — the mono-caps chrome register, not prose.
			// The model reads the marker's content; the transcript never shows
			// it (the label is chrome, single-sourced in the renderer).
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-practice-next", id: `pn_${marker.id}`, data: null }],
			});
			return;
		}
		case "reading-discussion": {
			// A Discuss exchange the teacher was told about (docs/readings.md
			// §14): a quiet centered system line that opens the reading — the
			// Q&A itself is never repeated in the lesson.
			out.push({
				id: marker.id,
				role: "user",
				parts: [{ type: "data-reading-discussion", id: `rd_${marker.id}`, data: marker.details }],
			});
			return;
		}
		case "side-question":
		case "side-question-told":
			// Raw context entries do not split the teaching segment or render
			// loud transcript pills. Its quiet speech-bubble reopens the saved
			// conversation in the floating/docked companion.
			return;
		case "problem-dismissed":
			// UI-only (the ask-style dismissal): the synthesized conclude
			// pair — which rides the NEXT input — carries the record's face.
			return;
		case "compaction": {
			// THE MOMENT DIVIDER (owner round 14): minimal centered small
			// text at the compaction moment — where the user currently is
			// (the marker appends at the record's tail). Clicking opens the
			// full summary. The cut divider is emitted by the fold loop at
			// the kept boundary (see projectView).
			out.push({
				id: marker.id,
				role: "user",
				parts: [
					{
					type: "data-compaction",
					id: `cm_${marker.id}`,
					data: { content: marker.content, details: marker.details as CompactionDetails },
				},
				],
			});
			return;
		}
		case "plan-block": {
			// No message of its own: splice into the preceding assistant
			// group, IN FLOW after the last successful plan_init call.
			const group = out[out.length - 1];
			if (!group || group.role !== "assistant") return;
			const idx = lastSuccessfulPlanInit(group.parts);
			if (idx === -1) return;
			const { block } = marker.details as { planCallId: string; block: PlanBlockData };
			group.parts.splice(idx + 1, 0, { type: "data-plan-block", id: marker.id, data: block });
			return;
		}
	}
}
