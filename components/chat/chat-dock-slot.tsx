"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { dockStateKey } from "@/components/dock-state-key";
import { forwardDockWheel, useDockHeight } from "@/components/dock-height";
import { createDockMorph } from "@/components/dock-morph";
import { finishDictation } from "@/components/dictation";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { PluginQuestionDock } from "@/components/plugin-question-dock";
import { composingQuestionKey, pluginQuestionKeySuppressed } from "@/components/plugin-question-keys";
import { PluginProblemDock, type PluginProblemDockProps } from "@/components/plugin-problem-dock";
import { QuestionDock } from "@/components/question-dock";
import { CodeExerciseDockHost } from "@/components/code-exercise-dock-host";
import { PracticeDock } from "@/components/practice-dock";
import { PracticeCheckDock } from "@/components/practice-check-dock";
import { PracticeMatchDock } from "@/components/practice-match-dock";
import { PracticeCodeDock } from "@/components/practice-code-dock";
import { ReadingThinkingField } from "@/components/reading-thinking";
import { QueuedSteersBody, type QueuedSteerLine } from "@/components/queued-steers";
import { StatsBar } from "@/components/stats-bar";
import type { PluginQuestionDraft } from "@/components/session-core";
import type {
	PrepareBuiltinSubmission,
	PreparePluginQuestionSubmission,
	PrepareThinkingSubmission,
} from "@/components/plugin-submission-adapters";
import type {
	NativeQuestionViewState,
	SessionInputViewReader,
	SessionViewTargets,
	ViewReaderRef,
} from "@/components/session-view-readers";
import {
	CODE_EXERCISE_TOOL,
	PRACTICE_CHECK_TOOL,
	PRACTICE_CODE_TOOL,
	PRACTICE_MATCH_TOOL,
	cliContextWindowOf,
	pendingQuestionOf,
	pluginQuestionOccurrenceKey,
	type AnswerData,
	type ChatInput,
	type Phase3,
	type PluginQuestionSnapshot,
	type PluginSubmissionOccurrence,
	type PracticeThinkingAction,
	type QuestionData,
	type QuestionFormDraft,
	type SessionPricing,
	type TurnUsage,
} from "@/src/core";
import { probeArrivalExpanded, revealArrival, shouldStampGeometryMute } from "./chat-helpers";
import type { RegisterQuoteTarget } from "./use-quote-router";
import { SvgEscalationContext } from "@/components/svg-escalation";

const DOCK = "mx-auto w-full max-w-[46rem] px-4";
const DOCK_W = 46 * 16;
const MARGIN_GAP = 16;
const MARGIN_MIN_W = 220;
const GRADIENT_H = 96;
const COLLAPSE_DIST = 96;
const EXPAND_DIST = 16;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Host-only composition/test seam; never part of the plugin SDK. */
export function DockOverlay({
	viewReader,
	viewTargets,
	unavailableOccurrence,
	pending,
	onPrepareBuiltin,
	onBuiltinPendingInput,
	onPrepareThinking,
	pendingThinkingInput,
	onPreparePluginQuestion,
	preparing,
	preparationStatus,
	pluginQuestion,
	pluginDraft,
	pluginAvailable,
	pluginReady,
	onPluginMicAvailable,
	onPluginSend,
	onPluginDismiss,
	unreadablePlugin,
	reconciliation,
	onRetrySync,
	initialQuestionDraft,
	onSaveQuestionDraft,
	workingRef,
	practice,
	activeProblemToolName,
	pluginPractice,
	compactionRunning,
	busy = false,
	onSubmitThinking,
	onSubmitStructured,
	registerQuoteTarget,
	requiresReveal,
	readingThinking,
	readingThinkingRevision,
	onReadingThinking,
	phase,
	turns,
	contextTokens,
	cliContextWindow,
	pricing,
	composer,
	onSubmitAnswer,
	chatId,
	onModelChange,
	onReserve,
	plan,
	onOpenPlan,
	dictationSlot,
	dictationCancel,
	setupCta,
	composerActions,
	queuedSteers,
	onEditSteer,
}: {
	viewReader?: SessionInputViewReader;
	viewTargets?: SessionViewTargets;
	unavailableOccurrence?: PluginSubmissionOccurrence;
	pending: ReturnType<typeof pendingQuestionOf>;
	onPrepareBuiltin: PrepareBuiltinSubmission;
	onBuiltinPendingInput: (question: QuestionData) => boolean;
	onPrepareThinking: PrepareThinkingSubmission;
	pendingThinkingInput: boolean;
	onPreparePluginQuestion: PreparePluginQuestionSubmission;
	preparing: boolean;
	preparationStatus: React.ReactNode;
	pluginQuestion?: PluginQuestionSnapshot;
	pluginDraft?: PluginQuestionDraft;
	pluginAvailable: boolean;
	pluginReady: boolean;
	onPluginMicAvailable(available: boolean): void;
	onPluginSend(input: ChatInput): Promise<boolean>;
	onPluginDismiss(): Promise<void>;
	unreadablePlugin: boolean;
	reconciliation: "ready" | "syncing" | "failed";
	onRetrySync(): void;
	initialQuestionDraft?: QuestionFormDraft;
	onSaveQuestionDraft: (draft: QuestionFormDraft) => void;
	workingRef?: { current: string };
	compactionRunning: boolean;
	busy?: boolean;
	practice: { toolCallId: string; input: unknown } | null;
	activeProblemToolName?: string;
	pluginPractice?: Omit<PluginProblemDockProps, "expanded" | "onExpand">;
	onSubmitThinking: (text: string, action?: PracticeThinkingAction, images?: ImageContent[]) => void;
	onSubmitStructured?: (submission: {
		format: "check" | "match" | "code";
		payload: Record<string, unknown>;
		passed: boolean;
		thinking?: string;
		summaryText: string;
	}) => void;
	registerQuoteTarget?: RegisterQuoteTarget;
	requiresReveal: boolean;
	readingThinking: string;
	readingThinkingRevision: number;
	onReadingThinking: (v: string) => void;
	phase: Phase3;
	turns: TurnUsage[];
	contextTokens: number | null;
	cliContextWindow: ReturnType<typeof cliContextWindowOf>;
	pricing?: SessionPricing;
	composer: React.ReactNode;
	onSubmitAnswer: (output: AnswerData) => void;
	chatId: string;
	onModelChange: (model: string | undefined) => void;
	onReserve: (h: number) => void;
	plan?: React.ReactNode;
	onOpenPlan: () => void;
	dictationSlot?: React.ReactNode;
	dictationCancel?: () => void;
	queuedSteers: QueuedSteerLine[];
	onEditSteer: (id: string, text: string) => void;
	setupCta?: React.ReactNode;
	composerActions?: React.ReactNode;
}) {
	const controller = useOptionalInteractionLayers();
	const { isAtBottom, scrollToBottom, scrollRef } = useStickToBottomContext();
	const atBottomRef = useRef(isAtBottom);
	atBottomRef.current = isAtBottom;
	const [expanded, setExpanded] = useState(!requiresReveal);
	const [revealed, setRevealed] = useState(false);
	const revealPending = requiresReveal && !revealed;

	const practiceDisabled = busy || compactionRunning || !pluginReady;

	const pendingId = pluginQuestion
		? pluginQuestionOccurrenceKey(pluginQuestion.occurrence)
		: unreadablePlugin
			? "unreadable-plugin-question"
			: pending?.key ??
				(practice
					? pluginPractice
						? pluginQuestionOccurrenceKey(pluginPractice.occurrence)
						: practice.toolCallId
					: null);
	const readingInputRef = useRef<HTMLDivElement>(null);
	const ownsDock = !!pending || !!pluginQuestion || unreadablePlugin || !!practice;
	const initialPendingRef = useRef(pendingId);
	const nativeViewReader = useRef<(() => NativeQuestionViewState) | null>(null) as ViewReaderRef<NativeQuestionViewState>;
	const practiceViewReader = useRef<(() => string) | null>(null) as ViewReaderRef<string>;
	const customViewReader = useRef<(() => { available: boolean }) | null>(null) as ViewReaderRef<{ available: boolean }>;
	nativeViewReader.changed = practiceViewReader.changed = customViewReader.changed = viewReader?.changed;

	const prevPendingIdRef = useRef(pendingId);
	if (pendingId !== prevPendingIdRef.current) {
		const wasQuestion = prevPendingIdRef.current !== null;
		prevPendingIdRef.current = pendingId;
		if (pendingId && requiresReveal) {
			const arrival = revealArrival(wasQuestion);
			setExpanded(arrival.expanded);
			setRevealed(arrival.revealed);
		} else if (pendingId) {
			setExpanded(probeArrivalExpanded(atBottomRef.current));
		}
	}

	useEffect(() => {
		if (!pendingId || pendingId === initialPendingRef.current) return;
		if (!requiresReveal && atBottomRef.current) void suppressFoldDuringReveal();
	}, [pendingId]);

	const expandedRef = useRef(expanded);
	expandedRef.current = expanded;
	const pendingRef = useRef(ownsDock);
	pendingRef.current = ownsDock;
	const requiresRevealRef = useRef(requiresReveal);
	requiresRevealRef.current = requiresReveal;
	const revealedRef = useRef(revealed);
	revealedRef.current = revealed;

	const blockRef = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const mode = pluginQuestion
		? `plugin-question:${pendingId}`
		: unreadablePlugin
			? "unreadable-plugin-question"
			: pending
				? `question:${pending.key}`
				: practice
					? `practice:${pluginPractice?.snapshot.problemId ?? practice.toolCallId}`
					: "chat";

	useLayoutEffect(() => {
		if (!viewReader || !viewTargets) return;
		const read = (): import("@/src/core").PluginSessionViewInput => {
			if (pluginQuestion && pluginDraft && viewTargets.pluginQuestion) {
				return {
					...viewTargets.pluginQuestion,
					input: pluginQuestion.input,
					expanded,
					revealed: !revealPending,
					available: customViewReader.current?.().available ?? false,
					draft: pluginDraft,
				};
			}
			if (unreadablePlugin) {
				return {
					type: "unavailable",
					...(unavailableOccurrence ? { occurrence: unavailableOccurrence } : {}),
					expanded,
					revealed: !revealPending,
				};
			}
			if (pending) {
				const state = nativeViewReader.current?.();
				const target = state && state.question.id === pending.toolCallId ? viewTargets.answer(state.question) : undefined;
				return target && state
					? { ...target, expanded, revealed: !revealPending, available: true, draft: { ...state.draft, readingThinking } }
					: {
							type: "unavailable",
							occurrence: {
								messageId: pending.messageId,
								contentIndex: pending.contentIndex,
								toolCallId: pending.toolCallId,
								toolName: pending.tool,
							},
							expanded,
							revealed: !revealPending,
						};
			}
			if (pluginPractice && viewTargets.pluginProblem) {
				return {
					...viewTargets.pluginProblem,
					input: pluginPractice.snapshot.input,
					expanded,
					available: customViewReader.current?.().available ?? false,
					draft: pluginPractice.draft,
				};
			}
			if (practice && viewTargets.thinking) {
				return { ...viewTargets.thinking, expanded, draft: { thinking: practiceViewReader.current?.() ?? "" } };
			}
			return viewTargets.text;
		};
		viewReader.current = read;
		return () => {
			if (viewReader.current === read) viewReader.current = null;
		};
	});
	const unavailableViewKey = unavailableOccurrence ? pluginQuestionOccurrenceKey(unavailableOccurrence) : "";
	useLayoutEffect(() => {
		viewReader?.changed?.();
	}, [viewReader, mode, expanded, revealPending, readingThinking, unavailableViewKey]);

	const [flankW, setFlankW] = useState(0);
	const flankWRef = useRef(0);
	const geometryAtRef = useRef(0);
	useIsoLayoutEffect(() => {
		const block = blockRef.current;
		if (!block) return;
		const measure = () => {
			const next = Math.round(block.offsetWidth / 2 - DOCK_W / 2 - 2 * MARGIN_GAP);
			if (Math.abs(next - flankWRef.current) > 1) {
				flankWRef.current = next;
				setFlankW(next);
				geometryAtRef.current = Date.now();
			}
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(block);
		return () => ro.disconnect();
	}, []);

	const reserveRef = useRef(0);
	const offer = useCallback(
		(blockH: number) => {
			const next = blockH + GRADIENT_H;
			if (next <= reserveRef.current + 0.5 && pendingRef.current) return;
			if (shouldStampGeometryMute(next, reserveRef.current, pendingRef.current)) geometryAtRef.current = Date.now();
			reserveRef.current = next;
			onReserve(next);
		},
		[onReserve],
	);

	const [sbInset, setSbInset] = useState(0);
	const stateKey = dockStateKey(mode, ownsDock, expanded);
	const heightMorphRef = useRef<ReturnType<typeof createDockMorph> | null>(null);
	if (!heightMorphRef.current) heightMorphRef.current = createDockMorph();
	const retargetOpening = useCallback(() => heightMorphRef.current?.retarget(stateKey), [stateKey]);
	useIsoLayoutEffect(() => () => heightMorphRef.current?.dispose(), []);
	useDockHeight({
		scrollRef,
		blockRef,
		viewportRef,
		bodyRef,
		shellRef,
		contentRef,
		expanded,
		enabled: ownsDock,
		mode,
		onScrollbarInset: setSbInset,
		onHeight: offer,
		onLayout: retargetOpening,
	});

	const growthAtRef = useRef(0);
	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.firstElementChild as HTMLElement | null | undefined;
		if (!el || !content) return;
		let prevH = content.getBoundingClientRect().height;
		const ro = new ResizeObserver(() => {
			const h = content.getBoundingClientRect().height;
			if (h > prevH + 0.5) growthAtRef.current = Date.now();
			prevH = Math.max(prevH, h);
		});
		ro.observe(content);
		return () => ro.disconnect();
	}, [scrollRef]);

	useEffect(() => {
		const root = blockRef.current;
		const el = scrollRef.current;
		if (!root || !el) return;
		const onWheel = (e: WheelEvent) => forwardDockWheel(e, root, el);
		root.addEventListener("wheel", onWheel, { passive: false });
		return () => root.removeEventListener("wheel", onWheel);
	}, [scrollRef]);

	const expandIntentRef = useRef(false);
	const intentTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
	const suppressFoldDuringReveal = () => {
		expandIntentRef.current = true;
		clearTimeout(intentTimerRef.current);
		intentTimerRef.current = setTimeout(() => {
			expandIntentRef.current = false;
		}, 2000);
		return Promise.resolve(scrollToBottom()).finally(() => {
			clearTimeout(intentTimerRef.current);
			expandIntentRef.current = false;
		});
	};
	const expandAndReveal = () => {
		setRevealed(true);
		setExpanded(true);
		void suppressFoldDuringReveal();
	};
	const expandAndRevealRef = useRef(expandAndReveal);
	expandAndRevealRef.current = expandAndReveal;

	useEffect(() => {
		if ((!pending && !pluginQuestion && !unreadablePlugin) || expanded) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (
				e.key !== "Enter" ||
				e.altKey ||
				e.defaultPrevented ||
				pluginQuestionKeySuppressed(e) ||
				composingQuestionKey(e) ||
				!isInteractionScopeEligible(blockRef.current, controller)
			) {
				return;
			}
			if (e.shiftKey && !e.metaKey && !e.ctrlKey) return;
			const t = e.target as HTMLElement | null;
			if (
				t &&
				((t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") ||
					t.tagName === "TEXTAREA" ||
					t.isContentEditable ||
					t.closest("button"))
			) {
				return;
			}
			e.preventDefault();
			void finishDictation().then(() => {
				expandAndRevealRef.current();
			});
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [pending, pluginQuestion, unreadablePlugin, expanded, controller]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onScroll = () => {
			if (!pendingRef.current) return;
			if (Date.now() - geometryAtRef.current < 400) return;
			if (Date.now() - growthAtRef.current < 400) return;
			const d = el.scrollHeight - el.clientHeight - el.scrollTop;
			if (expandedRef.current) {
				if (d > COLLAPSE_DIST && !expandIntentRef.current && !atBottomRef.current) setExpanded(false);
			} else if (d < EXPAND_DIST) {
				if (requiresRevealRef.current && !revealedRef.current) return;
				setExpanded(true);
				void scrollToBottom();
			}
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => el.removeEventListener("scroll", onScroll);
	}, [scrollRef, scrollToBottom]);

	const measureBlock = () => {
		const b = blockRef.current;
		if (b) offer(b.getBoundingClientRect().height);
	};

	const initialModeRef = useRef(mode);
	const prevExpandedForFadeRef = useRef(expanded);
	useIsoLayoutEffect(() => {
		if (prevExpandedForFadeRef.current === expanded) return;
		prevExpandedForFadeRef.current = expanded;
		contentRef.current?.animate(
			[
				{ opacity: 0, transform: "translateY(6px)" },
				{ opacity: 1, transform: "translateY(0)" },
			],
			{ duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, [expanded]);

	useIsoLayoutEffect(() => {
		const el = shellRef.current;
		if (!el) return;
		heightMorphRef.current?.layout(el, stateKey, ownsDock && expanded, measureBlock);
	});

	const expandPractice = useCallback(() => {
		setExpanded(true);
		void suppressFoldDuringReveal();
	}, []);

	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0" style={{ right: sbInset }}>
			<div className="h-24 bg-gradient-to-t from-background via-background/85 to-transparent" />
			<div ref={blockRef} className="relative bg-background pb-5">
				<div className={DOCK}>
					<div ref={viewportRef} data-dock-viewport="" className="pointer-events-auto">
						<div ref={bodyRef}>
							{setupCta}
							{composerActions}
							{reconciliation === "failed" && (
								<div role="alert" className="mb-2 rounded-2xl border bg-card px-4 py-3 text-sm">
									Could not sync the saved session.{" "}
									<Button type="button" variant="ghost" onClick={onRetrySync}>
										Retry syncing
									</Button>
								</div>
							)}
							<QueuedSteersBody steers={queuedSteers} onEdit={onEditSteer} />
							{(pending || pluginQuestion) && requiresReveal && (
								<ReadingThinkingField
									inputRef={readingInputRef}
									value={readingThinking}
									revision={readingThinkingRevision}
									onChange={onReadingThinking}
									onEscape={dictationCancel}
									onOpen={
										!expanded
											? () => {
													void finishDictation().then(() => {
														expandAndRevealRef.current();
													});
												}
											: undefined
									}
									claim={revealPending}
								/>
							)}
							<div
								ref={shellRef}
								data-attachment-composer=""
								className="lh-surface-pop pointer-events-auto overflow-hidden rounded-2xl"
							>
								{preparationStatus}
								<SvgEscalationContext.Provider value={null}>
								<div
									ref={contentRef}
									key={mode}
									className={mode === initialModeRef.current ? "flow-root" : "flow-root dock-variant"}
								>
									{pluginQuestion && pluginDraft ? (
										<PluginQuestionDock
											viewReader={customViewReader}
											snapshot={pluginQuestion}
											chatId={chatId}
											draft={pluginDraft}
											expanded={expanded}
											reveal={revealPending}
											onExpand={expandAndReveal}
											ready={pluginReady}
											available={pluginAvailable}
											reconciliation={reconciliation}
											readingRef={readingInputRef}
											onMicAvailable={onPluginMicAvailable}
											send={onPluginSend}
											dismiss={onPluginDismiss}
											prepareSubmission={onPreparePluginQuestion}
										/>
									) : unreadablePlugin ? (
										<div className="px-4 py-3">
											{reconciliation === "syncing" && (
												<p role="status" className="text-sm text-muted-foreground">
													Preparing question…
												</p>
											)}
											{reconciliation === "ready" && (
												<>
													<p role="status" className="text-sm text-muted-foreground">
														Question unavailable
													</p>
													<Button
														type="button"
														variant="ghost"
														disabled={!pluginReady}
														onClick={() => {
															void finishDictation().then(onPluginDismiss);
														}}
													>
														Dismiss question
													</Button>
												</>
											)}
										</div>
									) : pending?.tool === CODE_EXERCISE_TOOL ? (
										<CodeExerciseDockHost
											input={pending.input}
											expanded={expanded}
											onExpand={expandAndReveal}
											onSubmit={onSubmitAnswer}
											onEscape={dictationCancel}
											compactionRunning={compactionRunning}
										/>
									) : pending ? (
										<QuestionDock
											viewReader={nativeViewReader}
											toolName={pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
											toolCallId={pending.toolCallId}
											input={pending.input as never}
											expanded={expanded}
											reveal={revealPending}
											phase={phase}
											onExpand={expandAndReveal}
											onSubmit={onSubmitAnswer}
											onPrepareSubmission={onPrepareBuiltin}
											hasPendingInput={onBuiltinPendingInput}
											preparing={preparing}
											initialDraft={initialQuestionDraft}
											onSaveDraft={onSaveQuestionDraft}
											workingRef={workingRef}
											onEscape={dictationCancel}
											dictationClaim={!revealPending}
											compactionRunning={compactionRunning}
										/>
									) : pluginPractice ? (
										<PluginProblemDock
											{...pluginPractice}
											viewReader={customViewReader}
											expanded={expanded}
											onExpand={expandPractice}
											registerQuoteTarget={registerQuoteTarget}
										/>
									) : practice && activeProblemToolName === PRACTICE_CHECK_TOOL ? (
										<PracticeCheckDock
											key={practice.toolCallId}
											problemCallId={practice.toolCallId}
											input={practice.input}
											expanded={expanded}
											onExpand={expandPractice}
											onSubmitStructured={(sub) => onSubmitStructured?.(sub)}
											onAction={(action, text) => onSubmitThinking(text, action)}
											onEscape={dictationCancel}
											compactionRunning={compactionRunning}
											disabled={practiceDisabled}
											registerQuoteTarget={registerQuoteTarget}
										/>
									) : practice && activeProblemToolName === PRACTICE_MATCH_TOOL ? (
										<PracticeMatchDock
											key={practice.toolCallId}
											problemCallId={practice.toolCallId}
											input={practice.input}
											expanded={expanded}
											onExpand={expandPractice}
											onSubmitStructured={(sub) => onSubmitStructured?.(sub)}
											onAction={(action, text) => onSubmitThinking(text, action)}
											onEscape={dictationCancel}
											compactionRunning={compactionRunning}
											disabled={practiceDisabled}
											registerQuoteTarget={registerQuoteTarget}
										/>
									) : practice && activeProblemToolName === PRACTICE_CODE_TOOL ? (
										<PracticeCodeDock
											key={practice.toolCallId}
											problemCallId={practice.toolCallId}
											input={practice.input}
											expanded={expanded}
											onExpand={expandPractice}
											onSubmitStructured={(sub) => onSubmitStructured?.(sub)}
											onAction={(action, text) => onSubmitThinking(text, action)}
											onEscape={dictationCancel}
											compactionRunning={compactionRunning}
											disabled={practiceDisabled}
											registerQuoteTarget={registerQuoteTarget}
										/>
									) : practice ? (
										<PracticeDock
											key={practice.toolCallId}
											viewReader={practiceViewReader}
											problemCallId={practice.toolCallId}
											input={practice.input as { statement: string }}
											expanded={expanded}
											onExpand={expandPractice}
											onSubmit={onSubmitThinking}
											onPrepareSubmission={onPrepareThinking}
											hasPendingInput={pendingThinkingInput}
											preparing={preparing}
											onEscape={dictationCancel}
											compactionRunning={compactionRunning}
											disabled={practiceDisabled}
											registerQuoteTarget={registerQuoteTarget}
										/>
									) : (
										composer
									)}
								</div>
								</SvgEscalationContext.Provider>
							</div>
						</div>
					</div>
					<StatsBar
						turns={turns}
						contextTokens={contextTokens}
						cliContextWindow={cliContextWindow}
						pricing={pricing}
						dictationSlot={dictationSlot}
						chatId={chatId}
						onModelChange={onModelChange}
					/>
					<ConversationScrollButton className="pointer-events-auto bottom-full mb-2" />
				</div>
				{(pending || pluginQuestion) && plan && (
					<Hint label="Open the full plan" side="bottom">
						<button
							type="button"
							data-testid="plan-marginalia"
							onClick={onOpenPlan}
							style={{ left: `calc(50% + ${DOCK_W / 2 + MARGIN_GAP}px)` }}
							className={`absolute bottom-5 right-4 top-0 cursor-pointer transition-opacity duration-300 ease-out ${
								expanded && flankW >= MARGIN_MIN_W
									? "pointer-events-auto opacity-100"
									: "pointer-events-none opacity-0"
							}`}
						>
							{plan}
						</button>
					</Hint>
				)}
			</div>
		</div>
	);
}
