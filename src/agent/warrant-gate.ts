/**
 * Epistemic Warrant runtime gate (`WarrantGate`) — structural enforcement for
 * the Prober & Teacher agents via `beforeToolCall` / `afterToolCall` hooks.
 *
 * Enforces G1–G5:
 * - G1: Single question per turn.
 * - G2: Mandatory learner confirmation pause after `plan_init`.
 * - G3: DAG prerequisite warrant before teaching/checking downstream nodes.
 * - G4: Provider-agnostic prose-before-check + required `priorVerdict` closure.
 * - G5: Probe evidence floor before `probe_done` on live user chats.
 */

import type { ToolCallHooks } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../core/contracts.ts";
import { SEND_TO_USER_TOOL, sendToUserText, type LhMessage } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { foldWarrantLedger, type NodeWarrantStatus, type RecallVerdict } from "../core/warrant.ts";

export interface WarrantGateContext {
	kind: "prober" | "teacher";
	chatId: string;
	chatStore?: { getChat?: (id: string) => ChatRecord | null | undefined };
	warrantCheck?: (ctx: { chatId: string; toolName: string; payload: unknown }) => Promise<{ warranted: boolean; reasons: string[] }>;
}

const QUESTION_TOOL_SET = new Set<string>(QUESTION_TOOLS);
const TEACH_STEP_TOOLS = new Set<string>(["quiz", "explain"]);

function hasNonEmptyTextBlock(message: AssistantMessage): boolean {
	return message.content.some((b) => b.type === "text" && typeof b.text === "string" && b.text.trim().length > 0);
}

function isRecallVerdict(value: unknown): value is RecallVerdict {
	return value === "solid" || value === "fragile" || value === "missed";
}

function nodeIdOfToolCall(messages: readonly LhMessage[], callId: string): string | undefined {
	for (const m of messages) {
		if ((m as { role?: string }).role !== "assistant") continue;
		const content = (m as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const block of content as Array<{ type?: string; id?: string; arguments?: unknown }>) {
			if (block?.type === "toolCall" && block.id === callId) {
				const raw = (block.arguments as { nodeId?: unknown } | undefined)?.nodeId;
				return typeof raw === "string" && raw.length > 0 ? raw : undefined;
			}
		}
	}
	return undefined;
}

export function makeWarrantGate(ctx: WarrantGateContext): ToolCallHooks {
	let questionPosedInTurn = false;
	let justInitializedUnconfirmedPlanInTurn = false;
	let deliveredProseInTurn = false;
	let deliveredTextProseInTurn = false;
	let usedGraphLookupInTurn = false;
	const deliveredProseInMessage = new WeakSet<AssistantMessage>();

	return {
		beforeToolCall: async ({ assistantMessage, toolCall }) => {
			if (hasNonEmptyTextBlock(assistantMessage)) {
				deliveredTextProseInTurn = true;
			}

			const record = ctx.chatStore?.getChat?.(ctx.chatId);
			const messages = record?.messages ?? [];
			const ledger = foldWarrantLedger(messages, record?.tree);
			const args = (toolCall.arguments ?? {}) as Record<string, unknown>;
			const isQuestion = QUESTION_TOOL_SET.has(toolCall.name);
			let pluginWarranted = false;
			if (ctx.warrantCheck && !isQuestion && toolCall.name !== SEND_TO_USER_TOOL && toolCall.name !== "plan_init" && toolCall.name !== "probe_done") {
				const hookOutcome = await ctx.warrantCheck({ chatId: ctx.chatId, toolName: toolCall.name, payload: args });
				pluginWarranted = hookOutcome.warranted;
			}
			const isTeachStep = TEACH_STEP_TOOLS.has(toolCall.name) || pluginWarranted;

			// G1: Single question per turn (across retries and assistant messages within the turn).
			if (isQuestion && questionPosedInTurn) {
				return {
					block: true,
					reason: "Only ONE question tool call per turn is allowed. Wait for the learner's answer before asking the next question.",
				};
			}

			// G4a: Unresolved explain/recall answer must be graded with `priorVerdict` before posing next question or concluding.
			if ((isQuestion || toolCall.name === "probe_done") && ledger.unresolvedExplainCallId !== null) {
				if (!isRecallVerdict(args.priorVerdict)) {
					return {
						block: true,
						reason:
							"Provide `priorVerdict` ('solid' | 'fragile' | 'missed') grading the learner's preceding free-recall answer before posing the next question or concluding.",
					};
				}
			}

			// G5: Probe evidence floor before `probe_done` on live user chats.
			if (ctx.kind === "prober" && toolCall.name === "probe_done") {
				const hasUserMessage = messages.some((m) => m.role === "user");
				if (hasUserMessage && ledger.probeAnsweredCount === 0 && !ledger.usedGraphLookup && !usedGraphLookupInTurn) {
					return {
						block: true,
						reason:
							"Ask and resolve at least one diagnostic probe/recall/ask question (or inspect prior-session graph strands) before calling probe_done.",
					};
				}
			}

			if (ctx.kind === "teacher" && isTeachStep) {
				// G2: Plan confirmation pause after first `plan_init`.
				const planConfirmed = !justInitializedUnconfirmedPlanInTurn && ledger.planConfirmed;
				if (ledger.phase === "plan" && !planConfirmed) {
					return {
						block: true,
						reason:
							"Plan was just initialized — end your turn now so the learner can confirm or adjust the plan before teaching begins.",
					};
				}

				// Apply pending priorVerdict preview before checking DAG prerequisites (G3).
				const previewWarrant = new Map<string, NodeWarrantStatus>();
				for (const [id, state] of ledger.nodes.entries()) {
					previewWarrant.set(id, state.warrant);
				}
				if (ledger.unresolvedExplainCallId !== null && isRecallVerdict(args.priorVerdict)) {
					const explainedNodeId = nodeIdOfToolCall(messages, ledger.unresolvedExplainCallId);
					if (explainedNodeId && previewWarrant.has(explainedNodeId)) {
						previewWarrant.set(
							explainedNodeId,
							args.priorVerdict === "solid" ? "warranted" : args.priorVerdict === "fragile" ? "fragile" : "repairing",
						);
					}
				}

				// G3: DAG prerequisite warrant.
				const targetNodeId = typeof args.nodeId === "string" ? args.nodeId : "";
				const targetState = targetNodeId ? ledger.nodes.get(targetNodeId) : undefined;
				if (targetState) {
					for (const prereqId of targetState.prerequisites) {
						const prereqWarrant = previewWarrant.get(prereqId) ?? "upcoming";
						if (prereqWarrant !== "warranted") {
							return {
								block: true,
								reason:
									`Prerequisite '${prereqId}' is currently '${prereqWarrant}', not yet warranted. ` +
									`Verify '${prereqId}' with a non-fragile check first, or call plan_init to restructure/prune skipped prerequisites.`,
							};
						}
					}
				}

				// G4b: Provider-agnostic prose-before-check gate (predicts pose BEFORE teaching and stay exempt).
				const isPredict =
					(toolCall.name === "quiz" || toolCall.name === "explain") && args.type === "predict";
				if (!isPredict) {
					const hasProse =
						ledger.proseSinceLastQuestion ||
						deliveredProseInTurn ||
						deliveredTextProseInTurn ||
						deliveredProseInMessage.has(assistantMessage) ||
						hasNonEmptyTextBlock(assistantMessage);
					if (!hasProse) {
						return {
							block: true,
							reason:
								"Deliver your teaching explanation in visible prose (or send_to_user) before calling a check or code exercise.",
						};
					}
				}
			}

			return undefined;
		},

		afterToolCall: async ({ assistantMessage, toolCall, result, isError }) => {
			if (isError || result.isError) return undefined;

			if (toolCall.name === SEND_TO_USER_TOOL && sendToUserText(toolCall) !== undefined) {
				deliveredProseInMessage.add(assistantMessage);
				deliveredProseInTurn = true;
			} else if (toolCall.name === "plan_init") {
				const record = ctx.chatStore?.getChat?.(ctx.chatId);
				const ledger = foldWarrantLedger(record?.messages ?? [], record?.tree);
				if (ledger.phase !== "teach" && !ledger.planConfirmed) {
					justInitializedUnconfirmedPlanInTurn = true;
				}
			} else if (toolCall.name.startsWith("graph_")) {
				usedGraphLookupInTurn = true;
			} else if (QUESTION_TOOL_SET.has(toolCall.name)) {
				questionPosedInTurn = true;
				deliveredProseInTurn = false;
				deliveredTextProseInTurn = false;
			}

			return undefined;
		},
	};
}
