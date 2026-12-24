"use client";

import { Fragment, memo, useMemo, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { ArrowRightIcon } from "@/components/icons";
import { AssistantTextResponse, Message, MessageContent } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { AnsweredCard } from "@/components/answered-card";
import { SubagentSteerCard } from "@/components/artifacts/steer-card";
import { AttachmentChips, attachmentContentUrl } from "@/components/attachments";
import { CodeExerciseAnsweredCard } from "@/components/code-exercise-answered-card";
import {
	CompactionCutDivider,
	CompactionMomentDivider,
	type CompactionDividerData,
} from "@/components/compaction-divider";
import { EditMessageButton } from "@/components/edit-message";
import { PathText } from "@/components/file-path-chip";
import { GraphContextCard, type GraphContextData } from "@/components/graph-context-card";
import { ImageGallery } from "@/components/image-gallery";
import { MalformedQuestion } from "@/components/malformed-question";
import { MistakesContextCard, type MistakesContextData } from "@/components/mistakes-context-card";
import { PhaseDivider } from "@/components/phase-divider";
import { ToolPartRenderer } from "@/components/plugin-renderers";
import {
	ProblemCard,
	PracticeStructuredSubmitCard,
	ThinkingCard,
	type PracticeThinkingData,
} from "@/components/practice-cards";
import { ReadingDiscussedLine } from "@/components/readings/discussed-line";
import { SentenceReaderButton, type SentenceReaderPassage } from "@/components/sentence-reader";
import { SideAskBlock, SidePassage } from "@/components/side-chat";
import { Separator } from "@/components/ui/separator";
import {
	firstSourceTextParts,
	messageAnchorId,
	teachStepIndex,
	textPartMessageId,
	type AttachmentRecord,
	type CodeExerciseAnswerData,
	type LhViewMessage,
	type PlanBlockData,
	type PluginProblemSnapshot,
	type PracticeStructuredSubmitDetails,
	type QuestionAnswerData,
	type QuestionCall,
	type ReadingDiscussionMarkerDetails,
} from "@/src/core";
import { PluginProblemSubmitted } from "../plugin-problem-submitted";
import { PluginQuestionPart } from "../plugin-question-part";
import { isSubagentSteer } from "./chat-helpers";

// Lazy (Wave 4): plan-block pulls dagre-d3-es + d3-shape — it splits into
// its own chunk, loaded only when a transcript actually carries a plan
// block. No loading UI (Next's default null): the diagram pops in within
// a frame or two; transcript rows above/below keep their layout.
const PlanBlock = dynamic(() => import("@/components/plan-block").then((m) => m.PlanBlock), { ssr: false });

/** The quiet system line (custom-message scheme rendering): centered, muted,
 *  small — the transcript's voice for events that are not speech (wake
 *  scaffolding). */
function SystemLine({ children, testId }: { children: ReactNode; testId?: string }) {
	return (
		<div
			data-testid={testId}
			className="flex items-center justify-center gap-1.5 py-1 text-xs text-muted-foreground"
		>
			{children}
		</div>
	);
}

export interface TranscriptMessageRowProps {
	message: LhViewMessage;
	chatId: string;
	/** True only for the last message in the transcript while streaming. */
	isStreamingTail: boolean;
	/** True when this assistant message flips the session phase into "teach". */
	showTeachSeam: boolean;
	/** True only for the single editable last user message. */
	canEdit: boolean;
	onRequestEdit: (messageId: string) => void;
	onOpenReader: (passage: { text: string } & SentenceReaderPassage) => void;
	onOpenPlan: () => void;
	onOpenImage: (url: string) => void;
	sessionAttachments: readonly AttachmentRecord[];
	onOpenAttachment: (id: string) => void;
	pluginProblemSnapshot?: PluginProblemSnapshot | null;
	malformedCalls?: readonly QuestionCall[];
	malformedRetryDisabled?: boolean;
	malformedRetryReason?: string;
	onRetryQuestion?: (call: { messageId: string; contentIndex: number; toolCallId: string }) => void;
	sideEntries?: ReadonlyMap<number, string>;
	renderSideEntry?: (sourceMessageId?: string) => ReactNode;
}

function TranscriptMessageRowImpl({
	message: m,
	chatId,
	isStreamingTail,
	showTeachSeam,
	canEdit,
	onRequestEdit,
	onOpenReader,
	onOpenPlan,
	onOpenImage,
	sessionAttachments,
	onOpenAttachment,
	pluginProblemSnapshot,
	malformedCalls,
	malformedRetryDisabled = false,
	malformedRetryReason,
	onRetryQuestion,
	sideEntries,
	renderSideEntry,
}: TranscriptMessageRowProps) {
	const sourceTextParts = useMemo(
		() => (m.role === "assistant" ? firstSourceTextParts([m]) : null),
		[m],
	);

	if (m.role === "user" && isSubagentSteer(m)) {
		// Sub-agent delivery (wake-pipeline steer): NO message bubble — the
		// artifact card sits in the transcript column directly, full width
		// and centered like the teacher's artifacts (contracts.ts "THE ASYNC
		// PROTOCOL" §4).
		return <SubagentSteerCard message={m} />;
	}

	if (m.role === "user" && m.parts.some((p) => p.type === "data-probe-handoff")) {
		// The probe→teach handoff wake (custom-message scheme): the
		// PLANNING DIVIDER IS the seam (owner ruling 2026-09-26).
		return <PhaseDivider phase="plan" />;
	}

	if (m.role === "user" && m.parts.length > 0 && m.parts.every((p) => p.type.startsWith("data-"))) {
		// Marker cards (custom messages, 2026-10-04): user-side scaffolding —
		// render as cards in the transcript column directly, NO chat bubble.
		return (
			<>
				{m.parts.map((part, pi) => {
					switch (part.type) {
						case "data-graph-context":
							return <GraphContextCard key={pi} data={part.data as GraphContextData} />;
						case "data-mistakes-context":
							return <MistakesContextCard key={pi} data={part.data as MistakesContextData} />;
						case "data-compaction":
							return <CompactionMomentDivider key={pi} data={part.data as CompactionDividerData} />;
						case "data-compaction-cut":
							return <CompactionCutDivider key={pi} data={part.data as CompactionDividerData} />;
						case "data-plugin-problem-submission":
							return (
								<PluginProblemSubmitted
									key={pi}
									data={part.data}
									snapshot={pluginProblemSnapshot ?? null}
									chatId={chatId}
								/>
							);
						case "data-practice-thinking":
							return <ThinkingCard key={pi} data={part.data as PracticeThinkingData} />;
						case "data-practice-structured-submit":
							return <PracticeStructuredSubmitCard key={pi} data={part.data as PracticeStructuredSubmitDetails} />;
						case "data-reading-discussion":
							return <ReadingDiscussedLine key={pi} data={part.data as ReadingDiscussionMarkerDetails} />;
						case "data-practice-next":
							// The learner's move-on signal (owner round 16): a compact
							// centered mono-caps line — chrome, the dismissal register.
							return (
								<div
									key={pi}
									data-testid="practice-next-line"
									className="my-4 flex items-center justify-center gap-1.5 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground"
								>
									<ArrowRightIcon className="size-3" />
									Next problem
								</div>
							);
						default:
							return null;
					}
				})}
			</>
		);
	}

	const teachStep = showTeachSeam ? teachStepIndex(m.parts) : -1;

	return (
		<>
			{/* THE INFERRED TEACH SEAM (owner ruling 2026-09-26, the verdict
			death): teaching begins where the FIRST nodeId-tagged quiz is
			posed — the fold (phaseTimeline, the same derivation the phase chip
			reads) flips to teach exactly AT this assistant group. */}
			{showTeachSeam && teachStep === -1 ? (
				<PhaseDivider key={`teach-${m.id || "row"}`} phase="teach" />
			) : null}
			{m.role === "user" ? (
				/* THE DOCUMENT ROW (owner round, 2026-10-05): no right-aligned
				    bubble — the transcript reads as a document. */
				<div
					data-testid="user-message"
					data-turn-anchor={m.id || undefined}
					className="group my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs"
				>
					<div className="flex items-center justify-between font-medium uppercase tracking-wide text-muted-foreground">
						You
						{canEdit ? <EditMessageButton onEdit={() => onRequestEdit(m.id)} /> : null}
					</div>
					<div className="lh-prose whitespace-pre-wrap text-foreground">
						<PathText text={m.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n")} />
					</div>
					<AttachmentChips
						items={m.parts
							.filter((p) => p.type === "data-attachments")
							.flatMap((p) =>
								((p.data as { ids?: string[] } | undefined)?.ids ?? []).map((id) => {
									const a = sessionAttachments.find((r) => r.id === id);
									return { id, name: a?.name ?? "attachment", detached: !!a?.detachedAt };
								}),
							)}
						onOpen={onOpenAttachment}
					/>
					{(() => {
						const ids = m.parts
							.filter((p) => p.type === "data-attachments")
							.flatMap((p) => (p.data as { ids?: string[] } | undefined)?.ids ?? []);
						const images = ids
							.map((id) => sessionAttachments.find((r) => r.id === id))
							.filter((a): a is AttachmentRecord => !!a && a.kind === "image" && !a.detachedAt)
							.map((a) => ({ url: attachmentContentUrl(chatId, a.id), alt: a.name, caption: a.name }));
						return images.length > 0 ? <ImageGallery inline items={images} onOpenImage={onOpenImage} /> : null;
					})()}
					{m.parts.some((p) => p.type === "image") && (
						<ImageGallery
							inline
							onOpenImage={onOpenImage}
							items={m.parts
								.filter((p) => p.type === "image")
								.map((p) => ({ url: String(p.url), alt: typeof p.alt === "string" ? p.alt : undefined }))}
						/>
					)}
				</div>
			) : (
				<Message from="assistant" data-turn-anchor={m.id || undefined} className="max-w-full">
					<MessageContent className="w-full">
						{m.parts.map((part, pi) => {
							if (part.pluginProblem) return <ProblemCard key={pi} part={{ ...part, state: part.state ?? "input-available", toolCallId: part.toolCallId ?? "" }} />;
							if (part.pluginQuestion) return <PluginQuestionPart key={pi} part={part} chatId={chatId} />;
							const isStreamingLastPart = isStreamingTail && pi === m.parts.length - 1;
							// The step boundary where teaching begins (round 8): when
							// the teach flip happens in a LATER step, its PhaseDivider
							// replaces this boundary's plain hairline.
							const teachBoundary = showTeachSeam && teachStep === pi;
							// A tool call that errored BACK TO THE AGENT (validation
							// failure, malformed args) is invisible work — surface the
							// retry loop as one quiet line; aborts stay silent.
							if (
								part.state === "output-error" &&
								part.type.startsWith("tool-") &&
								part.errorText !== "Operation aborted"
							) {
								return (
									<SystemLine key={`retry-${pi}`} testId="tool-retry">
										Retrying…
									</SystemLine>
								);
							}
							switch (part.type) {
								case "text": {
									const sourceId = textPartMessageId(part.id);
									const anchor = sourceId && sourceTextParts?.get(sourceId) === part.id ? messageAnchorId(sourceId) : undefined;
									return (
										<div key={part.id || pi} id={anchor} data-source-message-id={sourceId ?? undefined} className="lh-source-passage">
											{!isStreamingLastPart && (part.text ?? "").trim() !== "" && (
												<SentenceReaderButton
													onOpen={() =>
														onOpenReader({
															text: part.text ?? "",
															...(sourceId ? { messageId: sourceId } : {}),
															...(part.id ? { partId: part.id } : {}),
															sideEnabled: Boolean(sourceId && part.id && !sourceId.startsWith("c_")),
														})
													}
												/>
											)}
											{sourceId && part.id ? (
												/* Side questions: every markdown block of
												   teacher prose can carry an inline side
												   window. Live (c_) messages are not in the
												   record yet — no asks. */
												<SidePassage messageId={sourceId} partId={part.id} enabled={!sourceId.startsWith("c_")}>
													<AssistantTextResponse BlockComponent={SideAskBlock} isAnimating={isStreamingLastPart}>{part.text}</AssistantTextResponse>
												</SidePassage>
											) : (
												<AssistantTextResponse isAnimating={isStreamingLastPart}>{part.text}</AssistantTextResponse>
											)}
										</div>
									);
								}
								case "reasoning":
									return (
										<Reasoning key={pi} isStreaming={isStreamingLastPart} className="mb-2">
											<ReasoningTrigger />
											<ReasoningContent>{part.text ?? ""}</ReasoningContent>
										</Reasoning>
									);
								case "step-start":
									return (
										<Fragment key={`step-${pi}`}>
											{renderSideEntry?.(sideEntries?.get(pi))}
											{teachBoundary ? <PhaseDivider phase="teach" /> : pi > 0 ? <Separator className="my-3" /> : null}
										</Fragment>
									);
								case "data-plan-block":
									// The plan in the chat (wave 4): a frozen snapshot
									// block — rendered as carried, never re-derived.
									return (
										<PlanBlock
											key={pi}
											data={part.data as PlanBlockData}
											onOpen={onOpenPlan}
										/>
									);
								case "tool-quiz":
								case "tool-probe":
								case "tool-ask_user_question":
								case "tool-explain":
								case "tool-recall": {
									const malformed = malformedCalls?.find(
										(call) =>
											call.messageId === part.sourceMessageId &&
											call.contentIndex === part.sourceContentIndex &&
											call.toolCallId === part.toolCallId,
									);
									if (malformed) {
										return (
											<MalformedQuestion
												key={pi}
												disabled={malformedRetryDisabled}
												reason={malformedRetryReason}
												onRetry={() => onRetryQuestion?.(malformed)}
											/>
										);
									}
									// Pending/streaming questions live in the dock, not the
									// transcript; answered ones render as graded records.
									if (part.state === "output-available") {
										return (
											<AnsweredCard
												key={pi}
												answer={part.output as QuestionAnswerData}
												input={part.input}
												mistakeId={`${chatId}:${part.toolCallId}`}
												cardId={part.toolCallId}
											/>
										);
									}
									return null;
								}
								case "tool-code-exercises": {
									if (part.state === "output-available") {
										return <CodeExerciseAnsweredCard key={pi} answer={part.output as CodeExerciseAnswerData} cardId={part.toolCallId} />;
									}
									return null;
								}
								default: {
									// Built-in presentation stays authoritative; plugin renderers
									// extend only the generic native-tool fallback slot.
									if (part.type.startsWith("tool-")) return <ToolPartRenderer key={pi} part={part} />;
									return null;
								}
							}
						})}
					</MessageContent>
					{renderSideEntry?.(sideEntries?.get(m.parts.length))}
				</Message>
			)}
		</>
	);
}

export const TranscriptMessageRow = memo(TranscriptMessageRowImpl);
