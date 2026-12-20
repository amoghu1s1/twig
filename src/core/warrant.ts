/**
 * Epistemic Warrant ledger — pure, compaction-proof deterministic fold over
 * native `LhMessage[]` + `PlanTree` (browser-safe: zero `node:*` imports).
 *
 * Tracks what steps have actually landed (vs merely exposed), prerequisite
 * warrant across DAG edges, low-confidence fragile passes, unanswered
 * free-recall closure, and message-level eligibility for Graph extraction.
 */

import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { CODE_EXERCISE_TOOL, isCodeExerciseAnswer } from "./code-exercise.ts";
import type { PlanTree } from "./contracts.ts";
import {
	failedOutputCallIds,
	probeDoneResultIds,
	userFacingTextOf,
	type LhMessage,
} from "./native-messages.ts";
import { isPositionTool, QUESTION_TOOLS } from "./pending.ts";
import { phaseAt3Lh, type Phase3 } from "./phases.ts";
import {
	readPluginQuestionAnswer,
	readPluginQuestionCancellation,
	readPluginQuestionMessageAnnotation,
	type PluginQuestionSnapshot,
} from "./plugin-questions.ts";
import type { QuestionAnswerData } from "./question-core.ts";

export type NodeTopologyRole = "foundation" | "derived" | "synthesis";
export type NodeWarrantStatus = "upcoming" | "in_progress" | "fragile" | "repairing" | "warranted";
export type RecallVerdict = "solid" | "fragile" | "missed";

export interface NodeWarrantState {
	id: string;
	title: string;
	role: NodeTopologyRole;
	prerequisites: string[];
	warrant: NodeWarrantStatus;
	stepStage: "idle" | "predicted" | "prose_delivered" | "awaiting_check_answer";
	passedChecks: number;
	synthesisVerified: boolean;
	unresolvedMisses: number;
	coveredMessageIds: string[];
}

export interface WarrantLedger {
	phase: Phase3;
	planConfirmed: boolean;
	probeAnsweredCount: number;
	usedGraphLookup: boolean;
	unresolvedExplainCallId: string | null;
	proseSinceLastQuestion: boolean;
	nodes: ReadonlyMap<string, NodeWarrantState>;
	/** null when tree has 0 nodes (no plan filtering); otherwise Set of assistant messageIds cleared for Graph extraction. */
	warrantedMessageIds: ReadonlySet<string> | null;
}

const PLAN_INIT_TOOL = "plan_init";
const PLAN_SET_CURRENT_TOOL = "plan_set_current";
const PROBE_DONE_TOOL = "probe_done";
const QUESTION_TOOL_SET = new Set<string>(QUESTION_TOOLS);

function isValidRecallVerdict(value: unknown): value is RecallVerdict {
	return value === "solid" || value === "fragile" || value === "missed";
}

function taggedNodeId(input: unknown): string | undefined {
	if (!input || typeof input !== "object") return undefined;
	const raw = (input as { nodeId?: unknown }).nodeId;
	return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function allPrereqsWarranted(node: NodeWarrantState, nodes: ReadonlyMap<string, NodeWarrantState>): boolean {
	return node.prerequisites.every((pid) => nodes.get(pid)?.warrant === "warranted");
}

function applyRecallVerdict(
	nodes: Map<string, NodeWarrantState>,
	nodeId: string | undefined,
	verdict: RecallVerdict,
): void {
	if (!nodeId) return;
	const node = nodes.get(nodeId);
	if (!node) return;
	node.stepStage = "idle";
	if (verdict === "solid") {
		node.passedChecks += 1;
		node.unresolvedMisses = 0;
		node.warrant = "warranted";
		if (node.role === "synthesis" && allPrereqsWarranted(node, nodes)) {
			node.synthesisVerified = true;
		}
	} else if (verdict === "fragile") {
		node.warrant = "fragile";
	} else {
		node.warrant = "repairing";
		node.unresolvedMisses += 1;
	}
}

function buildTopologyNodes(tree: PlanTree | undefined): Map<string, NodeWarrantState> {
	const nodes = new Map<string, NodeWarrantState>();
	if (!tree || tree.nodes.length === 0) return nodes;
	for (const node of tree.nodes) {
		const prerequisites = tree.edges.filter((e) => e.to === node.id).map((e) => e.from);
		const inDegree = prerequisites.length;
		const outDegree = tree.edges.filter((e) => e.from === node.id).length;
		const role: NodeTopologyRole =
			inDegree === 0 ? "foundation" : inDegree >= 2 || outDegree === 0 ? "synthesis" : "derived";
		nodes.set(node.id, {
			id: node.id,
			title: node.title,
			role,
			prerequisites,
			warrant: "upcoming",
			stepStage: "idle",
			passedChecks: 0,
			synthesisVerified: false,
			unresolvedMisses: 0,
			coveredMessageIds: [],
		});
	}
	return nodes;
}

interface CallMeta {
	name: string;
	nodeId?: string;
	quizType?: string;
	optionCount?: number;
}

interface ProseSpanEntry {
	messageId: string;
	nodeId: string | null;
	isPreTeachPlan: boolean;
}

/** Deterministic fold over the entire native transcript + active PlanTree. */
export function foldWarrantLedger(messages: readonly LhMessage[], tree: PlanTree | undefined): WarrantLedger {
	const nodes = buildTopologyNodes(tree);
	const failedOutputCalls = failedOutputCallIds(messages);
	const concludedProbeIds = probeDoneResultIds(messages);

	const erroredCallIds = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role === "toolResult") {
			const res = m as ToolResultMessage;
			if (res.isError && typeof res.toolCallId === "string") {
				erroredCallIds.add(res.toolCallId);
			}
		}
	}

	let runningPhase: Phase3 = "probe";
	let planInitCount = 0;
	let planConfirmed = false;
	let probeAnsweredCount = 0;
	let usedGraphLookup = false;
	let unresolvedExplainCallId: string | null = null;
	let proseSinceLastQuestion = false;
	let currentNodeId: string | null = null;

	const toolCallById = new Map<string, CallMeta>();
	const pluginSnapshotsByCallId = new Map<string, PluginQuestionSnapshot>();
	const proseEntries: ProseSpanEntry[] = [];
	const pendingProseIndices: number[] = [];

	function assignPendingProseToNode(nodeId: string): void {
		const target = nodes.get(nodeId);
		if (!target) return;
		for (const idx of pendingProseIndices) {
			const entry = proseEntries[idx]!;
			const prevNodeId = entry.nodeId;
			if (prevNodeId && prevNodeId !== nodeId) {
				const prev = nodes.get(prevNodeId);
				if (prev) {
					const pos = prev.coveredMessageIds.indexOf(entry.messageId);
					if (pos >= 0) prev.coveredMessageIds.splice(pos, 1);
				}
			}
			entry.nodeId = nodeId;
			entry.isPreTeachPlan = false;
			if (!target.coveredMessageIds.includes(entry.messageId)) {
				target.coveredMessageIds.push(entry.messageId);
			}
		}
		pendingProseIndices.length = 0;
	}

	for (const m of messages) {
		const role = (m as { role?: string }).role;
		if (role === "user") {
			if (planInitCount >= 1 && !planConfirmed) planConfirmed = true;
			continue;
		}

		if (role === "assistant") {
			const assistant = m as { content?: unknown; stopReason?: string };
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {
				continue;
			}
			const content = Array.isArray(assistant.content) ? assistant.content : [];
			let messageNodeId: string | null = null;

			for (let bi = 0; bi < content.length; bi++) {
				const block = content[bi] as {
					type?: string;
					id?: string;
					name?: string;
					arguments?: unknown;
				};
				if (!block || typeof block !== "object") continue;
				if (block.type !== "toolCall" || typeof block.id !== "string" || typeof block.name !== "string") continue;
				if (erroredCallIds.has(block.id)) continue;

				const annotation = readPluginQuestionMessageAnnotation(m, bi);
				if (annotation.status === "posed") {
					pluginSnapshotsByCallId.set(block.id, annotation.snapshot);
					const pluginNodeId = taggedNodeId(annotation.snapshot.input);
					if (annotation.snapshot.variant === "teach" && pluginNodeId) {
						if (runningPhase === "plan") runningPhase = "teach";
						if (nodes.has(pluginNodeId)) {
							messageNodeId = pluginNodeId;
							currentNodeId = pluginNodeId;
							assignPendingProseToNode(pluginNodeId);
							// Leave node.warrant unchanged until an explicit graded verdict arrives
							// so ungraded plugin checks never deadlock the node in in_progress.
							const node = nodes.get(pluginNodeId)!;
							const pluginQuizType =
								(annotation.snapshot.input as { type?: unknown }).type === "predict" ? "predict" : undefined;
							node.stepStage = pluginQuizType === "predict" ? "predicted" : "awaiting_check_answer";
						}
					}
					continue;
				}

				const args = (block.arguments ?? {}) as Record<string, unknown>;

				if (
					(QUESTION_TOOL_SET.has(block.name) || block.name === PROBE_DONE_TOOL) &&
					isValidRecallVerdict(args.priorVerdict) &&
					unresolvedExplainCallId !== null
				) {
					const expCall = toolCallById.get(unresolvedExplainCallId);
					applyRecallVerdict(nodes, expCall?.nodeId, args.priorVerdict);
					unresolvedExplainCallId = null;
				}

				const nodeId = taggedNodeId(args);
				const quizType = typeof args.type === "string" ? args.type : undefined;
				const optionCount = Array.isArray(args.options) ? args.options.length : undefined;
				toolCallById.set(block.id, { name: block.name, nodeId, quizType, optionCount });

				if (isPositionTool(block.name) && nodeId) {
					if (runningPhase === "plan") runningPhase = "teach";
					if (nodes.has(nodeId)) {
						messageNodeId = nodeId;
						currentNodeId = nodeId;
						assignPendingProseToNode(nodeId);
						const node = nodes.get(nodeId)!;
						if (node.warrant === "upcoming") node.warrant = "in_progress";
						if ((block.name === "quiz" || block.name === "explain") && quizType === "predict") {
							node.stepStage = "predicted";
						} else {
							node.stepStage = "awaiting_check_answer";
						}
					}
				} else if (block.name === PLAN_SET_CURRENT_TOOL && nodeId && nodes.has(nodeId)) {
					currentNodeId = nodeId;
				}
			}

			if (assistant.stopReason !== "error" && assistant.stopReason !== "aborted") {
				const texts = userFacingTextOf(assistant.content, failedOutputCalls);
				if (texts.length > 0) {
					proseSinceLastQuestion = true;
					if (messageNodeId && nodes.has(messageNodeId)) {
						const node = nodes.get(messageNodeId)!;
						if (!node.coveredMessageIds.includes(m.id)) node.coveredMessageIds.push(m.id);
						proseEntries.push({ messageId: m.id, nodeId: messageNodeId, isPreTeachPlan: false });
					} else if (currentNodeId && nodes.has(currentNodeId)) {
						const node = nodes.get(currentNodeId)!;
						if (node.stepStage === "predicted") node.stepStage = "prose_delivered";
						if (!node.coveredMessageIds.includes(m.id)) node.coveredMessageIds.push(m.id);
						const idx = proseEntries.length;
						proseEntries.push({ messageId: m.id, nodeId: currentNodeId, isPreTeachPlan: false });
						if (node.warrant === "warranted") {
							// Prose after a warranted node may introduce the NEXT node before its check arrives.
							pendingProseIndices.push(idx);
						}
					} else {
						const idx = proseEntries.length;
						proseEntries.push({
							messageId: m.id,
							nodeId: null,
							isPreTeachPlan: runningPhase === "plan" && planConfirmed,
						});
						if (runningPhase !== "probe") pendingProseIndices.push(idx);
					}
				}
			}
			continue;
		}

		if (role === "toolResult") {
			const res = m as ToolResultMessage;
			const callInfo = toolCallById.get(res.toolCallId);

			if (
				res.toolName === PLAN_INIT_TOOL &&
				!res.isError &&
				(res.details as { ok?: boolean } | undefined)?.ok !== false
			) {
				planInitCount += 1;
				planConfirmed = planInitCount === 1 && runningPhase !== "teach" ? false : true;
				continue;
			}

			if (res.toolName === PROBE_DONE_TOOL && !res.isError && concludedProbeIds.has(m.id)) {
				if (runningPhase === "probe") runningPhase = "plan";
				continue;
			}

			if (!res.isError && res.toolName.startsWith("graph_")) {
				usedGraphLookup = true;
				continue;
			}

			if (res.isError) {
				continue;
			}

			const pluginSnapshot = pluginSnapshotsByCallId.get(res.toolCallId);
			const pluginAnswer = readPluginQuestionAnswer(res.details, pluginSnapshot);
			const pluginCancellation = readPluginQuestionCancellation(res.details, pluginSnapshot);
			if (pluginSnapshot || pluginAnswer || pluginCancellation) {
				proseSinceLastQuestion = false;
				pendingProseIndices.length = 0;
				const pluginNodeId = pluginSnapshot ? taggedNodeId(pluginSnapshot.input) : undefined;
				const pluginNode = pluginNodeId ? nodes.get(pluginNodeId) : undefined;
				if (pluginAnswer) {
					if (runningPhase === "probe" && pluginSnapshot?.variant !== "teach") {
						probeAnsweredCount += 1;
					}
					if (pluginNode && pluginNodeId) {
						const isPredict = (pluginSnapshot?.input as { type?: unknown } | undefined)?.type === "predict";
						pluginNode.stepStage = isPredict ? "predicted" : "idle";
						const outcome = pluginAnswer.grading && "result" in pluginAnswer.grading ? pluginAnswer.grading.result : undefined;
						if (outcome !== undefined) {
							let verdict: RecallVerdict | null = null;
							if (typeof outcome === "boolean") {
								verdict = outcome ? "solid" : "missed";
							} else if (outcome && typeof outcome === "object" && !Array.isArray(outcome)) {
								const rec = outcome as { verdict?: unknown; correct?: unknown };
								if (isValidRecallVerdict(rec.verdict)) verdict = rec.verdict;
								else if (typeof rec.correct === "boolean") verdict = rec.correct ? "solid" : "missed";
							}
							if (verdict) applyRecallVerdict(nodes, pluginNodeId, verdict);
						}
					}
				} else if (pluginNode) {
					pluginNode.stepStage = "idle";
				}
				continue;
			}

			if (!QUESTION_TOOL_SET.has(res.toolName)) continue;

			proseSinceLastQuestion = false;
			pendingProseIndices.length = 0;

			const details = res.details as (QuestionAnswerData & { dismissed?: boolean }) | undefined;
			const node = callInfo?.nodeId ? nodes.get(callInfo.nodeId) : undefined;

			if (!details?.dismissed && runningPhase === "probe") {
				probeAnsweredCount += 1;
			}

			if (res.toolName === CODE_EXERCISE_TOOL) {
				if (isCodeExerciseAnswer(res.details) && !res.details.dismissed && res.details.graded && res.details.lastRun) {
					if (node) {
						node.stepStage = "idle";
						if (res.details.lastRun.passed === true) {
							node.passedChecks += 1;
							node.unresolvedMisses = 0;
							node.warrant = "warranted";
							if (node.role === "synthesis" && allPrereqsWarranted(node, nodes)) {
								node.synthesisVerified = true;
							}
						} else {
							node.warrant = "repairing";
							node.unresolvedMisses += 1;
						}
					}
				} else if (node) {
					node.stepStage = "idle";
				}
				continue;
			}

			if (res.toolName === "explain" || res.toolName === "recall") {
				if (details?.dismissed) {
					if (node) node.stepStage = "idle";
					continue;
				}
				const isPredict = callInfo?.quizType === "predict" || details?.questionType === "predict";
				if (isPredict) {
					if (node) node.stepStage = "predicted";
					continue;
				}
				unresolvedExplainCallId = res.toolCallId;
				if (node) node.stepStage = "idle";
				continue;
			}

			// quiz / probe / ask_user_question
			if (!details || details.dismissed) {
				if (node) node.stepStage = "idle";
				continue;
			}
			const isPredict = callInfo?.quizType === "predict" || details.questionType === "predict";
			if (isPredict) {
				if (node) node.stepStage = "predicted";
				continue;
			}
			if (details.kind !== "quiz" || !node) {
				if (node) node.stepStage = "idle";
				continue;
			}

			const optionCount = callInfo?.optionCount ?? details.options?.length ?? 2;
			const fragileThreshold = Math.max(50, 100 / Math.max(2, optionCount));
			node.stepStage = "idle";
			if (details.dontKnow === true || details.correct === false) {
				node.warrant = "repairing";
				node.unresolvedMisses += 1;
			} else if (
				details.correct === true &&
				details.confidenceTouched === true &&
				typeof details.confidence === "number" &&
				details.confidence <= fragileThreshold
			) {
				node.warrant = "fragile";
			} else if (details.correct === true) {
				node.passedChecks += 1;
				node.unresolvedMisses = 0;
				node.warrant = "warranted";
				if (node.role === "synthesis" && allPrereqsWarranted(node, nodes)) {
					node.synthesisVerified = true;
				}
			}
		}
	}

	const phase = phaseAt3Lh(messages);
	let warrantedMessageIds: Set<string> | null = null;
	if (tree && tree.nodes.length > 0) {
		warrantedMessageIds = new Set<string>();
		for (const entry of proseEntries) {
			if (entry.isPreTeachPlan) {
				warrantedMessageIds.add(entry.messageId);
			} else if (entry.nodeId && nodes.get(entry.nodeId)?.warrant === "warranted") {
				warrantedMessageIds.add(entry.messageId);
			}
		}
	}

	return {
		phase,
		planConfirmed,
		probeAnsweredCount,
		usedGraphLookup,
		unresolvedExplainCallId,
		proseSinceLastQuestion,
		nodes,
		warrantedMessageIds,
	};
}

/** Compact, compaction-proof warrant ledger block injected into the Teacher prompt. */
export function formatWarrantLedgerForPrompt(ledger: WarrantLedger): string {
	if (ledger.nodes.size === 0) return "";
	const lines: string[] = [
		"## Epistemic Warrant Ledger (Derived Live State)",
		`Phase: ${ledger.phase} | Plan confirmed: ${ledger.planConfirmed ? "yes" : "NO — pause for learner confirmation"}`,
	];
	for (const node of ledger.nodes.values()) {
		const prereqs = node.prerequisites.length > 0 ? ` ← [${node.prerequisites.join(", ")}]` : "";
		const flags: string[] = [];
		if (node.warrant === "fragile") {
			flags.push("fragile: low-confidence pass — reinforce with 1 check");
		}
		if (node.warrant === "repairing") {
			flags.push(`repairing (${node.unresolvedMisses} miss): repair and re-check`);
		}
		if (node.role === "synthesis" && node.warrant !== "warranted" && node.prerequisites.length > 0) {
			flags.push(`[SYNTHESIS — verify joint derivation from: ${node.prerequisites.join(", ")}]`);
		}
		const suffix = flags.length > 0 ? ` — ${flags.join("; ")}` : "";
		lines.push(`- ${node.id} (${node.title}) [${node.role}]${prereqs}: ${node.warrant}${suffix}`);
	}
	return lines.join("\n");
}
