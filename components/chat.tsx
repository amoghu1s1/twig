"use client";

import { createContext, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import dynamic from "next/dynamic";
import type { ImageContent } from "@earendil-works/pi-ai";
import { useChatSession } from "@/components/session";
import { usePlugins } from "./plugins";
import { PluginSubmissionRunner, SubmissionModelEpoch, type SubmissionAttempt } from "./plugin-submission-runner";
import {
	submissionImages,
	type BuiltinSubmissionCapture,
	type PrepareBuiltinSubmission,
	type PrepareThinkingSubmission,
	type PreparePluginQuestionSubmission,
	type PreparePluginProblemSubmission,
} from "./plugin-submission-adapters";
import { usePageSurfaceBoundary, SurfaceRegion } from "./plugin-surfaces";
import { findSurfaceBoundary } from "./plugin-surface-targets";
import { scheduleOpeningSubmission } from "./plugin-submission-opening";
import { PluginQuestionDock } from "./plugin-question-dock";
import { capturePluginQuestionDismissal, confirmPluginQuestionDismissal, type PluginQuestionDismissalTarget } from "./plugin-question-dismissal";
import type { SessionInputViewReader, ViewReaderRef } from "./session-view-readers";
import { editableUserMessage, visibleQueuedSteers, type PluginQuestionDraft } from "@/components/session-core";
import { useModelSetup, selectedModelUnavailable, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import {
	Conversation,
	ConversationContent,
	ConversationEmptyState,
} from "@/components/ai-elements/conversation";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { BrailleSpinner } from "@/components/braille-spinner";
import { LhMark } from "@/components/lh-mark";
import { ChatSessionComposer } from "@/components/composer";
import { useEnterSubmits } from "@/components/enter-submits";
import { clearOpeningPrompt, readOpeningPromptEntry, stashOpeningPrompt, OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { DictationBar, finishDictation, joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { JobsContext } from "@/components/jobs-context";
import { useServerEvent, useServerResync } from "@/components/server-events";
import {
	isProviderKeyRefusal,
	activeProblemOccurrenceOf,
	buildAnswer,
	cliContextWindowOf,
	latestReadablePassageTarget,
	messageAnchorId,
	pendingPluginQuestionOf,
	planNodeJumpTargets,
	pluginQuestionCallsOf,
	pluginQuestionOccurrenceKey,
	sideEntryPoints,
	sideSegmentId,
	textPartMessageId,
	toClientQuestion,
	validatePluginBuiltinSubmissionAnswer,
	kbdEventForAction as kbdEventForChat,
	type ChatInput,
	type ChatSettings,
	type LhMessage,
	type ModelSlotName,
	type PersistedChatKind,
	type PluginQuestionSnapshot,
	type PluginSubmission,
	type PluginSubmissionTarget,
	type QuestionCall,
	type QuestionData,
} from "@/src/core";
import { createPluginSessionActionContext, type PluginSessionViewInput } from "@/src/core";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { createCiteAction, type CitationEditTarget } from "@/components/citation-actions";
import type { CitationActions } from "@/components/citation-chip";
import { revealCitationSource } from "@/components/citation-source";
import { createSideQuestionActions, SideThreadBody, SideThreadPanel, SideThreadPopover } from "@/components/side-thread";
import { useSideThread, type SideThreadOpenArgs } from "@/components/use-side-thread";
import { latestTree, planExists } from "@/components/plan-tree";
import { SessionMermaidContext, type SessionImage } from "@/components/session-mermaid";
import { AbortTurnDialog, type AbortMode } from "@/components/abort-turn-dialog";
import { MessageCircleQuestionIcon } from "@/components/icons";
import { useRouter } from "next/navigation";
import { SessionFind, sessionFindHasForegroundLayer } from "@/components/session-find";
import type { CollapsedSearchSource } from "@/components/session-find-dom";
import { scrollSessionTarget, scrollSessionToBottom, scrollSessionToTop, SessionMessageNavigation } from "@/components/session-navigation";
import { CardCollapseProvider, CardCollapseStore } from "@/components/card-collapse-state";
import { ChatHighlightsProvider } from "@/components/highlights";
import type { SessionHeadingItem } from "@/components/session-outline";
import { SessionTurnRail, extractSessionTurns } from "@/components/session-turn-rail";
import type { SentenceReaderPassage } from "@/components/sentence-reader";
import type { PluginProblemDockProps } from "./plugin-problem-dock";
import { readPluginProblemSubmission, pluginProblemForCall } from "@/src/core";
import { ReadingsTray, useReadingsTray } from "@/components/readings/readings-tray";
import { SessionReadingsContext } from "@/components/readings/api";
import { PassageReadDeeper } from "@/components/readings/passage-action";
import { SideChatProvider, composerSideAnchor, parseBtw, SideChatStore } from "@/components/side-chat-state";
import { SideSelectionAsk } from "@/components/side-chat";
import { NotesController, NotesProvider } from "@/components/notes-state";
import { NotesPanel } from "@/components/notes-panel";
import { MistakesContext, useChatMistakes } from "@/components/mistakes-context";
import type { AnswerData, ArtifactPartProps, AttachmentRecord, CodeExerciseAnswerData, DraftImage, JobRecord, Phase3, PluginProblemSnapshot, QuestionAnswerData, QuestionFormDraft, TurnUsage, SessionPricing } from "@/src/core";
import type { LhViewMessage } from "@/src/core";
import { ContextAttachControl, mergeAttachments } from "@/components/attachments";
import { ComposerActions } from "@/components/composer-actions";
import { useImageDraft } from "@/components/draft-images";
import { useImageLightbox } from "@/components/image-lightbox";
import { Button } from "@/components/ui/button";
import {
	activeProblemOf,
	isPracticePoseTool,
	normalizePracticeMeta,
	pendingQuestionOf,
	malformedQuestionsOf,
	dismissedAnswer,
	dismissedCodeAnswer,
	endsInFailedTurn,
	parseCodeExerciseInput,
	PRACTICE_WRAP_UP_TEXT,
	findPendingToolCall,
	phaseAt3,
	phaseTimeline,
	toolQuestionKind,
	questionNeedsReveal,
	type PracticeSessionMeta,
	type PracticeThinkingAction,
} from "@/src/core";
import { currentUserThinkingOpen, setAllUserThinkingOpen } from "@/components/thinking-block";
import { TranscriptMessageRow } from "./chat/transcript-row";
import { ChatTopBar } from "./chat/chat-top-bar";
import { DockOverlay } from "./chat/chat-dock-slot";
import { formatBlockquoteInsertion, useQuoteRouter } from "./chat/use-quote-router";
import { SvgEscalationContext, type SvgEscalationState } from "@/components/svg-escalation";

// Lazy dialogs/overlays (Wave 4): each splits into its own chunk and loads
// only under its existing open condition below — SetupDialog mounts only
// while setupOpen (it renders null closed, so the gate is unobservable),
// PlanPopup only while planOpen, SentenceReader only with a passage,
// MermaidOverlay only with a focus. The dictation bar stays static.
// PlanMarginalia likewise (Wave 4b): it renders only when a plan exists
// AND a question owns the dock (planSlot gate below), so dagre (via
// plan-block) loads on demand instead of in the chat chunk; planExists
// itself is the pure plan-tree import above.
const SetupDialog = dynamic(() => import("@/components/setup-dialog").then((m) => m.SetupDialog), { ssr: false });
const SentenceReader = dynamic(() => import("@/components/sentence-reader").then((m) => m.SentenceReader), { ssr: false });
const PlanPopup = dynamic(() => import("@/components/plan-block").then((m) => m.PlanPopup), { ssr: false });
const PlanMarginalia = dynamic(() => import("@/components/plan-window").then((m) => m.PlanMarginalia), { ssr: false });
const MermaidOverlay = dynamic(() => import("@/components/session-overlay").then((m) => m.MermaidOverlay), { ssr: false });

const EMPTY_ATTACHMENTS: readonly AttachmentRecord[] = [];
const DEFAULT_TOOL_AVAILABILITY = { visual: true, demo: true } as const;

/** One width for everything: transcript, cards, and the bottom blob share this column. */
/**
 * Width tokens (wave-5 reskin, owner decision): the teaching PROSE spans the
 * full session width with a thin px-6 margin; the composer/question DOCK is
 * deliberately narrower (~46rem centered) per the reference. Same ELEMENT,
 * same place — width polish only.
 */
const COLUMN = "mx-auto w-full max-w-[var(--lh-prose-width,46rem)] px-6";

/**
 * Server-sync channel for artifact renderers: the CENTRAL jobs poll in Chat
 * calls syncFromServer() when a background job settles — the wake turn's
 * steer + response are already persisted by then, so fresh messages replace
 * local state in one pull. sendText feeds the demo error-fix loop.
 * (contracts.ts "THE ASYNC PROTOCOL" §4.)
 */
export const ChatActionsContext = createContext<{
	chatId: string;
	syncFromServer: () => Promise<void>;
	/** Send a user message into the session (demo error-fix loop, W6). */
	sendText: (text: string) => void;
	/** Opens the model setup dialog (BYOK, 2026-09-22): refused job cards
	 *  deep-link into the same SetupDialog the send interception uses. */
	openSetup: () => void;
	/** Live send-text readiness mirroring prepareText's guard (optional for legacy/test mocks). */
	canSendText?: boolean;
	/** Human-readable reason sendText is currently blocked. */
	blockedReason?: string;
} | null>(null);

import {
	parseModelsRefusal,
	friendlyErrorMessage,
	parseProviderKeyRefusal,
	parseImageRefusal,
	retryFailedResponse,
	isSubagentSteer,
	initialPromptOwed,
	escAbortTarget,
	editNeedsConfirm,
	revealArrival,
	probeArrivalExpanded,
	shouldStampGeometryMute,
	type EscAbortTarget,
} from "./chat/chat-helpers";
export {
	DockOverlay,
	parseModelsRefusal,
	friendlyErrorMessage,
	parseProviderKeyRefusal,
	retryFailedResponse,
	initialPromptOwed,
	escAbortTarget,
	editNeedsConfirm,
	revealArrival,
	probeArrivalExpanded,
	shouldStampGeometryMute,
	type EscAbortTarget,
};

/** One immediate optimistic placeholder; only its wording changes during
 * host-managed submission evaluation. The spinner keeps its identity. */
export function PendingTurnIndicator({ evaluating }: { evaluating: boolean }) {
	return (
		<span className="flex items-center gap-2 font-ui text-xs font-medium text-muted-foreground">
			<BrailleSpinner label={evaluating ? "Evaluating" : "Thinking"} />
			<Shimmer duration={1}>{evaluating ? "Evaluating…" : "Thinking…"}</Shimmer>
		</span>
	);
}

/**
 * The teaching session. All chat state lives in useChat; the server persists
 * the canonical transcript after every turn.
 *
 * The bottom blob is ONE persistent shell whose contents swap (chat composer ↔
 * question dock ↔ collapsed bar). The shell is sticky INSIDE the scroller —
 * never overlapping the transcript at rest, never covering the scrollbar —
 * and DockOverlay animates its height on variant changes.
 */
export function Chat({
	chatId,
	title,
	initialMessages,
	initialNotes = "",
	initialError,
	initialPrompt,
	initiallyInFlight,
	initiallyCompacting = false,
	initialConfigured = false,
	initialToolAvailability = DEFAULT_TOOL_AVAILABILITY,
	kind = "teach",
	initialAttachments = [],
	initialPracticeMeta,
	legacyArchived = false,
}: {
	chatId: string;
	title: string;
	initialMessages: LhMessage[];
	/** The record's saved notes: the first paint's text (the mount refetch is
	 *  the truth — Back/Forward can replay a stale page payload). */
	initialNotes?: string;
	/** Memory-only settlement notice supplied on reopening. */
	initialError?: string;
	/** The session kind: practice and archived capstone render no phase
	 *  chip (no probe→teach arc applies); a kind badge rides the header instead. */
	kind?: PersistedChatKind;
	initialPrompt?: string;
	/** A teacher turn is running server-side but attached to no client
	 * (navigated away mid-turn, returned while in flight). */
	initiallyInFlight?: boolean;
	/** A compaction holds the chat's model gate at mount (navigated away
	 * mid-compaction — the registry is live server state, the
	 * compaction-changed event already fired). The transcript spinner
	 * and send gates key on it. */
	initiallyCompacting?: boolean;
	/** slotsConfigured(server record) — the persistent setup CTA keys on
	 *  it (BYOK, owner 2026-09-22). The server gate stays the truth; this
	 *  only decides whether the pill rides the composer. */
	initialConfigured?: boolean;
	/** Server-read agent.tools toggle flags for visual/demo escalation buttons. */
	initialToolAvailability?: { visual: boolean; demo: boolean };
	/** The session's context attachments: names for the transcript's chips;
	 *  grows as the composer uploads more. */
	initialAttachments?: AttachmentRecord[];
	/** Practice v2 per-session dials persisted on ChatRecord.practice. */
	initialPracticeMeta?: PracticeSessionMeta;
	/** Pre-existing capstone sessions remain viewable in read-only mode. */
	legacyArchived?: boolean;
}) {
	const [practiceMeta, setPracticeMeta] = useState<PracticeSessionMeta>(() => normalizePracticeMeta(initialPracticeMeta));
	useEffect(() => {
		if (initialPracticeMeta) setPracticeMeta(normalizePracticeMeta(initialPracticeMeta));
	}, [initialPracticeMeta]);
	const updatePracticeDial = useCallback(
		(patch: Partial<PracticeSessionMeta>) => {
			setPracticeMeta((prev) => {
				const next = normalizePracticeMeta({ ...prev, ...patch });
				void fetch(`/api/chats/${encodeURIComponent(chatId)}/practice`, {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(patch),
				}).catch(() => {});
				return next;
			});
		},
		[chatId],
	);
	// Reattach plumbing (background-turn runner wave): the hook holds the
	// settled terminal's callback — a stable ref assigned below, once
	// syncFromServer exists (refs, not closures: no stale capture).
	const reattachSettledRef = useRef<() => void>(() => {});
	const router = useRouter();

	// Notes (notes wave): one controller per view; the panel, the chip and
	// the selection action read it through context.
	const [notes] = useState(() => new NotesController(chatId, initialNotes));

	// The side-question store (side-question wave): created here so the
	// composer's /btw handler can use it directly; the provider below
	// publishes it to the block seam and the selection action.
	const sideStoreRef = useRef<SideChatStore | null>(null);
	if (sideStoreRef.current === null || sideStoreRef.current.chatId !== chatId || !(sideStoreRef.current instanceof SideChatStore)) {
		sideStoreRef.current = new SideChatStore(chatId);
	}
	const sideStore = sideStoreRef.current;

	const cardCollapseRef = useRef<CardCollapseStore | null>(null);
	if (cardCollapseRef.current === null || cardCollapseRef.current.chatId !== chatId) {
		cardCollapseRef.current = new CardCollapseStore(chatId);
	}
	const cardCollapseStore = cardCollapseRef.current;

	// THE SESSION HOOK (Wave D, owner-approved 2026-09-26): the app-owned
	// replacement for useChat + the AI-SDK transport. The record is native
	// history; the VIEW (grouped, golden-master) is derived client-side
	// (core/view.ts projectView); sends are ONE explicit input event each
	// ({chatId, input} — the stash indirection died with the SDK), and the
	// turn stream is the VERBATIM AgentEvent passthrough the server emits.
	const { canonicalMessages, reconciliation, reconcile, pluginQuestionAvailability, pluginProblemAvailability, pluginQuestionDraft, pluginProblemDraft, dismissPluginQuestion, readRecord, messages, nativeMessages, hasConfirmedConversation, contextTokens, send, continueIfOwed, steer, editSteer, rewind, steerQueue, submitAnswer, dismissQuestion, dismissProblem, questionDraft, saveQuestionDraft, setMessages, adoptRecord, status, evaluating, error, stop, clearError, resumeStream, setReattachSettled } =
		useChatSession({ chatId, initialMessages, initialError, initiallyInFlight });

	const controller = useOptionalInteractionLayers();
	const sessionFindScopeRef = useRef<HTMLDivElement | null>(null);
	const pathname = usePathname();
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === `/chat/${encodeURIComponent(chatId)}`, viewKey: chatId, bodyRef: sessionFindScopeRef });
	const { manager: pluginManager } = usePlugins();
	const [, submissionChanged] = useState(0);
	const [preparationError, setPreparationError] = useState<string>();
	const [submissionRunner] = useState(() => new PluginSubmissionRunner(() => submissionChanged(n => n + 1)));
	const [submissionModel] = useState(() => new SubmissionModelEpoch());
	const submissionMounted = useRef(true);
	useEffect(() => { submissionMounted.current = true; return () => { submissionMounted.current = false; submissionRunner.dispose(); }; }, [submissionRunner]);
	useEffect(() => () => submissionRunner.dispose(), [surfaceTarget, submissionRunner]);
	const inputViewReader = useRef<(() => PluginSessionViewInput) | null>(null) as SessionInputViewReader;
	const refreshPluginActions = useRef<(() => void) | null>(null);
	const notifyViewChanged = useCallback(() => { if (submissionMounted.current) refreshPluginActions.current?.(); }, []);
	inputViewReader.changed = notifyViewChanged;
	const submissionLive = useRef({ nativeMessages, surfaceTarget, ready: true });
	submissionLive.current = { nativeMessages, surfaceTarget, ready: true };
	const runSubmission = async (target: PluginSubmissionTarget, capture: () => PluginSubmission | Promise<PluginSubmission>, current: () => boolean, deliver: (prepared: PluginSubmission, attempt: SubmissionAttempt) => Promise<boolean>): Promise<boolean> => {
		const modelRevision = submissionModel.capture();
		const attempt = submissionRunner.begin(target, pluginManager?.captureSubmissionInterceptors() ?? [], () => submissionMounted.current && submissionModel.isCurrent(modelRevision) && submissionLive.current.surfaceTarget === target.surfaceTarget && !!findSurfaceBoundary(target.surfaceTarget) && current());
		if (!attempt) return false;
		setPreparationError(undefined);
		try {
			const input = await attempt.finalize(async () => { await finishDictation(); return capture(); });
			const prepared = await attempt.prepare(input, submissionLive.current.nativeMessages);
			if (!prepared) return false;
			attempt.check();
			return await deliver(prepared, attempt);
		} catch (error) {
			attempt.cancel(); attempt.refused();
			if (!(error instanceof DOMException && error.name === "AbortError")) setPreparationError(attempt.preparationFailure(error).message);
			return false;
		}
	};
	const textTarget = (): Extract<PluginSubmissionTarget, { type: "text" }> | undefined => surfaceTarget ? { type: "text", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget, channels: ["content"] } : undefined;
	const scrollContextRef = useRef<StickToBottomContext | null>(null);
	const sideEntries = useMemo(() => sideEntryPoints(nativeMessages, messages), [nativeMessages, messages]);

	// The reattach settled terminal → the sync-and-continue seam (below).
	setReattachSettled(() => reattachSettledRef.current());

	// A turn running server-side, attached to no live view of ours (navigate
	// away mid-turn, or a wake turn discovered mid-session): the reattach
	// stream is the primary channel (resumeStream — the same rendering path
	// as a live turn); this flag is the FALLBACK liveness source — it gates
	// the composer, shows the pre-first-chunk shimmer, and drives the 1500ms
	// record poll that adopts at settle if the stream can't attach.
	const [turnInFlight, setTurnInFlight] = useState(initiallyInFlight ?? false);

	// Session title: click-to-rename (owner, 2026-09-17). Clicking the header
	// title opens edit mode with everything selected — typing replaces, arrows
	// move inside. Enter or a click away commits (PUT /api/chats/:id); Escape
	// discards. The server never bumps updatedAt on a rename (sidebar order
	// must not churn), and the sidebar patch is instant via the window event —
	// its 2.5s poll is only a backstop.
	const [titleText, setTitleText] = useState(title);
	const [renaming, setRenaming] = useState(false);
	const [titleDraft, setTitleDraft] = useState("");
	const titleInputRef = useRef<HTMLInputElement | null>(null);

	const commitRename = useCallback(
		async (next: string) => {
			setRenaming(false);
			const t = next.trim();
			if (t === "" || t === titleText) return; // empty commit = discard
			try {
				const res = await fetch(`/api/chats/${chatId}`, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ title: t }),
				});
				if (!res.ok) throw new Error(`rename failed: ${res.status}`);
				setTitleText(t);
				window.dispatchEvent(
					new CustomEvent("lh:chat-renamed", { detail: { id: chatId, title: t } }),
				);
			} catch (err) {
				console.error("rename failed:", err); // keep the old title
			}
		},
		[chatId, titleText],
	);

	// Select-all when edit mode opens: the click means "replace", so the
	// whole title highlights on entry (owner ask, 2026-09-17).
	useEffect(() => {
		if (renaming) {
			const el = titleInputRef.current;
			if (el) {
					el.focus();
					el.select();
			}
		}
	}, [renaming]);

	// ── Keyboard seams (shortcut wave A, 2026-09-17) ──
	// F2 opens the title rename (the chat header owns the editing state).
	useEffect(() => {
		const onRename = () => {
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			setTitleDraft(titleText);
			setRenaming(true);
		};
		window.addEventListener("lh:kbd-rename-session", onRename);
		return () => window.removeEventListener("lh:kbd-rename-session", onRename);
	}, [titleText, controller]);

	// The OTHER rename surface (wave 6: the sidebar's inline rename): its
	// commit dispatches the same lh:chat-renamed event this header's rename
	// does — if it renamed THIS chat, patch the header title in place (the
	// event is the single source of truth; the header is one more listener).
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			if (id === chatId) setTitleText((prev) => (title !== prev ? title : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, [chatId]);

	// The Esc chain's last link: abort the turn. The background runner
	// decoupled turns from views, so the abort is ALWAYS the remote kill
	// (POST /api/activity/abort — any in-flight turn dies server-side, our
	// view renders the aborted-partial close when the finish arrives). A
	// LOCAL view also detaches first — stop() settles the client instantly
	// and keeps the partial; the server-side partial persists via the
	// abort's own onFinish. Inert when nothing runs (busyRef gate).
	const abortInFlightTurn = useCallback(() => {
		if (localStreamRef.current) stop();
		void fetch("/api/activity/abort", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "turn", id: chatId }),
		}).catch(() => {
			/* transient — the turn settles on its own; the record poll adopts */
		});
		// 409 not_running is the benign raced-settle: the stream's finish
			// already settled the view (or the poll fallback adopts) — nothing owed.
	}, [chatId, stop]);
	// ESC-abort guard (owner, 2026-10-02): the abort chain opens a confirm
	// popup EVERYWHERE (streams and pending questions alike). Both window
	// listeners fire per Esc, so the state gate here — not stopPropagation
	// ordering — is what keeps the popup's own Esc from chaining.
	// LAYERED ESC (owner, 2026-10-04): an open overlay CLAIMS Esc — closing
	// itself — before the abort chain may open its confirm. A mermaid focus,
	// the plan popup, or the setup dialog over a pending question must not
	// dismiss the question underneath.
	const [abortAsk, setAbortAsk] = useState<AbortMode | null>(null);
	const abortAskRef = useRef<AbortMode | null>(null);
	abortAskRef.current = abortAsk;
	// Edit-last-message (issue #321): the confirm popup carries the message it
	// will rewind, and a ref reaches the page-level action defined further down.
	const pendingEditRef = useRef<string | null>(null);
	const editLastMessageRef = useRef<(messageId: string) => void>(() => {});
	// The plugin question the confirm popup will dismiss (its own flow, above
	// the built-in question branch: plugin editors own opaque answer values).
	const pluginAbortTarget = useRef<PluginQuestionDismissalTarget | null>(null);
	const pluginDismissal = useRef({ canonicalMessages, reconciliation, stop, dismissPluginQuestion });
	pluginDismissal.current = { canonicalMessages, reconciliation, stop, dismissPluginQuestion };
	const closeAbortAsk = useCallback(() => { pluginAbortTarget.current = null; setAbortAsk(null); }, []);
	useEffect(() => {
		const onAbort = (e: Event) => {
			if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
			const pluginQuestion = capturePluginQuestionDismissal(pluginDismissal.current.canonicalMessages);
			const target = escAbortTarget({
				abortAsk: abortAskRef.current !== null,
				sideThread: sideThreadOpenRef.current,
				mermaidFocus: mermaidFocusRef.current !== null || figureFocusRef.current !== null,
				planOpen: planOpenRef.current,
				setupOpen: setupOpenRef.current,
				pending: pendingRef.current !== null || pluginQuestion !== null,
				problem: activeProblemRef.current !== null,
				busy: busyRef.current,
			});
			if (target === "side-thread") closeSideThreadRef.current();
			else if (target === "question") { pluginAbortTarget.current = pluginQuestion; setAbortAsk("question"); }
			else if (target === "problem") setAbortAsk("problem");
			else if (target === "turn") setAbortAsk("turn");
			else if (target === "mermaid") setMermaidFocus(null);
			else if (target === "plan") setPlanOpen(false);
			// setup closes itself; null = nothing to do — both claimed.
			// Claim the Esc whenever a layer took it (or a confirm is already
			// up); an unclaimed Esc lets the dispatcher blur the focused field.
			if (target !== null || abortAskRef.current !== null) e.preventDefault();
		};
		window.addEventListener("lh:kbd-abort-turn", onAbort);
		return () => window.removeEventListener("lh:kbd-abort-turn", onAbort);
	}, [controller]);
	const confirmAbort = useCallback(
		(mode: AbortMode) => {
			const pluginQuestion = pluginAbortTarget.current;
			closeAbortAsk();
			if (mode === "question" && pluginQuestion) {
				confirmPluginQuestionDismissal(pluginQuestion, pluginDismissal.current);
				return;
			}
			if (mode === "edit") {
				const messageId = pendingEditRef.current;
				pendingEditRef.current = null;
				if (messageId) editLastMessageRef.current(messageId);
				return;
			}
			if (mode === "turn") {
				abortInFlightTurn();
				return;
			}
			// From a pending question the dismiss is silent (A2, 2026-10-03):
			// the skipped toolResult lands via the SILENT route, no turn, no
			// wake — the next plain send is the wake. MID-TURN (owner,
			// 2026-10-04 — the GLM loop): the question can only dangle because a
			// turn is STILL RUNNING, so the discard ALSO kills that turn; the
			// route parks the dismissal (202) and the settle applies it.
			const p = pendingRef.current;
			if (p) {
				const question = (p.input as { question?: string } | null)?.question ?? "";
				const reading = readingThinkingRef.current.trim() || undefined;
				clearReadingThinking();
				const kind = toolQuestionKind(p.tool);
				if (kind === "code-exercise") {
					// Code exercises have no reading-thinking channel: the draft is
					// cleared above and never rides this answer.
					const exercise = parseCodeExerciseInput(p.input);
					void dismissQuestion(
						p.toolCallId,
						dismissedCodeAnswer({ language: exercise?.language ?? "python", question: exercise?.question ?? question }),
						p.key,
					);
				} else {
					const answer = dismissedAnswer(kind, question);
					void dismissQuestion(p.toolCallId, reading ? { ...answer, readingThinking: reading } : answer, p.key);
				}
				if (busyRef.current) abortInFlightTurn();
				return;
			}
			// The practice discard (owner, 2026-10-04): ask-style — the
			// silent marker route; the conclude synthesis rides the user's
			// next input. The composer returns immediately. Mid-turn the
			// discard also kills the running turn (same park + settle law).
			const problem = activeProblemRef.current;
			if (problem) {
				void dismissProblem(problem.toolCallId);
				if (busyRef.current) abortInFlightTurn();
			}
		},
		[abortInFlightTurn, dismissQuestion, dismissProblem, closeAbortAsk],
	);
	// Mount continuation: if the stored transcript ends with a fulfilled tool
	// (a job result landed while no client was open), resume the lesson — the
	// SDK's sendAutomaticallyWhen only fires inside addToolOutput, so reloads
	// need this nudge. Once per mount; the turn that follows ends in text (or
	// a pending question), so no loop. NEVER while a turn is already running
	// server-side — that would double-run the teacher (the server would 409
	// it; the poll below resumes instead).
	const mountContinuation = useRef(false);
	useEffect(() => {
		if (mountContinuation.current) return;
		mountContinuation.current = true;
		if (!turnInFlight) continueIfOwed(initialMessages);
		// mount-only by design (turnInFlight read at initial value)
	}, []);

	// ── Plugin dock ownership (plugin wave) ──
	// A plugin-rendered question or an unreadable plugin question owns the
	// dock exactly like a built-in question: it replaces the composer, gates
	// sends, and drives the canonical read so the host's snapshot is current.
	const pendingPlugin = pendingPluginQuestionOf(canonicalMessages);
	const unreadablePlugin = pluginQuestionCallsOf(canonicalMessages).find(call => call.status === "unreadable");
	const pluginOwnsDock = !!pendingPlugin || !!unreadablePlugin;
	const [pluginMicAvailable, setPluginMicAvailable] = useState(false);
	const pluginProblemIdentity = activeProblemOf(canonicalMessages)?.pluginProblem?.problemId;
	const pluginCanonicalIdentity = pendingPlugin?.questionId ?? (unreadablePlugin ? pluginQuestionOccurrenceKey(unreadablePlugin.occurrence) : pluginProblemIdentity ?? null);
	useEffect(() => {
		// Effect reconnection (including StrictMode replay) must renew the
		// canonical read; a retained identity ref cannot certify a connection.
		if (pluginCanonicalIdentity) void reconcile();
	}, [pluginCanonicalIdentity, reconcile]);
	useServerEvent("plugins-changed", () => {
		if ((pluginOwnsDock || pluginProblemIdentity) && status !== "submitted" && status !== "streaming") void reconcile();
	});

	const pending = useMemo(
		() => findPendingToolCall(messages, pendingQuestionOf(nativeMessages)),
		[messages, nativeMessages],
	);
	const malformedQuestions = useMemo(() => malformedQuestionsOf(nativeMessages), [nativeMessages]);
	// The abort handler reads the pending question from a ref (the window
	// listener is mount-scoped; the value it needs is render-scoped).
	const pendingRef = useRef(pending);
	pendingRef.current = pending;

	// THE ACTIVE PRACTICE PROBLEM (practice sessions, 2026-10-04): the
	// same dock-ownership rule as a pending question — an active problem
	// replaces the composer. Computed from the NATIVE record (the fold is
	// the gate the tools themselves read), not the projected view.
	const activeProblem = useMemo(() => activeProblemOf(nativeMessages), [nativeMessages]);
	const activeProblemOccurrence = useMemo(() => activeProblemOccurrenceOf(nativeMessages), [nativeMessages]);
	const activeProblemRef = useRef(activeProblem);
	activeProblemRef.current = activeProblem;

	const localStream = status === "submitted" || status === "streaming";
	const busy = localStream || turnInFlight || reconciliation !== "ready";
	const busyRef = useRef(busy);
	busyRef.current = busy;
	// The attach handoff (stream-reattach wave): the moment a resumed
	// stream takes over the rendering — the SDK left "ready", so
	// submitted/streaming means chunks are flowing — localStream covers
	// busy/shimmer/gates on its own. Keeping turnInFlight set would only
	// double-render the shimmer and keep the 1500ms fallback poll fighting
	// the live stream it was a fallback FOR.
	useEffect(() => {
		if (turnInFlight && (status === "submitted" || status === "streaming")) setTurnInFlight(false);
	}, [status, turnInFlight]);

	// Mid-session discovery (jobs poll, handoff watch): a server-side turn
	// exists that none of our views holds — attach to it through the same
	// resume path as mount reattach (live rendering, instant catch-up). The
	// flag stays as the fallback until the stream attaches (watcher above);
	// concurrent resume calls are SDK-guarded (a newer one aborts the older
	// request), so discovery ticks re-firing this are harmless.
	const turnInFlightRef = useRef(turnInFlight);
	turnInFlightRef.current = turnInFlight;
	const attachToRunningTurn = useCallback(() => {
		setTurnInFlight(true);
		void resumeStream();
	}, [resumeStream]);

	// The practice dock's send (ONE lane, owner 2026-10-05): POSTs the
	// thinking against the ACTIVE problem — whether it claims an answer is
	// read from the text by the agent, not declared here. Starts a turn;
	// the dock stays mounted (the problem is still active until the agent
	// concludes).
	const submitThinking = useCallback(
		(text: string, action?: PracticeThinkingAction, images?: ImageContent[]) => {
			const problem = activeProblemRef.current;
			if (!problem) return;
			const occurrence = activeProblemOccurrenceOf(submissionLive.current.nativeMessages) ?? undefined;
			void send({
				type: "thinking",
				problemCallId: problem.toolCallId,
				text,
				...(action ? { action } : {}),
				...(images?.length ? { images } : {}),
				...(images?.length && occurrence ? { occurrence } : {}),
			});
		},
		[send],
	);
	const submitStructured = useCallback(
		(submission: {
			format: "check" | "match" | "code";
			payload: Record<string, unknown>;
			passed: boolean;
			thinking?: string;
			summaryText: string;
		}) => {
			const problem = activeProblemRef.current;
			if (!problem) return;
			const occurrence = activeProblemOccurrenceOf(submissionLive.current.nativeMessages) ?? undefined;
			void send({
				type: "practice-structured-submit",
				problemCallId: problem.toolCallId,
				...submission,
				...(occurrence ? { occurrence } : {}),
			});
		},
		[send],
	);

	// Teach-phase check (W5, vision §2): a pending QUIZ that lands once a
	// plan node is OCCUPIED (phaseAt3 "teach") starts collapsed behind a
	// "Check your understanding" reveal button; probe- and plan-phase
	// questions auto-open as today. Both teach quizzing tools obey the
	// law (owner, 2026-10-09: explain checks join quiz checks behind the
	// reveal); predictions of either mechanic and ask always arrive open.
	// A pending question can never precede its phase's seam in the transcript (the teacher's turn
	// ends at the question call), so the session's current phase IS the
	// question's phase.
	const requiresReveal = pendingPlugin ? pendingPlugin.variant === "teach" && pendingPlugin.input.type === "check" : pending !== null && questionNeedsReveal(pending.tool, pending.input, phaseAt3(messages));

	/* The READING-THINKING channel (owner 2026-10-03): a draft field for
	 * thinking while reading the teaching prose, mounted while a check waits
	 * behind its reveal, riding the check answer (or its dismissal) as the
	 * separate `readingThinking` field. Reset per pending question. */
	const [readingThinkingSeed, setReadingThinkingSeed] = useState({ questionId: null as string | null, value: "", revision: 0 });
	const readingThinkingRef = useRef("");

	// ⌘T (toggle-user-thinking, owner round 2026-10-07): set EVERY user
	// thinking row to one state — transcript rows default open, so the
	// first press collapses everything, the second re-expands.
	useEffect(() => {
		const onToggle = () => {
			if (isInteractionScopeEligible(sessionFindScopeRef.current, controller)) setAllUserThinkingOpen(!currentUserThinkingOpen());
		};
		window.addEventListener(kbdEventForChat("toggle-user-thinking"), onToggle);
		return () => window.removeEventListener(kbdEventForChat("toggle-user-thinking"), onToggle);
	}, [controller]);
	const applyReadingThinking = useCallback((v: string) => {
		readingThinkingRef.current = v;
	}, []);
	const clearReadingThinking = useCallback(() => {
		readingThinkingRef.current = "";
		setReadingThinkingSeed((previous) => ({ ...previous, value: "", revision: previous.revision + 1 }));
	}, []);
	const pendingQuestionId = pendingPlugin ? pluginQuestionOccurrenceKey(pendingPlugin.occurrence) : pending?.key ?? null;
	useLayoutEffect(() => {
		// Different calls never share a draft; a failed submission of THIS
		// call restores the reading channel alongside the form's snapshot.
		const value = pendingPlugin ? pluginQuestionDraft(pendingPlugin).readingThinking : pendingQuestionId ? questionDraft(pendingQuestionId)?.readingThinking ?? "" : "";
		readingThinkingRef.current = value;
		setReadingThinkingSeed((previous) =>
			previous.questionId === pendingQuestionId && previous.value === value
				? previous
				: { questionId: pendingQuestionId, value, revision: previous.revision + 1 },
		);
	}, [pendingQuestionId, questionDraft, pluginQuestionDraft]);

	// The phase at every message (one linear fold): the transcript draws a
	// color-coded dotted divider at each boundary; the header chip reads the
	// session's current phase.
	const phases = useMemo(() => phaseTimeline(messages), [messages]);
	// The one message the edit control may touch (issue #321): the learner's last.
	const editTarget = useMemo(() => editableUserMessage(nativeMessages), [nativeMessages]);

	const [composerDraftRevision, setComposerDraftRevision] = useState(0);
	/* The composer draft ref is synchronous, so sends and dictation flushes
	 * read the latest text without a parent render per input event. Explicit
	 * resets still bump a revision so the local field can sync. */
	const textRef = useRef("");
	const composerEditRevision = useRef(0);
	const applyText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
		setComposerDraftRevision((revision) => revision + 1);
	}, []);
	const { registerQuoteTarget, handleQuote } = useQuoteRouter((quote) => {
		applyText(formatBlockquoteInsertion(textRef.current, quote));
		composerInputRef.current?.focus();
	});
	const recordComposerText = useCallback((v: string) => {
		textRef.current = v; composerEditRevision.current++;
	}, []);
	// Saved slot completeness is live, but the session's selected route
	// comes from its own ordinary model control, never today's Strong pin.
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const [selectedModel, setSelectedModel] = useState<string | undefined>();
	const recordSelectedModel = useCallback((model: string | undefined) => { submissionModel.observe(model); setSelectedModel(model); }, [submissionModel]);
	const [setupOpen, setSetupOpen] = useState(false);
	// Session context attachments: the record's list (the one Add context
	// control uploads straight into it) + the composer's image draft.
	const [sessionAttachments, setSessionAttachments] = useState(initialAttachments);
	// Documents uploaded through Add context ride the NEXT message's ids, so
	// the transcript records what came with it (images already do).
	const pendingAttachmentIdsRef = useRef<string[]>([]);
	const addUploadedAttachments = useCallback((records: readonly AttachmentRecord[]) => {
		pendingAttachmentIdsRef.current = [...new Set([...pendingAttachmentIdsRef.current, ...records.map((r) => r.id)])];
	}, []);
	const imageDraft = useImageDraft();
	const lightbox = useImageLightbox();
	const removeImages = imageDraft.removeImages;
	// The Add context popover's session-files section; a transcript chip
	// opens it on its file.
	const [filesOpen, setFilesOpen] = useState(false);
	const [filesHighlight, setFilesHighlight] = useState<string | null>(null);
	const openAttachment = useCallback((id: string) => {
		setFilesHighlight(id);
		setFilesOpen(true);
	}, []);
	const onFilesOpenChange = (open: boolean) => {
		setFilesOpen(open);
		if (!open) setFilesHighlight(null);
	};
	/** The last explicitly-sent draft (composer send): the
	 *  refusal flow restores it into the composer, where it waits for the
	 *  learner to re-send (Save never auto-sends, owner 2026-10-09).
	 *  Auto-continuations (probe answers) never set it — their refusal
	 *  opens recovery with no replay. */
	const draftRef = useRef<{ text: string; images: DraftImage[] } | null>(null);
	const openingDraftRef = useRef<string | null>(null);
	/** The opening's attachments (uploaded on the new-session page; ids only). */
	const openingAttachmentIdsRef = useRef<string[]>([]);
	const [openingError, setOpeningError] = useState(false);
	const openingMountedRef = useRef(false);
	useEffect(() => {
		openingMountedRef.current = true;
		return () => { openingMountedRef.current = false; };
	}, []);

	const builtinTarget = (question: QuestionData): Extract<PluginSubmissionTarget, { type: "answer" }> | undefined => {
		if (!surfaceTarget || !pending) return;
		return { type: "answer", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
			channels: ["answer", "thinking", ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { ...toClientQuestion(question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool }, ...(question.questionType ? { questionType: question.questionType } : {}) },
		};
	};
	const prepareBuiltin: PrepareBuiltinSubmission = ({ question, capture, isCurrent }: BuiltinSubmissionCapture) => {
		const target = builtinTarget(question), original = pending;
		if (!target || !original || busyRef.current || compacting) return;
		void runSubmission(target, () => {
			const raw = capture();
			saveQuestionDraft(original.key, { readingThinking: readingThinkingRef.current });
			return { type: "answer", answer: {
				...(raw.dontKnow !== undefined ? { dontKnow: raw.dontKnow } : {}), ...(raw.values !== undefined ? { values: raw.values } : {}),
				...(raw.other !== undefined ? { other: raw.other } : {}), ...(raw.text !== undefined ? { text: raw.text } : {}),
				...(raw.confidence !== undefined ? { confidence: raw.confidence } : {}), images: [],
			}, thinking: { text: raw.thinking ?? "", images: [] }, readingThinking: { text: requiresReveal ? readingThinkingRef.current : "", images: [] } };
		}, () => {
			const now = pendingQuestionOf(submissionLive.current.nativeMessages);
			return isCurrent() && !busyRef.current && now?.messageId === original.messageId && now.contentIndex === original.contentIndex && now.toolCallId === original.toolCallId && now.tool === original.tool;
		}, async (prepared, attempt) => {
			if (prepared.type !== "answer") return false;
			const raw = validatePluginBuiltinSubmissionAnswer(question, prepared.answer);
			const answer = buildAnswer(question, { ...raw, ...(prepared.thinking.text ? { thinking: prepared.thinking.text } : {}), ...(requiresReveal && prepared.readingThinking.text ? { readingThinking: prepared.readingThinking.text } : {}) }, original.tool);
			const images = submissionImages(prepared, target.channels);
			// Save newer native edits without changing the prepared payload.
			capture(); saveQuestionDraft(original.key, { readingThinking: readingThinkingRef.current });
			attempt.deliver();
			return send({ type: "answer", toolCallId: original.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, ...(images ? { images } : {}) } }, attempt.accepted, original.key, attempt.refused);
		});
	};
	const thinkingTarget = (): Extract<PluginSubmissionTarget, { type: "thinking" }> | undefined => {
		if (!surfaceTarget || !activeProblem || activeProblem.pluginProblem || !activeProblemOccurrence) return;
		return { type: "thinking", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget, channels: ["content"], problem: { occurrence: activeProblemOccurrence, statement: (activeProblem.input as { statement: string }).statement } };
	};
	const prepareThinking: PrepareThinkingSubmission = (capture, clear) => {
		const target = thinkingTarget();
		if (!target || busyRef.current || compacting) return;
		let captured = "";
		void runSubmission(target, () => ({ type: "thinking", content: { text: captured = capture(), images: [] } }), () => !busyRef.current && JSON.stringify(activeProblemOccurrenceOf(submissionLive.current.nativeMessages)) === JSON.stringify(target.problem.occurrence), async (prepared, attempt) => {
			if (prepared.type !== "thinking") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Thinking text or images are required. Your input has been kept.");
			attempt.deliver();
			return send({ type: "thinking", problemCallId: target.problem.occurrence.toolCallId, occurrence: target.problem.occurrence, text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) }, () => { clear(captured); attempt.accepted(); }, undefined, attempt.refused);
		});
	};
	const pluginProblemTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-problem-submission" }> | undefined => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence;
		if (!surfaceTarget || !original || !occurrence) return;
		return { type: "plugin-problem-submission", sessionId: chatId, sessionKind: "practice", surfaceTarget,
			channels: ["submission", "thinking"], problem: { problemId: original.problemId, occurrence, pluginId: original.pluginId, typeId: original.typeId, contractVersion: original.contractVersion, label: original.label, statement: original.input.statement } };
	};
	const preparePluginProblem: PreparePluginProblemSubmission = (capture, isCurrent, onAccepted) => {
		const original = activeProblem?.pluginProblem, occurrence = activeProblemOccurrence, target = pluginProblemTarget();
		if (!target || !original || !occurrence || busyRef.current || compacting) return Promise.resolve(false);
		return runSubmission(target, () => {
			const raw = capture();
			return { type: "plugin-problem-submission", submission: raw.submission, submissionImages: [], thinking: { text: raw.thinking ?? "", images: [] } };
		}, () => isCurrent() && !busyRef.current && activeProblemOf(submissionLive.current.nativeMessages)?.pluginProblem?.problemId === original.problemId, async (prepared, attempt) => {
			if (prepared.type !== "plugin-problem-submission") return false;
			const images = { ...(prepared.submissionImages.length ? { submission: prepared.submissionImages } : {}), ...(prepared.thinking.images.length ? { thinking: prepared.thinking.images } : {}) };
			attempt.deliver();
			return send({ type: "plugin-problem-submission", problemId: original.problemId, occurrence, submission: prepared.submission as Extract<ChatInput, { type: "plugin-problem-submission" }>["submission"],
				thinking: prepared.thinking.text, ...(Object.keys(images).length ? { images } : {}),
			}, () => { onAccepted(); attempt.accepted(); }, undefined, attempt.refused);
		});
	};
	const pluginQuestionTarget = (): Extract<PluginSubmissionTarget, { type: "plugin-question-answer" }> | undefined => {
		if (!surfaceTarget || !pendingPlugin) return;
		const original = pendingPlugin;
		return { type: "plugin-question-answer", sessionId: chatId, sessionKind: kind === "practice" ? "practice" : "teaching", surfaceTarget,
			channels: ["answer", ...(original.showThinking ? ["thinking" as const] : []), ...(requiresReveal ? ["readingThinking" as const] : [])],
			question: { questionId: original.questionId, occurrence: original.occurrence, pluginId: original.pluginId, typeId: original.typeId, contractVersion: original.contractVersion, label: original.label, variant: original.variant, showThinking: original.showThinking },
		};
	};
	const preparePluginQuestion: PreparePluginQuestionSubmission = (capture, isCurrent) => {
		const target = pluginQuestionTarget();
		if (!target || !pendingPlugin || busyRef.current || compacting) return Promise.resolve(false);
		const original = pendingPlugin;
		return runSubmission(target, () => {
			const raw = capture();
			return { type: "plugin-question-answer", answer: raw.answer, answerImages: [], thinking: { text: raw.thinking ?? "", images: [] }, readingThinking: { text: raw.readingThinking ?? "", images: [] } };
		}, () => isCurrent() && !busyRef.current && pendingPluginQuestionOf(submissionLive.current.nativeMessages)?.questionId === original.questionId, async (prepared, attempt) => {
			if (prepared.type !== "plugin-question-answer") return false;
			const images = submissionImages(prepared, target.channels);
			attempt.deliver();
			return send({ type: "plugin-question-answer", questionId: original.questionId, occurrence: original.occurrence, answer: prepared.answer as Extract<ChatInput, { type: "plugin-question-answer" }>["answer"],
				...(original.showThinking ? { thinking: prepared.thinking.text } : {}), ...(requiresReveal ? { readingThinking: prepared.readingThinking.text } : {}), ...(images ? { images } : {}),
			}, attempt.accepted, undefined, attempt.refused);
		});
	};
	/* The PLUGIN-INITIATED text lane (plugin submission wave): a send that
	 * did not come from the composer's own field — the action context's
	 * sendText, the practice pause's "next" with a plugin's pending input —
	 * runs the submission pipeline so plugin interceptors see it, then posts
	 * the prepared text. The human composer keeps its Twig lane (attachments,
	 * pasted images, /btw, steering) below. */
	const prepareText = (supplied?: string, openingAccepted?: () => void, beforePost?: (captured: string) => boolean) => {
		const target = textTarget();
		if (!target || pendingRef.current || pluginOwnsDock || activeProblemRef.current || compacting) return Promise.resolve(false);
		if (!busyRef.current && zeroKeys) { setSetupOpen(true); return Promise.resolve(false); }
		if (!busyRef.current && selectedModelUnavailable(catalog, selectedModel)) { openModelPicker(); return Promise.resolve(false); }
		let captured = "", capturedRevision = 0;
		return runSubmission(target, () => { capturedRevision = composerEditRevision.current; return { type: "text", content: { text: captured = supplied ?? textRef.current.trim(), images: [] } }; }, () => submissionLive.current.ready && !pendingQuestionOf(submissionLive.current.nativeMessages) && !pendingPluginQuestionOf(submissionLive.current.nativeMessages) && !activeProblemOf(submissionLive.current.nativeMessages), async (prepared, attempt) => {
			if (prepared.type !== "text") return false;
			if (!prepared.content.text.trim() && !prepared.content.images.length) throw new Error("Message text or images are required. Your input has been kept.");
			if (beforePost && !beforePost(captured)) { attempt.cancel(); return false; }
			if (supplied === undefined) draftRef.current = { text: captured, images: [] };
			const accepted = () => { if (composerEditRevision.current === capturedRevision && textRef.current.trim() === captured) applyText(""); openingAccepted?.(); attempt.accepted(); };
			attempt.deliver();
			if (busyRef.current) {
				// The steer event carries text only (owner arc 2026-10-03): the
				// prepared text rides the running turn's steering rail.
				if (composerEditRevision.current === capturedRevision && textRef.current.trim() === captured) applyText("");
				steer(prepared.content.text);
				attempt.accepted();
				return true;
			}
			return send({ type: "text", text: prepared.content.text, ...(prepared.content.images.length ? { images: prepared.content.images.map(image => ({ ...image })) } : {}) }, accepted, undefined, attempt.refused);
		});
	};

	const deliverOpeningPrompt = useCallback((prompt: string, attachmentIds: string[] = openingAttachmentIdsRef.current) => {
		openingDraftRef.current = prompt;
		openingAttachmentIdsRef.current = attachmentIds;
		// Persist uncertainty BEFORE the POST: another mount must restore,
		// not race the still-arriving request. No storage means no auto-send.
		if (!stashOpeningPrompt(chatId, prompt, true, attachmentIds)) {
			applyText(prompt);
			setOpeningError(true);
			return;
		}
		setOpeningError(false);
		draftRef.current = { text: prompt, images: [] }; // The existing 503 flow must restore it too.
		applyText("");
		void send({ type: "text", text: prompt, ...(attachmentIds.length ? { attachmentIds } : {}) }, () => {
			clearOpeningPrompt(chatId);
			openingDraftRef.current = null;
			if (draftRef.current?.text === prompt) draftRef.current = null;
		}).then(accepted => {
			if (!accepted && openingMountedRef.current && openingDraftRef.current === prompt && !textRef.current) {
				applyText(prompt);
			}
		});
	}, [chatId, send, applyText]);

	const sentInitial = useRef(false);
	useEffect(() => {
		if (sentInitial.current || !surfaceTarget) return;
		// The opening submission waits for this session's surface boundary:
		// a plugin surface must be registered before the host posts, so the
		// first turn always has a view the plugin system can address.
		return scheduleOpeningSubmission(
			() => !sentInitial.current && submissionMounted.current && submissionLive.current.surfaceTarget === surfaceTarget && !!findSurfaceBoundary(surfaceTarget),
			() => {
				sentInitial.current = true;
				const entry = readOpeningPromptEntry(chatId);
				const prompt = initialPrompt || entry?.text || ""; // Legacy links still work.
				const hasAttachments = Boolean(entry?.attachmentIds?.length);
				const hasConversation = initialMessages.some((m) => m.role === "user" || m.role === "assistant");
				if (!(initialPromptOwed(initialMessages, prompt) || (!hasConversation && hasAttachments))) {
					if (hasConversation) clearOpeningPrompt(chatId);
					return;
				}
				openingDraftRef.current = prompt;
				openingAttachmentIdsRef.current = entry?.attachmentIds ?? [];
				if (entry?.attempted || initiallyInFlight) {
					applyText(prompt); // Interrupted start: the learner explicitly resends.
					return;
				}
				deliverOpeningPrompt(prompt);
			},
		);
	}, [chatId, initialPrompt, initialMessages, initiallyInFlight, surfaceTarget, deliverOpeningPrompt, applyText]);

	useEffect(() => {
		if (!hasConfirmedConversation) return;
		clearOpeningPrompt(chatId);
		// A later canonical read may confirm a lost acknowledgment. Clear
		// only the unchanged recovered draft, never the learner's newer work.
		const opening = openingDraftRef.current;
		if (opening !== null && textRef.current === opening) applyText("");
		if (draftRef.current?.text === opening) draftRef.current = null;
		openingDraftRef.current = null;
		setOpeningError(false);
	}, [chatId, hasConfirmedConversation, applyText]);

	// THE BYOK REFUSAL (owner, 2026-09-22): a send that lands the server's
	// 503 models_not_configured envelope renders as the SETUP FLOW, never
	// the error banner. The gate refuses BEFORE the write-ahead persist,
	// so the server record is the truth minus the refused send — the
	// optimistic message is an orphan that goes HOME: refetch the record,
	// drop the orphan, put the draft back in the composer, open the
	// dialog (the prefilled tiers carry their picks, the unpinned ones the
	// "needed" marks). The draft stays in the composer until the learner
	// re-sends it (owner ruling 2026-10-09).
	useEffect(() => {
		if (!error) return;
		const missing = parseModelsRefusal(error.message);
		// The key-refusal twin (zero-keys wave): a pinned model whose
		// provider key is gone also restores the draft. With another provider
		// connected, repair belongs to the ordinary current-session picker;
		// otherwise setup derives its exclusive provider/loading stage.
		const keyRefused = parseProviderKeyRefusal(error.message);
		// The image twin (composer paste): the model cannot read pictures.
		// Same revert-draft, but the reason shows on the draft strip, not the
		// setup dialog (no setup step fixes it; a model swap does).
		const imageRefusal = parseImageRefusal(error.message);
		if (!missing && !keyRefused && !imageRefusal) return; // a real error keeps the honest banner
		if (imageRefusal && !missing && !keyRefused) {
			// Nothing was persisted (the gate runs before appends): restore the
			// text and images that rode the refused send, keep anything typed
			// since, and show the server's own reason.
			if (draftRef.current) {
				if (!textRef.current) applyText(draftRef.current.text);
				imageDraft.restoreSent(draftRef.current.images);
				draftRef.current = null;
			}
			imageDraft.setError(imageRefusal);
			clearError();
			return;
		}
		// ORDER MATTERS: clearError() flips this effect's own dep (`error`)
		// and would cancel the in-flight work below — so the banner dismiss,
		// the draft restore, and the dialog open all land TOGETHER after the
		// record refetch (the honest truth minus the refused send).
		let cancelled = false;
		void (async () => {
			try { await readRecord({ isCurrent: () => !cancelled }); }
			catch { /* refusal handling still restores the draft on a failed read */ }
			if (cancelled) return;
			if (draftRef.current) {
				applyText(draftRef.current.text);
				imageDraft.restoreSent(draftRef.current.images);
				draftRef.current = null;
			}
			clearError();
			if (keyRefused && catalogRef.current?.providers.some((p) => p.keyPresent)) openModelPicker();
			else setSetupOpen(true);
		})();
		return () => {
			cancelled = true;
		};
		// (readRecord/clearError are stable per useChat instance — the
		//  dep pair [error, chatId] is what the flow actually keys on.)
	}, [error, chatId, readRecord]);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of
	// the current text (the page owns the separator, dictate-flush style);
	// interims ghost in the stats bar's middle slot next to the meter.
	// TAB CYCLES THE CHAT'S FIELDS (owner, keyboard round 2026-10-06):
	// reading-thinking → the active dock's field → the composer, in
	// visual order, forward-only with wrap; Tab from anywhere else
	// focuses the first live field (navigate IN). Gathered from live
	// DOM at event time — the docks mount and unmount, refs would go
	// stale. The quiz dock's rows↔thinking claim never reaches here.
	const cycleChatFields = useCallback((): readonly HTMLElement[] => {
		const pick = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
		return [
			...pick('[data-testid="reading-thinking-field"] [data-file-path-input]'),
			...pick('[data-testid="question-dock"] [data-file-path-input]'),
			...pick('[data-testid="practice-dock"] [data-file-path-input]'),
			...pick('[data-testid="practice-check-thinking"]'),
			...pick('[data-testid="practice-match-thinking"]'),
			...pick('[data-testid="practice-code-thinking"]'),
			...pick('[data-testid="composer"] [data-file-path-input]'),
		];
	}, []);
	useFieldCycle(cycleChatFields);
	const recording = useDictation({
		// Ref-first (see textRef): the join is computed from the mirror so a
		// send resuming after `await finish()` reads the dictated tail.
		append: (t) => { if (!pluginOwnsDock) applyText(joinDictation(textRef.current, t)); },
		disabled: pluginOwnsDock && !pluginMicAvailable,
	});
	const dictation: Dictation = { ...recording,
		phase: recording.destinationId === "main" ? recording.phase : "idle",
		active: recording.destinationId === "main" && recording.active,
		error: recording.destinationId === "main" ? recording.error : null,
		blocked: recording.destinationId !== "main" && recording.active,
	};
	/* When a dictation run ends, the bare composer takes focus (owner
	 * 2026-10-01) — the hands are already on the keyboard from the stop.
	 * Falling edge of `active` only (idle→idle never focuses), and ONLY the
	 * composer: with a question pending the Composer is unmounted, the ref
	 * is null, and the thinking field is left alone by design. */
	const dictationWasActiveRef = useRef(false);
	const composerInputRef = useRef<HTMLDivElement>(null);

	// CITE (2026-10-31): selected tutor text → a citation chip in the
	// composer, then its comment popover. The transcript's scroll element
	// arrives late (StickToBottom attaches it), so it is reported up.
	const [transcriptElement, setTranscriptElement] = useState<HTMLElement | null>(null);
	const [citationEdit, setCitationEdit] = useState<CitationEditTarget | null>(null);
	const lastCiteInputRef = useRef<HTMLElement | null>(null);
	const citeInput = useCallback(() => {
		const fields = cycleChatFields();
		return fields.find((field) => field === lastCiteInputRef.current) ?? fields[0] ?? composerInputRef.current;
	}, [cycleChatFields]);
	useEffect(() => {
		const remember = (event: FocusEvent) => {
			const input = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-file-path-input]") : null;
			if (input && cycleChatFields().includes(input)) lastCiteInputRef.current = input;
		};
		document.addEventListener("focusin", remember);
		return () => document.removeEventListener("focusin", remember);
	}, [cycleChatFields]);
	const citeAction = useMemo(
		() => createCiteAction({ chatId, composer: citeInput, openEditor: setCitationEdit }),
		[chatId, citeInput],
	);
	// One durable companion per explanation/check, in teaching AND practice.
	// Main requests append new raw exchanges from every thread; closing only hides the UI.
	const workingRef = useRef("");
	const sideThread = useSideThread(chatId, nativeMessages, () => {
		// Plugin editors own opaque answer/submission values. Only host Thinking
		// is safe helper context; read its live draft without introspecting the renderer.
		if (pendingPlugin) return pendingPlugin.showThinking ? pluginQuestionDraft(pendingPlugin).thinking : "";
		if (activeProblem?.pluginProblem) return pluginProblemDraft(activeProblem.pluginProblem).thinking;
		return workingRef.current;
	});
	const sideNavigation = useRef(0);
	const closeSideThread = useCallback(() => {
		const id = sideThread.state?.threadId;
		if (!id) return;
		const navigation = ++sideNavigation.current;
		void recording.finishFor(`side:${id}`).then(() => {
			if (navigation === sideNavigation.current) sideThread.close(id);
		});
	}, [recording.finishFor, sideThread.state?.threadId, sideThread.close]);
	const openSideThread = useCallback((args: SideThreadOpenArgs) => {
		const navigation = ++sideNavigation.current;
		const current = sideThread.state;
		const source = args.sourceMessageId ?? args.passage?.sourceMessageId ?? (args.questionCallId ? nativeMessages.find((message) => message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === args.questionCallId))?.id : undefined);
		if (current && current.segmentId !== sideSegmentId(nativeMessages, source) && recording.active && recording.destinationId === `side:${current.threadId}`) {
			void recording.finishFor(`side:${current.threadId}`).then(() => {
				if (navigation === sideNavigation.current) sideThread.open(args);
			});
		} else sideThread.open(args);
	}, [nativeMessages, recording.active, recording.destinationId, recording.finishFor, sideThread.open, sideThread.state]);
	const goToCurrentSideStep = sideThread.state && sideThread.currentSegmentId && sideThread.state.segmentId !== sideThread.currentSegmentId
		? () => openSideThread({ sourceMessageId: sideThread.currentSegmentId!, anchor: sideThread.state!.anchor }) : undefined;
	const sideDictationFor = (id: string) => {
		const destinationId = `side:${id}`;
		const owns = recording.destinationId === destinationId;
		return { phase: owns ? recording.phase : "idle" as const, active: owns && recording.active,
			blocked: !owns && recording.active, error: owns ? recording.error : null, levelRef: recording.levelRef,
			toggle: () => recording.toggleFor({ id: destinationId, append: (text) => sideThread.saveDraft(id, joinDictation(sideThread.draftFor(id), text), true) }),
			finish: () => recording.finishFor(destinationId) };
	};
	const renderSideEntry = useCallback((sourceMessageId?: string) => {
		if (!sourceMessageId) return null;
		const hasHistory = sideThread.threads.some((thread) => thread.anchor.messageId === sourceMessageId && thread.messages.length > 0);
		return <div className="mt-1 flex justify-end">
			<Button type="button" variant="ghost" size="icon-xs" data-testid="side-conversation-button" data-side-segment-id={sourceMessageId}
				data-has-history={hasHistory} aria-label={hasHistory ? "Open side conversation" : "Ask a side question"}
				title={hasHistory ? "Open side conversation" : "Ask a side question"}
				className={hasHistory ? "border border-border/60 text-muted-foreground" : "text-muted-foreground/40 hover:text-muted-foreground"}
				onClick={(event) => openSideThread({ sourceMessageId, anchor: { kind: "element", element: event.currentTarget } })}>
				<MessageCircleQuestionIcon aria-hidden className="size-3.5" fill="currentColor" fillOpacity={hasHistory ? 0.12 : 0} />
			</Button>
		</div>;
	}, [openSideThread, sideThread.threads]);
	const sideThreadOpenRef = useRef(false);
	sideThreadOpenRef.current = sideThread.state !== null;
	const closeSideThreadRef = useRef(closeSideThread);
	closeSideThreadRef.current = closeSideThread;
	// ⌘J (toggle-question-thread, upstream 0.6 contract): one side
	// conversation per question/answer step — open on the pending question's
	// call, or close the open one.
	const toggleQuestionThread = useCallback(() => {
		if (!isInteractionScopeEligible(sessionFindScopeRef.current, controller)) return;
		if (sideThreadOpenRef.current) closeSideThreadRef.current();
		else openSideThread({ anchor: { kind: "composer" }, questionCallId: pendingRef.current?.toolCallId });
	}, [controller, openSideThread]);
	useEffect(() => {
		window.addEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
		return () => window.removeEventListener(kbdEventForChat("toggle-question-thread"), toggleQuestionThread);
	}, [toggleQuestionThread]);
	// Advancing the lesson does not close or disable an old conversation.
	const sideActions = useMemo(() => createSideQuestionActions({ open: openSideThread }), [openSideThread]);
	const selectionActions = useMemo(() => [citeAction, ...sideActions], [citeAction, sideActions]);
	const transcriptElementRef = useRef<HTMLElement | null>(null);
	transcriptElementRef.current = transcriptElement;
	const citationActions = useMemo<CitationActions>(() => ({
		editComment: (citation, source) => setCitationEdit({ citation, link: source.link, start: source.start, host: source.host, input: source.host.closest<HTMLElement>("[data-file-path-input]") ?? undefined }),
		openSource: (citation) => {
			const context = scrollContextRef.current;
			revealCitationSource({
				transcript: transcriptElementRef.current,
				scroll: context ? { scrollRef: context.scrollRef, stopScroll: context.stopScroll } : null,
				citation,
				currentChatId: chatId,
				navigate: (href) => router.push(href),
			});
		},
	}), [chatId, router]);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			// Do not steal focus from a helper or a newer interaction owner.
			if (!document.activeElement?.closest('[data-testid="side-thread"]') && isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, controller]);

	// Jobs never gate the composer (contracts.ts "THE ASYNC PROTOCOL" §4): job
	// tools resolve with an ack mid-turn, so the learner can interject while
	// sub-agents run — a feature, not a race: the wake pipeline queues steers
	// until the current turn ends. Only a QUESTION pending or a turn in
	// flight (client or server-side wake turn) gates sending.
	// A LIVE dictation also makes the composer sendable (owner 2026-10-01):
	// the spoken text is deferred in the run's buffer — Enter must be able
	// to trigger the finish-first send (see onSend), not be gated out by an
	// empty textarea. If nothing was said, the send is a harmless no-op.
	// Steering (2026-10-03): a turn in flight no longer gates the composer —
	// Enter while a turn runs STEERS it (the quiet queue above the composer);
	// a pending question still owns the interaction (the dock replaces the
	// composer, and there is no live turn to steer anyway — questions end
	// turns).
	// Compaction (owner round 14): the RUNNING state — compaction-changed
	// flips it; the send paths, canSend, and the docks gate on it (the
	// server's registry mutex is the structural gate; this is the
	// affordance).
	const [compacting, setCompacting] = useState(initiallyCompacting);
	const compactingRef = useRef(compacting);
	compactingRef.current = compacting;
	const activeChatIdRef = useRef(chatId);
	activeChatIdRef.current = chatId;
	const [uploading, setUploading] = useState(false);
	submissionLive.current.ready = !compacting && reconciliation === "ready";
	// A failed model response (issue #110): Retry keeps the saved input
	// and completed work, without another learner message. Offered from
	// "error" too: a dropped stream leaves the model there, and send()
	// recovers from it. Later compaction requires new input instead.
	const retryable = !pluginOwnsDock && (status === "ready" || status === "error") && !busy && !compacting && endsInFailedTurn(nativeMessages);
	const retryFailedTurn = () => retryFailedResponse(send, draftRef);
	const sendAllowed = !pluginOwnsDock && reconciliation === "ready" && !pending && !activeProblem && !compacting && !uploading && !submissionRunner.occupied;
	// Plugin submission readiness (plugin wave): a target's interceptor may
	// hold input of its own — the composer's send affordance and the
	// practice pause both hand the send to the submission pipeline then.
	const pendingTextTarget = textTarget();
	const pendingTextInput = !!pendingTextTarget && !!pluginManager?.hasPendingSubmissionInput(pendingTextTarget);
	const pendingThinkingTarget = thinkingTarget();
	const pendingThinkingInput = !!pendingThinkingTarget && !!pluginManager?.hasPendingSubmissionInput(pendingThinkingTarget);

	/* THE PRACTICE PAUSE (owner round 16): between problems — practice
	 * kind, nothing active, nothing in flight, and at least one problem
	 * has ever been posed (the fresh session's opening turn is owed, not
	 * the move-on). Enter-on-empty and the Next chip both key on it. */
	const nextReady = useMemo(
		() =>
			kind === "practice" &&
			!pending &&
			!pluginOwnsDock &&
			!activeProblem &&
			!compacting &&
			!busy &&
			nativeMessages.some((m) => {
				if ((m as { role?: string }).role === "assistant" && Array.isArray((m as { content?: unknown[] }).content)) {
					return (m as { content: Array<{ type?: string; name?: string }> }).content.some(
						(b) => b.type === "toolCall" && typeof b.name === "string" && isPracticePoseTool(b.name),
					);
				}
				if ((m as { role?: string }).role === "toolResult" && !(m as { isError?: boolean }).isError) {
					return Boolean((m as { details?: { pluginProblem?: unknown } }).details?.pluginProblem);
				}
				return false;
			}),
		[kind, pending, pluginOwnsDock, activeProblem, compacting, busy, nativeMessages],
	);
	const afterPracticeSummary = useMemo(() => {
		if (!nextReady) return false;
		for (let i = nativeMessages.length - 1; i >= 0; i--) {
			const m = nativeMessages[i]!;
			if ((m as { role?: string }).role !== "assistant" || !Array.isArray((m as { content?: unknown[] }).content)) continue;
			const content = (m as { content: Array<{ type?: string; name?: string }> }).content;
			for (let bi = content.length - 1; bi >= 0; bi--) {
				const b = content[bi]!;
				if (b.type !== "toolCall" || typeof b.name !== "string") continue;
				if (b.name === "practice_summary") return true;
				if (isPracticePoseTool(b.name) || b.name === "conclude") return false;
			}
		}
		return false;
	}, [nextReady, nativeMessages]);
	const sendNext = useCallback(() => {
		if (!nextReady || submissionRunner.occupied) return;
		if (pendingTextInput) { void prepareText(); return; }
		void send({ type: "next" });
	}, [nextReady, send, submissionRunner, pendingTextInput]);

	/* ENTER FROM ANYWHERE (owner round 16 refinement, 2026-10-06 —
	 * keyboard-first): the move-on must not require composer focus. The
	 * window-level Enter (typing surfaces and buttons excluded — a
	 * focused composer/button keeps its own lane, so no double fire)
	 * fires the signal from body focus, a scroll, anywhere. sendNext
	 * self-guards on nextReady, so the listener is inert outside the
	 * pause — the dock-mounted listeners are gone by then (docks unmount
	 * when nothing is active; the two never overlap). */
	useEnterSubmits(sendNext, sessionFindScopeRef);

	const syncSeq = useRef(0);
	const syncFromServer = useCallback(async () => {
		const mine = ++syncSeq.current;
		try {
			const res = await fetch(`/api/chats/${chatId}`);
			if (!res.ok) return;
			const record = (await res.json()) as { messages?: LhMessage[]; turns?: TurnUsage[]; pricing?: SessionPricing; turnError?: string; attachments?: AttachmentRecord[] };
			// A slow older read must never overwrite a newer one.
			if (mine !== syncSeq.current) return;
			if (Array.isArray(record.turns)) setTurns(record.turns);
			if (Array.isArray(record.attachments)) setSessionAttachments(record.attachments);
			setPricing(record.pricing);
			if (!Array.isArray(record.messages)) return;
			setMessages(record.messages, record.turnError);
			// The continuation seam (contracts.ts protocol §4): a job result
			// landing in the record leaves the agent owing a continuation — the
			// record ENDS on un-consumed results, the dock owns no question, and
			// nothing runs. The native fold (needsContinuation) is the old SDK
			// lastAssistantMessageIsCompleteWithToolCalls check.
			// Current model truth also guards retained/live failures: canonical
			// sync must never automatically replace a reply that failed to save.
			continueIfOwed(record.messages);
		} catch {
			/* offline: the event that asked for the sync will retry */
		}
	}, [chatId, setMessages, continueIfOwed]);

	// EDIT THE LAST SENT MESSAGE (issue #321): the server stops the turn and
	// rewinds the record; the rewound turn is over for this view, so adopt the
	// server's truth (never the stale tail), then put the text back in the
	// composer. Nothing auto-continues: the learner's next send is the wake.
	const rewindingRef = useRef(false);
	const editLastMessage = useCallback(async (messageId: string) => {
		if (rewindingRef.current) return;
		rewindingRef.current = true;
		try {
			const removed = await rewind(messageId);
			if (removed === null) return;
			setTurnInFlight(false);
			await syncFromServer();
			applyText(removed);
			composerInputRef.current?.focus();
		} finally {
			rewindingRef.current = false;
		}
	}, [rewind, syncFromServer, applyText]);
	editLastMessageRef.current = (messageId) => void editLastMessage(messageId);
	const editTargetRef = useRef(editTarget);
	editTargetRef.current = editTarget;
	// A reply exists (or is streaming): editing discards that work — confirm.
	// A message nothing has answered yet edits at once.
	const requestEdit = useCallback((messageId: string) => {
		if (editNeedsConfirm({ busy: busyRef.current, hasReply: editTargetRef.current?.hasReply ?? false })) {
			pendingEditRef.current = messageId;
			setAbortAsk("edit");
		} else {
			void editLastMessageRef.current(messageId);
		}
	}, []);

	// The settled terminal's other half (stream-reattach wave): the
	// transport resolved turn-settled — no turn running, the record is
	// current. Drop the fallback busy state and adopt the record (its
	// continuation check fires the owed next turn, exactly as the poll's
	// settle branch always did).
	reattachSettledRef.current = () => {
		setTurnInFlight(false);
		void syncFromServer();
	};

	// ── Append-only record adoption (owner ground rules, 2026-09-15) ──
	// Content delivered into the record server-side — sub-agent
	// artifacts, abort notes — must become visible the
	// moment it persists, mid-turn included: it sits between messages, and
	// nothing about a running turn should hide it. The full snapshot sync
	// mid-stream is forbidden (it breaks the SDK's in-place continuation
	// merge — the stale-snapshot lesson), so adoption here is APPEND-ONLY
	// (the session hook's adoptRecord): insert the record's new ids in their canonical
	// order, never rewrite a local one, keep the in-flight tail last. The
	// full syncFromServer stays the net at idle (reorder, plan blocks, turns).
	const adoptAppendOnly = useCallback(async () => {
		try {
			await readRecord({ adoption: "append" });
		} catch {
			/* transient — the idle full sync is the net */
		}
	}, [readRecord]);

	// Turn-start window: the server inserts claimed steers right after our
	// outgoing message, BEFORE the stream produces anything — so a bounded,
	// self-terminating window of three record fetches (400ms/1s/2s) catches
	// the insert and shows the marker during the turn, then stops. No
	// standing poll — the window exists only for these seconds. (The dock
	// nudges that lived here died at S5: dispatch writes announce jobs-changed
	// from the store, extraction announces activity-changed at setPhase.)
	const turnStartStatusRef = useRef(status);
	// The window must survive the submitted→streaming flip (the stream starts
	// in well under 400ms), so the timers are guarded by this ref — dropped at
	// unmount, left alone otherwise: the window self-terminates after 2s.
	const adoptionWindowOpenRef = useRef(false);
	const turnStartTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
	useEffect(() => {
		const was = turnStartStatusRef.current;
		turnStartStatusRef.current = status;
		if (was === "submitted" || status !== "submitted") return;
		// A turn just started (status flipped ready → submitted): open the
		// bounded adoption window.
		adoptionWindowOpenRef.current = true;
		const timers = [400, 1000, 2000].map((ms) =>
			setTimeout(() => {
				if (adoptionWindowOpenRef.current) {
					void adoptAppendOnly();
				}
			}, ms),
		);
		// Deliberately no cleanup here: this effect re-runs on every status
		// flip, which would cancel the window at submitted→streaming.
		timers.forEach((t) => {
			turnStartTimerRefs.current.push(t);
		});
	}, [status, adoptAppendOnly]);
	useEffect(() => {
		const timers = turnStartTimerRefs;
		return () => {
			adoptionWindowOpenRef.current = false;
			timers.current.forEach(clearTimeout);
			timers.current = [];
		};
	}, []);

	// The live plan popup (wave 4): opened by any transcript plan block, the
	// top-bar plan chip, and the dock band's marginalia.
	const [planOpen, setPlanOpen] = useState(false);
	const [readerPassage, setReaderPassage] = useState<({ text: string } & SentenceReaderPassage) | null>(null);
	sideStore.onOpenReader = ({ text, partId }) => setReaderPassage({ text, partId, sideEnabled: false });
	// Reader + session-edge shortcuts (registry actions). The handlers read the
	// live transcript at EVENT time, so they attach once. A surfaced layer —
	// the reader itself, a dialog, a menu — outranks all three.
	const passageSourceRef = useRef({ messages, streaming: status === "streaming" });
	passageSourceRef.current = { messages, streaming: status === "streaming" };
	useEffect(() => {
		const onRead = () => {
			if (sessionFindHasForegroundLayer(document)) return;
			const { messages: current, streaming } = passageSourceRef.current;
			const target = latestReadablePassageTarget(current, streaming);
			if (target !== null) {
				const messageId = target.partId ? textPartMessageId(target.partId) ?? undefined : undefined;
				setReaderPassage({
					text: target.text,
					...(messageId ? { messageId } : {}),
					...(target.partId ? { partId: target.partId } : {}),
					sideEnabled: Boolean(messageId && target.partId && !messageId.startsWith("c_")),
				});
			}
		};
		const onTop = () => {
			if (!sessionFindHasForegroundLayer(document)) scrollSessionToTop(scrollContextRef.current);
		};
		const onBottom = () => {
			if (!sessionFindHasForegroundLayer(document)) scrollSessionToBottom(scrollContextRef.current);
		};
		window.addEventListener(kbdEventForChat("read-by-sentence"), onRead);
		window.addEventListener(kbdEventForChat("scroll-top"), onTop);
		window.addEventListener(kbdEventForChat("scroll-bottom"), onBottom);
		return () => {
			window.removeEventListener(kbdEventForChat("read-by-sentence"), onRead);
			window.removeEventListener(kbdEventForChat("scroll-top"), onTop);
			window.removeEventListener(kbdEventForChat("scroll-bottom"), onBottom);
		};
	}, []);
	// Real plan presence — gates the marginalia's clickable flank. A JSX
	// element is always truthy; gating on the node alone mounted a phantom
	// (invisible, clickable) button in the bottom-right whenever a question
	// was pending with no plan yet (owner report, UI round 2026-10-01).
	const hasPlan = useMemo(() => planExists(messages), [messages]);
	// The coverage ring's refresh chain (extraction-UX redesign): bumped at
	// turn settle — the moment this session's uncovered mass changes.
	const [coverageTick, setCoverageTick] = useState(0);
	// The mermaid focus (chrome-melt wave, 2026-09-19): md-blocks' expand
	// button registers the chart source here; the overlay (and the plan
	// popup) mount INSIDE the session-area div — both are session-scoped, so
	// the drag bar stays sharp and draggable while a focus owns the area.
	const [mermaidFocus, setMermaidFocus] = useState<string | null>(null);
	// Figure focus (2026-10-07): the figure card's fullscreen button — same
	// overlay shell as mermaid, but carrying the raw svg + the card's invert
	// state so the fullscreen view stays faithful to the toggled card.
	const [figureFocus, setFigureFocus] = useState<{ svg: string; inverted: boolean } | { image: SessionImage } | null>(null);

	// Overlay mirrors for the layered-Esc gate (owner 2026-10-04): the
	// lh:kbd-abort-turn handler reads these at EVENT time — declared here
	// beside their states, consumed below wherever the states live.
	const mermaidFocusRef = useRef(mermaidFocus);
	mermaidFocusRef.current = mermaidFocus;
	// The figure focus rides the mermaid layer in the Esc gate — the same
	// overlay class (session-scoped diagram focus, Esc claimed at the
	// document level by the overlay itself); the window chain must stay out.
	const figureFocusRef = useRef(figureFocus);
	figureFocusRef.current = figureFocus;
	const planOpenRef = useRef(planOpen);
	planOpenRef.current = planOpen;
	const setupOpenRef = useRef(setupOpen);
	setupOpenRef.current = setupOpen;
	// Non-urgent derivations (Part 1.3): the plan tree/jump targets, the
	// session-turn index and the latest answered card read the DEFERRED copy
	// so a streaming chunk doesn't pay their full-transcript scans in the
	// urgent render. Transcript rows, pending, activeProblem and the dock
	// gates keep reading the live `messages`/`nativeMessages`.
	const deferredMessages = useDeferredValue(messages);
	// The session's live plan (drives the top-bar chip; the marginalia
	// derives its own from the same transcript).
	const planTree = useMemo(() => latestTree(deferredMessages), [deferredMessages]);
	const planJumpTargets = useMemo(() => (planTree ? planNodeJumpTargets(planTree, deferredMessages) : new Map<string, string>()), [planTree, deferredMessages]);
	const jumpablePlanNodes = useMemo(() => new Set(planJumpTargets.keys()), [planJumpTargets]);
	const sessionTurns = useMemo(() => extractSessionTurns(deferredMessages), [deferredMessages]);

	const latestAnsweredCardId = useMemo(() => {
		for (let mi = deferredMessages.length - 1; mi >= 0; mi--) {
			const parts = deferredMessages[mi]!.parts;
			for (let pi = parts.length - 1; pi >= 0; pi--) {
				const part = parts[pi]!;
				if (part.state !== "output-available" || !part.toolCallId) continue;
				if (
					part.type === "tool-quiz" ||
					part.type === "tool-probe" ||
					part.type === "tool-ask_user_question" ||
					part.type === "tool-explain" ||
					part.type === "tool-recall" ||
					part.type === "tool-code-exercises"
				) {
					return part.toolCallId;
				}
			}
		}
		return null;
	}, [deferredMessages]);
	cardCollapseStore.setLatestCardId(latestAnsweredCardId);

	const jumpFlashRef = useRef<{ el: HTMLElement; timer: number } | null>(null);
	const jumpToElement = useCallback((el: HTMLElement | null) => {
		const scope = sessionFindScopeRef.current;
		if (!scope || !el) return;
		scrollSessionTarget(el, scope, scrollContextRef.current);
		if (jumpFlashRef.current) {
			window.clearTimeout(jumpFlashRef.current.timer);
			jumpFlashRef.current.el.classList.remove("lh-source-highlight");
		}
		el.classList.add("lh-source-highlight");
		const timer = window.setTimeout(() => {
			el.classList.remove("lh-source-highlight");
			if (jumpFlashRef.current?.el === el) jumpFlashRef.current = null;
		}, 1_800);
		jumpFlashRef.current = { el, timer };
	}, []);
	useEffect(() => () => {
		if (jumpFlashRef.current) window.clearTimeout(jumpFlashRef.current.timer);
	}, []);

	const jumpToMessage = useCallback((messageId: string) => {
		const scope = sessionFindScopeRef.current;
		if (!scope) return;
		const el =
			document.getElementById(messageAnchorId(messageId)) ??
			scope.querySelector<HTMLElement>(`[data-turn-anchor="${CSS.escape(messageId)}"]`);
		jumpToElement(el);
	}, [jumpToElement]);

	const jumpToHeading = useCallback((heading: SessionHeadingItem) => {
		const scope = sessionFindScopeRef.current;
		if (!scope) return;
		const msgEls = Array.from(scope.querySelectorAll(`[data-source-message-id="${CSS.escape(heading.messageId)}"]`));
		const headings = msgEls.flatMap((el) => Array.from(el.querySelectorAll<HTMLElement>("h1, h2, h3, h4")));
		const target = headings[heading.indexInMessage] ?? document.getElementById(messageAnchorId(heading.messageId)) ?? scope.querySelector<HTMLElement>(`[data-turn-anchor="${CSS.escape(heading.messageId)}"]`);
		jumpToElement(target);
	}, [jumpToElement]);

	const jumpToCard = useCallback((cardId: string) => {
		cardCollapseStore.setOpen(cardId, true);
		let attempts = 0;
		const tryJump = () => {
			const scope = sessionFindScopeRef.current;
			const el = scope?.querySelector<HTMLElement>(`[data-answered-card="${CSS.escape(cardId)}"]`) ?? null;
			if (el && el.getAttribute("aria-expanded") !== "false") {
				jumpToElement(el);
				return;
			}
			if (++attempts < 8) window.requestAnimationFrame(tryJump);
			else if (el) jumpToElement(el);
		};
		window.requestAnimationFrame(tryJump);
	}, [cardCollapseStore, jumpToElement]);

	const collapsedSearchSources = useCallback((): CollapsedSearchSource[] => {
		const sources: CollapsedSearchSource[] = [];
		for (const thread of sideStore.threadsSnapshot()) {
			if (thread.open) continue;
			const renderKey = sideStore.renderKeyFor(thread.id);
			const texts: string[] = [];
			const firstBarQuote = thread.messages.find((m) => m.role === "user")?.quotes?.[0];
			for (const msg of thread.messages) {
				if (msg.text) texts.push(msg.text);
				for (const q of msg.quotes ?? []) {
					if (q !== firstBarQuote) texts.push(q);
				}
			}
			if (texts.length > 0) {
				sources.push({
					kind: "collapsed-side",
					key: thread.id,
					selector: `[data-side-window="${CSS.escape(renderKey)}"]`,
					texts,
				});
			}
		}
		for (const m of messages) {
			if (m.role !== "assistant") continue;
			for (const part of m.parts) {
				if (part.state !== "output-available" || !part.toolCallId) continue;
				if (cardCollapseStore.isOpen(part.toolCallId)) continue;
				const texts: string[] = [];
				if (part.type === "tool-code-exercises") {
					const a = part.output as CodeExerciseAnswerData | undefined;
					if (!a) continue;
					if (a.code) texts.push(a.code);
					if (a.lastRun?.stdout) texts.push(a.lastRun.stdout);
					if (a.lastRun?.error) texts.push(a.lastRun.error);
					if (a.thinking) texts.push(a.thinking);
					if (a.explanation) texts.push(a.explanation);
				} else if (
					part.type === "tool-quiz" ||
					part.type === "tool-probe" ||
					part.type === "tool-ask_user_question" ||
					part.type === "tool-explain" ||
					part.type === "tool-recall"
				) {
					const a = part.output as QuestionAnswerData | undefined;
					if (!a) continue;
					for (const opt of a.options ?? []) texts.push(opt.label);
					if (a.other) texts.push(a.other);
					if (a.text) texts.push(a.text);
					if (a.thinking) texts.push(a.thinking);
					if (a.note) texts.push(a.note);
					if (a.readingThinking) texts.push(a.readingThinking);
					if (a.explanation) texts.push(a.explanation);
					if (a.committed) texts.push(a.committed);
				}
				if (texts.length > 0) {
					sources.push({
						kind: "collapsed-card",
						key: part.toolCallId,
						selector: `[data-answered-card="${CSS.escape(part.toolCallId)}"]`,
						texts,
					});
				}
			}
		}
		return sources;
	}, [sideStore, messages, cardCollapseStore]);

	const handleRevealCollapsed = useCallback((entry: { kind: "collapsed-side" | "collapsed-card"; key: string }) => {
		if (entry.kind === "collapsed-side") sideStore.setOpen(entry.key, true);
		else cardCollapseStore.setOpen(entry.key, true);
	}, [sideStore, cardCollapseStore]);
	// Readings (docs/readings.md): teaching sessions only (practice and
	// archived capstone sessions have no plan and no readings).
	const readingsEnabled = kind !== "practice" && kind !== "capstone";
	const readingsTray = useReadingsTray(chatId, readingsEnabled);

	// ── Session usage (wave-4 stats bar) ──
	// The money channel: the record's turns log and read-time server Pi
	// pricing projection. Seeded once on mount (the page doesn't carry turns),
	// refreshed when the local stream settles (each turn appends to the log
	// server-side), and kept fresh by syncFromServer whenever it already
	// fetches the record. No turns yet → the bar renders "—" everywhere.
	const [turns, setTurns] = useState<TurnUsage[]>([]);
	const [pricing, setPricing] = useState<SessionPricing | undefined>();
	// The per-chat model control state (model-picker writes via PUT; the
	// record is the source of truth, lifted here so the stats bar re-renders).
	// The dock's reserved tail height (DockOverlay reports it; the spacer at
	// the end of the transcript renders it). Lives here because the spacer is
	// inside the scroller while the dock overlays OUTSIDE it — two parents.
	// 208 ≈ gradient(96) + composer block(~112): the SSR/pre-hydration
	// guess so the static paint has a sane tail. The first layout effect
	// replaces it with the measured truth before paint.
	const [dockReserve, setDockReserve] = useState(208);
	// Slim-turns contract (Part 2.3) — server `?fields=turns` must return:
	//   turns:   TurnUsage[]                       (the full record's `turns` log, verbatim)
	//   pricing: SessionPricing | undefined        (the full record's `pricing` projection)
	// (turnInFlight/turnError/compacting ride along server-side but this
	// sync consumes neither — exactly as the readRecord path ignored them.)
	// A slow older read must never overwrite a newer one (cf. syncSeq).
	const syncTurnsSeq = useRef(0);
	const syncTurns = useCallback(async () => {
		const mine = ++syncTurnsSeq.current;
		try {
			const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}?fields=turns`);
			if (!res.ok) return;
			const record = (await res.json()) as { turns?: TurnUsage[]; pricing?: SessionPricing };
			if (mine !== syncTurnsSeq.current) return;
			if (Array.isArray(record.turns)) setTurns(record.turns);
			setPricing(record.pricing);
		} catch {
			// transient blip: stats stay on the last known figures
		}
	}, [chatId]);
	useEffect(() => {
		void syncTurns();
	}, [syncTurns]);
	// After the learner's own turn ends the log has a fresh entry — and the
	// Post-turn settle (the SLIMMED watch — push-architecture S3,
	// 2026-10-02): our own stream just ended. Two instant LOCAL actions
	// only — the turns-only refetch lands the log entry while the server's
	// persist/endTurn lags by milliseconds, and the coverage ring re-reads
	// (this turn's messages just joined the uncovered mass). The ADOPTION
	// LOOP and the HANDOFF WATCH that lived here are RETIRED: a
	// server-initiated turn (the probe→teach handoff, a job wake, another
	// tab) is now ANNOUNCED on the events channel — the turn-started
	// subscription (below the jobs poll) attaches to it live. No polling
	// window can expire; the freeze class is gone.
	const prevStatusRef = useRef(status);
	useEffect(() => {
		const transitioned = prevStatusRef.current !== "ready" && status === "ready";
		// Every path (the old early-return skipped this on the transition
		// branch — the re-fire-on-dep-churn wart, fixed S3).
		prevStatusRef.current = status;
		if (!transitioned) return;
		// immediate: turns-only refetch — the stats bar updates even while
		// the server's persist/endTurn lags the client by milliseconds
		void syncTurns();
		// The coverage ring re-reads at turn settle too (extraction-UX
		// redesign, 2026-09-24); the ring's own running-poll handles runs.
		setCoverageTick((t) => t + 1);
		// CANONIZATION (fix B, the duplicate-previous-message bug, 2026-10-02):
		// turn-settled for OUR OWN turn arrives while the stream is still open
		// (endTurn emits from onFinish before the response terminates, so the
		// SSE frame reliably beats [DONE]) — the handler below cannot sync
		// there, it flags instead, and THIS flip consumes the flag: the record
		// reflects durable truth (a failed settlement retains its notice,
		// not its unsaved reply), so replacing the view absorbs the tail's
		// streamed c_-id copies into base under their server ids. Without
		// this the tail kept those copies forever and the next send's
		// steer-adoption window rendered them a second time. The wake handoff
		// cannot be missed by this sync: the wake fires only after the idle
		// gates + grace (≥750ms past this flip), so its turn-started event
		// lands at an idle, already-canonical view and attaches normally.
		if (settleAnnouncedRef.current) {
			settleAnnouncedRef.current = false;
			void syncFromServer();
		}
		// (The extraction-discovery nudges that lived here died at S5: the
		// pipeline announces every phase on the events channel.)
	}, [status, syncTurns, syncFromServer]);

	// A stream that died MID-FLIGHT (network): the runner decoupled the turn
	// from its view, so the server turn runs ON behind the error banner —
	// re-enter the in-flight watch (the 1500ms fallback poll adopts at
	// settle) instead of leaving the session blind until the next send's
	// 409 merge-retry heals it. One record check per error transition.
	const prevErrorStatusRef = useRef(status);
	useEffect(() => {
		const was = prevErrorStatusRef.current;
		prevErrorStatusRef.current = status;
		if (was === "error" || status !== "error") return;
		let cancelled = false;
		void (async () => {
			try {
				const record = await readRecord({ adoption: "none", isCurrent: () => !cancelled });
				if (!record) return;
				if (record.turnInFlight === true) setTurnInFlight(true);
				else void syncFromServer();
			} catch {
				/* transient — the banner stands; the next send's merge-retry heals */
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [status, readRecord, syncFromServer]);

	// ── Central job observability (contracts.ts "THE ASYNC PROTOCOL" §4) ──
	// ONE fetch of /api/jobs drives every job surface (transcript dispatch
	// cards, the sub-agents panel) and re-syncs the transcript exactly once
	// when a job settles. PUSH (architecture S4, 2026-10-02): the store
	// announces every job write on the events channel; the interval poll and
	// its pollMs/jobPartCount gating are RETIRED. The view fetches once on
	// mount, once per jobs-changed announcement (trailing-debounced — a
	// sub-agent run writes activity-line bursts; 250ms coalesces them at or
	// below the old 1s poll cadence), and once on channel resync.
	//
	// A settle no longer implies the record is complete: CONTINUATION
	// COALESCING flips the job done at claim time — while the learner's own
	// answer turn is still streaming (and a settle can race a second job's
	// wake turn). Syncing mid-turn would swap in a stale snapshot
	// mid-stream, which breaks the SDK's in-place continuation merge
	// (duplicate message ids). So: a settle during a busy turn defers the
	// sync; the next idle fetch adopts the finished record.
	const [jobs, setJobs] = useState<JobRecord[]>([]);
	const localStreamRef = useRef(false);
	localStreamRef.current = localStream;
	const jobStatusRef = useRef<Map<string, string>>(new Map());
	// A settle seen during a busy turn — the sync is owed, not dropped.
	const pendingSyncRef = useRef(false);
	// (The dispatch nudge effect that lived here — refreshActivity per new
	// dispatch tool part — died at S5: the store announces jobs-changed at
	// the dispatch write; the dock subscribes.)
	// First-fetch guard (the old first-tick guard): the initial read adopts
	// existing history (jobs recorded before mount) without nudging — a
	// nudge is only owed for a running job the feed hasn't seen THIS session.
	const firstFetchRef = useRef(true);
	// The trailing debounce for jobs-changed announcements (one timer), and
	// the ref the timer fires through (a stale closure must never fetch an
	// old chatId).
	const fetchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const fetchJobsRef = useRef<() => void>(() => {});
	const fetchJobsSeqRef = useRef(0);
	const fetchJobs = useCallback(async () => {
		const mine = ++fetchJobsSeqRef.current;
		try {
			const res = await fetch(`/api/jobs?chatId=${encodeURIComponent(chatId)}`);
			if (!res.ok) return;
			const data = (await res.json()) as { jobs?: JobRecord[]; turnInFlight?: boolean };
			if (mine !== fetchJobsSeqRef.current) return;
			const list = data.jobs ?? [];
			for (const j of list) {
				const prev = jobStatusRef.current.get(j.id);
				if (prev === "running" && j.status !== "running") {
					// A settle — the blob leaves the dock via the store's jobs-changed
					// announce at this very write (S5); this handler owns the RECORD.
					// The record is only guaranteed complete when no turn is in
					// flight — locally or server-side (a coalesced settle fires
					// mid-turn by design), so the FULL sync waits for idle.
					// Ground rule (2026-09-15): delivered content shows
					// immediately anyway — adopt append-only NOW; the idle
					// sync still settles the record properly.
					if (localStreamRef.current || data.turnInFlight === true) {
						pendingSyncRef.current = true;
						void adoptAppendOnly();
					} else {
						void syncFromServer();
					}
				}
				jobStatusRef.current.set(j.id, j.status);
			}
			firstFetchRef.current = false;
			if (
				pendingSyncRef.current &&
				!localStreamRef.current &&
				data.turnInFlight !== true
			) {
				pendingSyncRef.current = false;
				void syncFromServer();
			}
			setJobs(list);
			// (Wake-turn adoption that lived here — the turnInFlight attach
			// line — died at S3: turn-started on the events channel owns
			// discovery now. turnInFlight is STILL READ above: the settle
			// logic's idle check needs it.)
		} catch {
			/* transient fetch failure — the next jobs-changed announcement re-fetches */
		}
	}, [chatId, syncFromServer, adoptAppendOnly]);
	fetchJobsRef.current = () => void fetchJobs();
	// Mount + chat switch: the IMMEDIATE (non-debounced) initial read. The
	// firstFetch guard resets with the old rule — true only when this
	// session has never seen a job (a chat switch keeps the map: job ids
	// are unique per chat, and a newly-seen running job may still nudge).
	useEffect(() => {
		firstFetchRef.current = jobStatusRef.current.size === 0;
		void fetchJobs();
	}, [fetchJobs]); // identity changes exactly on chatId
	// The recorded analyses for this session's answer cards (mistakes fork).
	const sessionMistakes = useChatMistakes(chatId);
	useServerEvent("jobs-changed", (p) => {
		if (p.chatId != null && p.chatId !== chatId) return; // ours or unattributed
		if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
		fetchDebounceRef.current = setTimeout(() => {
			fetchDebounceRef.current = undefined;
			fetchJobsRef.current();
		}, 250);
	});
	// Reconnect catch-up: events missed while the channel was down.
	useServerResync(() => fetchJobsRef.current());
	useEffect(
		() => () => {
			if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
		},
		[],
	);

	// ── Server-initiated turn discovery (push-architecture S3, 2026-10-02) ──
	// Every turn THIS chat runs is announced on the events channel — the
	// probe→teach handoff, a job wake, another tab's send, the
	// missed-on-mount case. This replaces the retired watch loop and the
	// 1500ms fallback record poll: discovery is no longer a polling window
	// that can expire. Handlers read REFS, not closure state — events fire
	// between renders, and a ref holds the live value at event time.
	const statusRef = useRef(status);
	statusRef.current = status;
	/** Fix B (2026-10-02): turn-settled arrived for OUR OWN turn — the
	 * record is durable (endTurn fires only after persistTurn); the ready
	 * flip consumes this flag to canonize the view onto the record. See the
	 * settle effect and the turn-settled handler below. */
	const settleAnnouncedRef = useRef(false);
	useServerEvent("turn-started", (p) => {
		// Known non-issue: beginTurn emits before registerTurn in the same
		// synchronous request flow; a GET /stream inside that sub-ms window
		// gets a settled response — unwinnable by a network round-trip,
		// self-healing via the eventual turn-settled. Do not engineer around.
		if (p.chatId !== chatId) return;
		if (localStreamRef.current) return; // our OWN turn — the 409-race guard
		if (turnInFlightRef.current) return; // already attached
		attachToRunningTurn();
	});
	useServerEvent("turn-settled", (p) => {
		if (p.chatId !== chatId) return;
		if (localStreamRef.current) {
			// Our own [DONE] path owns the BUSY settle — but not a no-op (fix B,
			// 2026-10-02): the event is the record-durable guarantee (endTurn
			// fires only after persistTurn), and it reliably beats [DONE] here
			// (endTurn emits from onFinish before the response terminates). Flag
			// it; the ready flip consumes the flag and canonizes the view onto
			// the record. (If [DONE] somehow won this race instead, this branch
			// didn't run and the fully-idle branch below already synced.)
			settleAnnouncedRef.current = true;
			return;
		}
		if (turnInFlightRef.current) {
			// The attached stream's terminal frame owns the normal settle —
			// syncing HERE would swap a stale snapshot mid-stream (the
			// continuation-coalescing law, see the jobs poll above). Only
			// the error case heals: the attached stream died, and the settle
			// says persistTurn has made the record durable truth.
			if (statusRef.current === "error") {
				setTurnInFlight(false);
				clearError();
				void syncFromServer();
			}
			return;
		}
		// Fully idle — a turn we never saw (every window missed): adopt now.
		void syncFromServer();
	});
	useServerEvent("compaction-changed", (p) => {
		// The settle-kick's background summary: while it runs, sends gate
		// (the next turn's server-side ensureCompacted awaits it anyway —
		// this only keeps the affordance honest). On finish, record-changed
		// (emitted by the compaction write itself) carries the marker in.
		if (p.chatId !== chatId) return;
		setCompacting(p.running);
	});
	useServerEvent("record-changed", (p) => {
		// The silent dismissal write (A2, 2026-10-03): no turn ever ran, so
		// only the record moved. Other tabs and post-error windows adopt;
		// our OWN dismissal already rendered its optimistic append — syncing
		// here too is harmless (the adoption law swaps local ids for the
		// server's). Busy states ignore it: a running turn owns the view,
		// and the write is 409-guarded against exactly that anyway.
		if (p.chatId !== chatId) return;
		if (localStreamRef.current || turnInFlightRef.current) return;
		void syncFromServer();
	});

	/* /btw (side-question wave): a side question, never sent to the tutor —
	 * before both steer and send. When the transcript has no settled
	 * teacher prose to anchor on yet, the text stays in the composer
	 * (never derails: no ordinary send of the literal command). */
	const tryBtw = (t: string): boolean => {
		const btw = parseBtw(t);
		if (!btw) return false;
		const anchor = composerSideAnchor(messages);
		if (!anchor) return true;
		applyText("");
		const key = sideStore.openAt(anchor);
		if (btw.question) sideStore.composerText.set(key, btw.question);
		void sideStore.ask(key);
		return true;
	};

	const onSend = () => {
		if (pending || compacting) return;
		// A plugin interceptor holds the text target's input: the submission
		// pipeline owns this send (it may deliver without composer text).
		if (pendingTextInput) { void prepareText(); return; }
		/* FINISH DICTATION FIRST (owner, 2026-10-01): a learner who keeps
		 * talking right through Enter must not lose the tail — stop the run,
		 * let the last finals land in the composer, then send the REF value
		 * (the flush lands via setState, invisible to this closure). Pasted
		 * images have the same race (FileReader is async): settle those reads
		 * before the same seam reads the drafts. */
		if (!dictation.active) {
			void imageDraft.awaitReads().then(doSteerOrSend);
			return;
		}
		void dictation.finish().then(imageDraft.awaitReads).then(doSteerOrSend);
	};
	const doSend = () => {
		if (busy || pending || compacting || uploading) return;
		const t = textRef.current.trim();
		const images = imageDraft.imagesRef.current;
		if (!t && images.length === 0) return;
		if (t && images.length === 0 && tryBtw(t)) return;
		if (zeroKeys) {
			setSetupOpen(true);
			return;
		}
		if (selectedModelUnavailable(catalog, selectedModel)) {
			openModelPicker();
			return; // No optimistic send and no change to the learner's draft.
		}
		// Pasted images upload first (one request per file); documents were
		// already uploaded by the Add context control, so only image ids need
		// to ride this message. The text stays in the composer until they're
		// on the server.
		if (images.length > 0) {
			const submitChatId = chatId;
			setUploading(true);
			void (async () => {
				const uploaded = await imageDraft.upload(submitChatId);
				if (activeChatIdRef.current !== submitChatId) return;
				setSessionAttachments((prev) => mergeAttachments(prev, uploaded.map((u) => u.record)));
				setUploading(false);
				if (busyRef.current || pendingRef.current || compactingRef.current) return;
				sendText(t, uploaded.map((u) => u.record.id), images);
			})().catch(() => {
				if (activeChatIdRef.current === submitChatId) setUploading(false);
			}); // the controls show the reason; nothing sent
			return;
		}
		sendText(t, [], images);
	};
	const sendText = (t: string, attachmentIds: string[], images: readonly DraftImage[] = []) => {
		const pendingIds = pendingAttachmentIdsRef.current;
		pendingAttachmentIdsRef.current = [];
		const ids = [...new Set([...pendingIds, ...attachmentIds])];
		if (openingDraftRef.current !== null) {
			deliverOpeningPrompt(t, [...openingAttachmentIdsRef.current, ...ids]);
			return;
		}
		const draft = { text: t, images: [...images] };
		draftRef.current = draft; // the refusal flow's preserve-and-replay seam
		applyText("");
		void send({ type: "text", text: t, ...(ids.length ? { attachmentIds: ids } : {}) }, () => {
			// Images stay in the strip until the write-ahead ACK; documents
			// already live in the session files list.
			if (draft.images.length) removeImages(draft.images.map((i) => i.id));
			if (draftRef.current === draft) draftRef.current = null;
		});
	};

	/* STEER VS SEND (owner arc 2026-10-03): a send while a turn runs steers
	 * it — the quiet queue + the live agent's steering rail; the turn's own
	 * stream lands the card when pi drains it. The branch is BUSY, not
	 * turnInFlight: the own-stream case CLEARS turnInFlight (the local
	 * dedup, chat.tsx ~370), so branching there swallowed Enter entirely
	 * during our own turn (owner live report, fixed same day). busy covers
	 * own stream AND foreign/wake turns — both have a live agent by the
	 * time the send's POST resolved, so the steer lands. Idle takes the
	 * plain send; a raced settle 409s and falls back to exactly that. */
	const doSteerOrSend = () => {
		if (pending || compacting || uploading) return;
		const t = textRef.current.trim();
		const images = imageDraft.imagesRef.current;
		if (!t && images.length === 0) return;
		if (t && images.length === 0 && tryBtw(t)) return;
		if (busy) {
			// Images are NOT steerable (the steer event carries text only). The
			// draft waits for the turn to settle: send/Enter is a no-op rather
			// than a drop, and never a Stop.
			if (images.length > 0) {
				imageDraft.setError("Images can be sent once the current response finishes. Your draft is kept.");
				return;
			}
			applyText("");
			void steer(t);
			return;
		}
		doSend();
	};
	/* The session's CURRENT input for plugin actions: the dock's live view
	 * state when it still addresses the record's pending occurrence, else
	 * an explicit unavailable marker — a plugin never reads a stale form. */
	const readViewInput = (): PluginSessionViewInput => {
		const expected = pendingPlugin?.occurrence ?? unreadablePlugin?.occurrence
			?? (pending ? { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } : undefined) ?? activeProblemOccurrence;
		if (!expected && !unreadablePlugin) return textTarget()!;
		const current = inputViewReader.current?.();
		const occurrence = current?.type === "answer" || current?.type === "plugin-question-answer" ? current.question.occurrence
			: current?.type === "thinking" || current?.type === "plugin-problem-submission" ? current.problem.occurrence : current?.type === "unavailable" ? current.occurrence : undefined;
		if (current && current.type !== "text" && expected && occurrence && pluginQuestionOccurrenceKey(expected) === pluginQuestionOccurrenceKey(occurrence)) return current;
		return { type: "unavailable", ...(expected ? { occurrence: expected } : {}), expanded: false, revealed: false };
	};
	const actionContext = () => surfaceTarget ? createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", surfaceTarget }, () => {
		if (!submissionMounted.current || submissionLive.current.surfaceTarget !== surfaceTarget) throw new Error("This session view is no longer active.");
		return {
			sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", title: titleText,
			messages: nativeMessages, transcript: messages, status, reconciliation, busy, compacting,
			phase: kind === "practice" ? "practice" : phases.at(-1) ?? "probe", contextTokens,
			queuedSteers: visibleQueuedSteers(steerQueue, nativeMessages), composer: { text: textRef.current },
			input: readViewInput(),
		};
	}) : undefined;
	const captureActionContext = () => {
		if (!submissionMounted.current || !surfaceTarget || !findSurfaceBoundary(surfaceTarget)) return;
		const captured = actionContext();
		if (captured) void captured.view; // Detach once at invocation, not after plugin awaits.
		return captured;
	};

	const openPlan = useCallback(() => setPlanOpen(true), []);
	const sendRef = useRef(send);
	sendRef.current = send;
	const handleRetryQuestion = useCallback(
		(call: { messageId: string; contentIndex: number; toolCallId: string }) => {
			draftRef.current = null;
			void sendRef.current({ type: "retry-question", messageId: call.messageId, contentIndex: call.contentIndex, toolCallId: call.toolCallId });
		},
		[],
	);
	const malformedByRow = useMemo(() => {
		if (busy || malformedQuestions.length === 0) return null;
		const map = new Map<string, QuestionCall[]>();
		for (const msg of messages) {
			if (msg.role !== "assistant") continue;
			const matched = malformedQuestions.filter((call) =>
				msg.parts.some(
					(p) =>
						p.sourceMessageId === call.messageId &&
						p.sourceContentIndex === call.contentIndex &&
						p.toolCallId === call.toolCallId,
				),
			);
			if (matched.length > 0) map.set(msg.id, matched);
		}
		return map;
	}, [busy, malformedQuestions, messages]);
	const prepareTextRef = useRef(prepareText);
	prepareTextRef.current = prepareText;
	const sendActionText = useCallback((t: string) => { void prepareTextRef.current(t); }, []);
	const openSetup = useCallback(() => setSetupOpen(true), []);
	const currentPhase = phases.at(-1) ?? "probe";
	const escalationBlockedReason = compacting
		? "Wait for compaction to finish first"
		: pending || pluginOwnsDock
			? "Answer or dismiss the current question first"
			: activeProblem
				? "Finish or skip the current practice problem first"
				: !surfaceTarget
					? "Session is not ready to send yet"
					: undefined;
	const canSendText = escalationBlockedReason === undefined;
	const hasVisualTool = kind === "teach" && currentPhase !== "probe" && initialToolAvailability.visual;
	const hasDemoTool = kind === "teach" && currentPhase !== "probe" && initialToolAvailability.demo;
	const chatActionsValue = useMemo(
		() => ({ chatId, syncFromServer, sendText: sendActionText, openSetup, canSendText, blockedReason: escalationBlockedReason }),
		[chatId, syncFromServer, sendActionText, openSetup, canSendText, escalationBlockedReason],
	);
	const svgEscalationValue = useMemo<SvgEscalationState>(
		() => ({ canSendText, blockedReason: escalationBlockedReason, hasVisualTool, hasDemoTool }),
		[canSendText, escalationBlockedReason, hasVisualTool, hasDemoTool],
	);
	const openFigure = useCallback((svg: string, inverted: boolean) => setFigureFocus({ svg, inverted }), []);
	const sessionMermaidValue = useMemo(
		() => ({ openMermaid: setMermaidFocus, openFigure, openImage: lightbox.open }),
		[openFigure, lightbox.open],
	);

	usePluginShortcutPage(`/chat/${encodeURIComponent(chatId)}`, captureActionContext);

	/* ── Part 6.3 prop stability (TopBar + DockOverlay) ──
	   ChatTopBar and DockOverlay are not memo-wrapped in their own files
	   (read-only here), so these stabilizations pay off through element
	   identity bailouts on the memoized slots below and keep every
	   callback/object prop referentially stable whenever its real inputs
	   are unchanged. Deps name the INPUTS of the plain per-render builder
	   functions (builtinTarget & friends, preparePluginProblem) rather
	   than the builders themselves, following the sendNext precedent:
	   when those inputs are unchanged the captured builder closure is
	   equivalent. The composer slot stays inline on purpose — it reads
	   textRef.current live (keystrokes land there without a render, so
	   no dep array can signal them), and the dictation slot's dictation
	   object is rebuilt every render (chat.tsx spread + the hook's plain
	   return), so memoizing either could serve stale text. */

	// Hoisted plugin-problem lookup (Part 6.3): ONE pass over nativeMessages
	// per nativeMessages identity, first snapshot per problemId wins —
	// exactly pluginProblemById's iteration order and semantics, paid once
	// instead of per submitted row.
	const pluginProblemSnapshotsById = useMemo(() => {
		const byId = new Map<string, PluginProblemSnapshot>();
		for (const message of nativeMessages) {
			if (message.role !== "assistant") continue;
			for (const [contentIndex, call] of message.content.entries()) {
				if (call.type !== "toolCall") continue;
				const snapshot = pluginProblemForCall(nativeMessages, { messageId: message.id, contentIndex, toolCallId: call.id, toolName: call.name });
				if (snapshot && !byId.has(snapshot.problemId)) byId.set(snapshot.problemId, snapshot);
			}
		}
		return byId;
	}, [nativeMessages]);

	const handleWrapUpPractice = useCallback(() => { void send({ type: "text", text: PRACTICE_WRAP_UP_TEXT }); }, [send]);

	const dockQueuedSteers = useMemo(
		() => visibleQueuedSteers(steerQueue, nativeMessages),
		[steerQueue, nativeMessages],
	);

	const dockViewTargets = useMemo(
		() => surfaceTarget ? { text: textTarget()!, answer: builtinTarget, thinking: thinkingTarget(), pluginQuestion: pluginQuestionTarget(), pluginProblem: pluginProblemTarget() } : undefined,
		[surfaceTarget, pending, pendingPlugin, activeProblem, activeProblemOccurrence, chatId, kind, requiresReveal],
	);

	const handleBuiltinPendingInput = useCallback(
		(question: QuestionData) => { const target = builtinTarget(question); return !!target && !!pluginManager?.hasPendingSubmissionInput(target); },
		[surfaceTarget, pending, chatId, kind, requiresReveal, pluginManager],
	);

	const handlePluginDismiss = useCallback(
		() => pendingPlugin ? dismissPluginQuestion(pendingPlugin.occurrence, pendingPlugin.questionId) : unreadablePlugin ? dismissPluginQuestion(unreadablePlugin.occurrence, unreadablePlugin.annotation.status === "unreadable" ? unreadablePlugin.annotation.identity?.questionId : undefined) : Promise.resolve(),
		[pendingPlugin, unreadablePlugin, dismissPluginQuestion],
	);

	const handleRetrySync = useCallback(() => { void reconcile(); }, [reconcile]);

	const handleSaveQuestionDraft = useCallback(
		(form: QuestionFormDraft) => { if (pending) saveQuestionDraft(pending.key, { form }); },
		[pending, saveQuestionDraft],
	);

	const handleReadingThinking = useCallback(
		(value: string) => { applyReadingThinking(value); if (pendingPlugin) pluginQuestionDraft(pendingPlugin).readingThinking = value; },
		[applyReadingThinking, pendingPlugin, pluginQuestionDraft],
	);

	const handleSubmitAnswer = useCallback(
		(output: AnswerData) => {
			if (!pending) return;
			// THE ANSWER IS THE QUESTION CALL'S TOOL RESULT (fork 1, owner
			// 2026-09-26): one input event, one turn — the hook appends
			// the optimistic graded result (the AnsweredCard shows at
			// once) and the server's write-ahead persists it before the
			// turn; the teacher's reaction streams below it. Dismissals
			// ride the same callback (QuestionAnswerData.dismissed). The
			// reading-thinking draft rides along (owner 2026-10-03) — the
			// check answer is its only carrier.
			saveQuestionDraft(pending.key, { readingThinking: readingThinkingRef.current });
			const reading = readingThinkingRef.current.trim() || undefined;
			// The pending-id effect clears this only when the question
			// actually leaves. An offline preflight keeps the draft visible.
			// Code exercises carry no reading-thinking channel.
			submitAnswer(
				pending.tool,
				pending.toolCallId,
				reading && output.kind !== "code-exercise" ? { ...output, readingThinking: reading } : output,
				pending.key,
			);
		},
		[pending, saveQuestionDraft, submitAnswer],
	);

	const dockPluginPractice = useMemo(
		() => activeProblem?.pluginProblem && activeProblemOccurrence ? {
			snapshot: activeProblem.pluginProblem, occurrence: activeProblemOccurrence, chatId, draft: pluginProblemDraft(activeProblem.pluginProblem),
			available: pluginProblemAvailability?.problemId === activeProblem.pluginProblem.problemId && pluginProblemAvailability.status === "available",
			ready: !busy && !compacting && reconciliation === "ready", reconciliation: activeProblemOf(canonicalMessages)?.pluginProblem?.problemId === activeProblem.pluginProblem.problemId ? reconciliation : "syncing",
			prepareSubmission: preparePluginProblem, send, preparing: submissionRunner.occupied, compactionRunning: compacting, onEscape: dictation.cancel,
		} : undefined,
		// preparePluginProblem is a plain per-render const; its inputs are
		// activeProblem/activeProblemOccurrence/compacting/send/surfaceTarget/
		// chatId/pluginManager (busyRef + submissionLive are live refs).
		[activeProblem, activeProblemOccurrence, chatId, pluginProblemDraft, pluginProblemAvailability, busy, compacting, reconciliation, canonicalMessages, submissionRunner.occupied, send, dictation.cancel, surfaceTarget, pluginManager],
	);

	const preparationStatusSlot = useMemo(
		() => (<>
			{preparationError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{preparationError}</p>}
		</>),
		[preparationError],
	);

	const setupCtaSlot = useMemo(
		() => zeroKeys ? (
			<ZeroKeysPill onOpen={openSetup} />
		) : (
			!configured && (
				<div className="pointer-events-auto mb-2 flex justify-center">
					<button
						type="button"
						data-testid="setup-cta"
						onClick={openSetup}
						className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
					>
						Set up your models
					</button>
				</div>
			)
		),
		[zeroKeys, configured, openSetup],
	);

	const composerActionsSlot = useMemo(
		() => (
			<ComposerActions
				picker={
					<ContextAttachControl
						chatId={chatId}
						attachments={sessionAttachments}
						setAttachments={setSessionAttachments}
						imageDraft={imageDraft.props}
						editorRef={composerInputRef}
						disabled={uploading}
						onUploadingChange={setUploading}
						onUploaded={addUploadedAttachments}
						open={filesOpen}
						onOpenChange={onFilesOpenChange}
						highlightId={filesHighlight}
					/>
				}
			/>
		),
		// onFilesOpenChange is excluded on purpose: it closes over only the
		// stable setFilesOpen/setFilesHighlight setters, so the first
		// render's closure stays correct for the slot's lifetime.
		[chatId, sessionAttachments, setSessionAttachments, imageDraft.props, uploading, setUploading, addUploadedAttachments, filesOpen, filesHighlight, composerInputRef],
	);

	const planSlot = useMemo(
		() => hasPlan ? <PlanMarginalia messages={messages} /> : undefined,
		[hasPlan, messages],
	);

	return (
		<MistakesContext.Provider value={sessionMistakes}>
		<NotesProvider controller={notes}>
		<ChatActionsContext.Provider value={chatActionsValue}>
		<SvgEscalationContext.Provider value={svgEscalationValue}>
		<SessionMermaidContext.Provider value={sessionMermaidValue}>
		<JobsContext.Provider value={jobs}>
		<SessionReadingsContext.Provider value={readingsEnabled ? readingsTray.seam : null}>
		<SideChatProvider store={sideStore}>
		<ChatHighlightsProvider chatId={chatId} scopeRef={sessionFindScopeRef} scrollContextRef={scrollContextRef}>
		<CardCollapseProvider store={cardCollapseStore}>
		{/* The session surface: the transcript column (header + scroller) and
		    the plan-tree panel as full-height SIBLINGS — the panel spans top to
		    bottom exactly like the left sidebar, and the header (name + phase
		    chip) spans from the left sidebar's edge to the panel's edge. The
		    dock overlays the column bottom (outside the scroller); a spacer in
		    the transcript reserves its height. */}
		<div className="relative flex h-dvh min-h-0">
			<div className="flex min-w-0 flex-1 flex-col">
				<ChatTopBar
					chatId={chatId}
					kind={kind}
					messages={messages}
					nativeMessages={nativeMessages}
					renaming={renaming}
					setRenaming={setRenaming}
					titleText={titleText}
					titleDraft={titleDraft}
					setTitleDraft={setTitleDraft}
					titleInputRef={titleInputRef}
					commitRename={commitRename}
					readingsEnabled={readingsEnabled}
					readingsTray={readingsTray}
					planTree={planTree}
					planJumpTargets={planJumpTargets}
					onOpenPlan={openPlan}
					onJumpMessage={jumpToMessage}
					onJumpHeading={jumpToHeading}
					onJumpCard={jumpToCard}
					coverageTick={coverageTick}
					phases={phases}
					actionContext={actionContext}
					captureActionContext={captureActionContext}
					refreshPluginActions={refreshPluginActions}
					practiceMeta={practiceMeta}
					onChangePracticeDial={updatePracticeDial}
					onWrapUpPractice={handleWrapUpPractice}
					wrapUpDisabled={busy || compacting || Boolean(activeProblem) || Boolean(pending) || pluginOwnsDock}
				/>

				<SessionFind
					scopeRef={sessionFindScopeRef}
					scrollContextRef={scrollContextRef}
					collapsedSources={collapsedSearchSources}
					onRevealCollapsed={handleRevealCollapsed}
				/>
				<SideSelectionAsk
					notes={notes}
					scopeRef={sessionFindScopeRef}
					onQuote={handleQuote}
				/>
				<div ref={sessionFindScopeRef} className="relative flex min-h-0 flex-1">
				<SessionTurnRail
					turns={sessionTurns}
					scopeRef={sessionFindScopeRef}
					scrollContextRef={scrollContextRef}
					onJumpTurn={jumpToMessage}
				/>
				<Conversation className="h-full min-w-0 flex-1" initial="instant" contextRef={scrollContextRef}>
					<SessionMessageNavigation />
					<TranscriptElementReporter onElement={setTranscriptElement} />
					<ConversationContent className="min-h-full gap-0 p-0">
						<div data-session-find-root="" className={`${COLUMN} flex flex-1 flex-col gap-4 pt-4`}>
							{messages.length === 0 && !busy && (
								<ConversationEmptyState
									icon={<LhMark className="size-7 text-muted-foreground/45" />}
									title="New session"
									description="The teacher will open by probing what you already know."
								/>
							)}

							{messages.map((m, mi) => {
								const submissionPart =
									m.role === "user"
										? m.parts.find((p) => p.type === "data-plugin-problem-submission")
										: undefined;
								const submittedProblem = submissionPart ? readPluginProblemSubmission(submissionPart.data) : null;
								const pluginProblemSnapshot = submittedProblem
									? pluginProblemSnapshotsById.get(submittedProblem.problemId) ?? null
									: undefined;
								const rowMalformed = malformedByRow?.get(m.id);
								const rowSideEntries = sideEntries.get(m.id);
								return (
									<TranscriptMessageRow
										key={m.id || `m-${mi}`}
										message={m}
										chatId={chatId}
										isStreamingTail={status === "streaming" && mi === messages.length - 1}
										showTeachSeam={m.role === "assistant" && mi > 0 && phases[mi] === "teach" && phases[mi - 1] !== "teach"}
										canEdit={m.role === "user" && m.id === editTarget?.id}
										onRequestEdit={requestEdit}
										onOpenReader={setReaderPassage}
										onOpenPlan={openPlan}
										onOpenImage={lightbox.open}
										sessionAttachments={sessionAttachments}
										onOpenAttachment={openAttachment}
										pluginProblemSnapshot={pluginProblemSnapshot}
										malformedCalls={rowMalformed}
										malformedRetryDisabled={rowMalformed ? (!!pending || compacting) : undefined}
										malformedRetryReason={rowMalformed && pending ? "Answer or discard the remaining question first." : undefined}
										onRetryQuestion={rowMalformed ? handleRetryQuestion : undefined}
										sideEntries={rowSideEntries}
										renderSideEntry={rowSideEntries ? renderSideEntry : undefined}
									/>
								);
							})}

							{/* THE placeholder, ACTION-gated (owner, optimistic round
							    3, 2026-10-02): spinner + shimmered Thinking… from the
							    instant of any action that produces tokens — send,
							    answer, session start, reattach (status flips to
							    submitted SYNCHRONOUSLY with the action) — until the
							    turn's first APPLIED event, where the stream takes over
							    with the same look: an arrived-but-empty message renders
							    the thinking ROW (view.ts projects one empty reasoning
							    part), so submitted ⟺ placeholder and streaming ⟺ a
							    rendered row, mutually exclusive by construction.
							    Protocol events (agent_start) apply nothing and release
							    nothing — the placeholder covers the whole
							    provider-connect gap. Optional plugin grading/processing
							    uses EVALUATING… until its POST acknowledges; this changes
							    only the wording, never the action or stream gates.
							    turnInFlight: the same state
							    entered by external discovery (wake) / the poll
							    fallback. Never collapsible itself. */}
							{/* Compaction (owner round 15): the same register as the
						    thinking placeholder — a visible session-wide state while
						    the summarizer holds the model gate. Mutually exclusive with
						    the THINKING placeholder by construction (the gate sits
						    BEFORE beginTurn; the settle kick runs after endTurn). */}
							{compacting && (
								<span className="flex items-center gap-2 font-ui text-xs font-medium text-muted-foreground">
									<BrailleSpinner label="Compacting context" />
									<Shimmer duration={1}>Compacting context…</Shimmer>
								</span>
							)}
							{(status === "submitted" || turnInFlight) && (
								<PendingTurnIndicator evaluating={evaluating} />
							)}
							{openingError && <p role="alert" className="text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
							{error && (
								<div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
									<span className="min-w-0 flex-1">{friendlyErrorMessage(error.message)}</span>
									<div className="flex shrink-0 items-center gap-1.5">
										{retryable && (
											<Button variant="outline" size="xs" data-testid="retry-failed-turn" onClick={retryFailedTurn}>
												Retry
											</Button>
										)}
										<Button variant="ghost" size="xs" data-testid="dismiss-error" aria-label="Dismiss error" onClick={clearError}>
											Dismiss
										</Button>
									</div>
								</div>
							)}
						</div>

						{/* The dock's reserved tail (DockOverlay reports its height):
						    keeps at-rest transcript content scrolling fully clear of
						    the overlay — the flow-space replacement for the old
						    sticky dock. Zero only pre-measurement (the first layout
						    effect reports before paint). */}
						<div aria-hidden data-testid="dock-spacer" style={{ height: legacyArchived ? 0 : dockReserve }} />
				</ConversationContent>
				{/* The dock: an overlay sibling of the scroller (the
				    use-stick-to-bottom pattern). The scroll-down button lives
				    INSIDE the overlay now (owner refinement round, 2026-09-24):
				    anchored to the dock block's top edge, so it rides every
				    height morph (typing, a question growing the band, the
				    fold) and NEVER overlaps the composer. */}
				{legacyArchived ? (
					<div
						data-testid="legacy-capstone-banner"
						className="border-t border-border/80 bg-card/80 px-4 py-3 text-center text-xs text-muted-foreground"
					>
						Archived capstone session — read-only history.
					</div>
				) : (
				<DockOverlay
					viewReader={inputViewReader}
					viewTargets={dockViewTargets}
					pending={pending}
					onPrepareBuiltin={prepareBuiltin}
					onBuiltinPendingInput={handleBuiltinPendingInput}
					onPrepareThinking={prepareThinking}
					pendingThinkingInput={pendingThinkingInput}
					onPreparePluginQuestion={preparePluginQuestion}
					preparing={submissionRunner.occupied}
					preparationStatus={preparationStatusSlot}
					pluginQuestion={pendingPlugin}
					pluginDraft={pendingPlugin ? pluginQuestionDraft(pendingPlugin) : undefined}
					pluginAvailable={!!pendingPlugin && pluginQuestionAvailability?.questionId === pendingPlugin.questionId && pluginQuestionAvailability.status === "available"}
					pluginReady={!busy && !compacting && reconciliation === "ready"}
					onPluginMicAvailable={setPluginMicAvailable}
					onPluginSend={send}
					onPluginDismiss={handlePluginDismiss}
					unreadablePlugin={!!unreadablePlugin}
					unavailableOccurrence={unreadablePlugin?.occurrence}
					reconciliation={reconciliation}
					onRetrySync={handleRetrySync}
					initialQuestionDraft={pending ? questionDraft(pending.key)?.form : undefined}
					onSaveQuestionDraft={handleSaveQuestionDraft}
					workingRef={workingRef}
					practice={activeProblem}
					activeProblemToolName={activeProblemOccurrence?.toolName}
					pluginPractice={dockPluginPractice}
					compactionRunning={compacting}
					onSubmitThinking={submitThinking}
					onSubmitStructured={submitStructured}
					registerQuoteTarget={registerQuoteTarget}
					chatId={chatId}
					onModelChange={recordSelectedModel}
					plan={planSlot}
					onOpenPlan={openPlan}
					requiresReveal={requiresReveal}
					readingThinking={readingThinkingSeed.value}
					readingThinkingRevision={readingThinkingSeed.revision}
					onReadingThinking={handleReadingThinking}
					phase={phases.at(-1) ?? "probe"}
					turns={turns}
					contextTokens={contextTokens}
					cliContextWindow={cliContextWindowOf(nativeMessages)}
					pricing={pricing}
					onReserve={setDockReserve}
					dictationSlot={<DictationBar dictation={dictation} disabled={pluginOwnsDock && !pluginMicAvailable} />}
					dictationCancel={dictation.active ? dictation.cancel : undefined}
					queuedSteers={dockQueuedSteers}
					onEditSteer={editSteer}
					setupCta={setupCtaSlot}
					composerActions={composerActionsSlot}
					composer={
						<ChatSessionComposer
							// Stop aborts ANY in-flight turn (stream-reattach wave): the
							// square renders while a reattached/wake turn runs too — the
							// abort channel kills it server-side; stop() alone would
							// only detach our view.
							busy={busy}
							value={textRef.current}
							pendingInput={pendingTextInput}
							revision={composerDraftRevision}
							onChange={recordComposerText}
							inputRef={composerInputRef}
							onSend={onSend}
							onStop={abortInFlightTurn}
							sendAllowed={sendAllowed}
							dictationActive={dictation.active}
							imageDraft={{ ...imageDraft.props, onOpen: lightbox.open }}
							onEscape={dictation.active ? dictation.cancel : undefined}
							// The pause affordance (owner round 16): the placeholder
							// IS the hint — empty state, exactly where Enter-on-empty
							// applies.
							nextProblem={nextReady}
							nextLabel={afterPracticeSummary ? "Continue practicing" : "Next problem"}
							onNext={sendNext}
							placeholder={nextReady ? "Ask anything, or press Enter for the next one." : undefined}
						/>
					}
					onSubmitAnswer={handleSubmitAnswer}
				/>
				)}
				</Conversation>
				{sideThread.state?.mode === "panel" && (
					<SideThreadPanel>
						<SideThreadBody
							key={sideThread.state.threadId}
							state={sideThread.state}
							chatId={chatId}
							draft={sideThread.draftFor(sideThread.state.threadId)}
							readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
							dictation={sideDictationFor(sideThread.state.threadId)}
							onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
							onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
							onStop={sideThread.stop}
							onExpand={sideThread.expand}
							onFloat={sideThread.float}
							onClose={closeSideThread}
							onCurrentStep={goToCurrentSideStep}
							onOpenReader={(text, partId) => setReaderPassage({ text, partId, sideEnabled: false })}
						/>
					</SideThreadPanel>
				)}

				{sideThread.state?.mode === "popover" && (
					<SideThreadPopover
						state={sideThread.state}
						chatId={chatId}
						draft={sideThread.draftFor(sideThread.state.threadId)}
						readDraft={sideThread.draftFor.bind(null, sideThread.state.threadId)}
						dictation={sideDictationFor(sideThread.state.threadId)}
						onDraftChange={sideThread.saveDraft.bind(null, sideThread.state.threadId)}
						composer={() => composerInputRef.current}
						onAsk={(text, retry) => sideThread.ask(text, retry, sideThread.state!.threadId)}
						onStop={sideThread.stop}
						onExpand={sideThread.expand}
						onFloat={sideThread.float}
						onClose={closeSideThread}
						onCurrentStep={goToCurrentSideStep}
						onOpenReader={(text, partId) => setReaderPassage({ text, partId, sideEnabled: false })}
					/>
				)}

				{/* The session-scoped focuses (chrome-melt wave, 2026-09-19): mounted
				    INSIDE the session area — absolute inset-0 siblings of the scroller,
				    so they own the area below the drag bar, right of the sidebar, and
				    the top bar stays sharp + draggable while a focus is open. */}
				<SurfaceRegion target={surfaceTarget}>
				{mermaidFocus !== null && (
					<MermaidOverlay key={`mermaid:${mermaidFocus}`} chart={mermaidFocus} onClose={() => setMermaidFocus(null)} />
				)}
				{figureFocus !== null && (
					<MermaidOverlay
						key={"svg" in figureFocus ? `figure:${figureFocus.svg}` : `image:${figureFocus.image.src}`}
						{...figureFocus}
						onClose={() => setFigureFocus(null)}
					/>
				)}
				{planOpen && (
					<PlanPopup
						messages={messages}
						onClose={() => setPlanOpen(false)}
						onJumpToNode={(nodeId) => {
							const targetId = planJumpTargets.get(nodeId);
							if (targetId) jumpToMessage(targetId);
						}}
						jumpableNodes={jumpablePlanNodes}
						onReadDeeper={
							readingsEnabled ? (nodeId) => readingsTray.seam.request({ kind: "deep-dive", planNodeId: nodeId }) : undefined
						}
					/>
				)}
				{readerPassage !== null && (
					<SentenceReader text={readerPassage.text} passage={readerPassage} onClose={() => setReaderPassage(null)} />
				)}
				{lightbox.lightbox}
				</SurfaceRegion>
				<AbortTurnDialog mode={abortAsk} onClose={closeAbortAsk} onConfirm={confirmAbort} busy={busy} />
				{readingsEnabled && <PassageReadDeeper rootRef={sessionFindScopeRef} />}
				</div>
			</div>
			{/* The readings tray (owner ruling 2026-10-27: a side tray beside
			    the lesson — the transcript stays untouched). A full-height
			    sibling of the column, like the sidebar on the left; it
			    overlays the session below lg. */}
			{readingsEnabled && readingsTray.open && (
				<ReadingsTray
					seam={readingsTray.seam}
					readings={readingsTray.readings}
					readingId={readingsTray.readingId}
					onOpenReading={readingsTray.setReadingId}
					onClose={() => readingsTray.setOpen(false)}
					tree={planTree}
				/>
			)}
			<NotesPanel />
		</div>
		</CardCollapseProvider>
		</ChatHighlightsProvider>
		</SideChatProvider>
		</SessionReadingsContext.Provider>
		</JobsContext.Provider>
		</SessionMermaidContext.Provider>
		{/* The BYOK setup flow (owner, 2026-09-22): one mount serves the
		    persistent CTA, the refused-send interception, and the job cards'
		    deep-link. Save keeps the draft in the composer — it never sends
		    (owner ruling 2026-10-09); Esc also keeps it (the dialog is
		    closable by design — the gate is the server, not this modal). */}
		{setupOpen && (
		<SetupDialog
			open={setupOpen}
			onClose={() => setSetupOpen(false)}
			onDone={() => {
				setSetupOpen(false);
				// Save only saves (owner ruling 2026-10-09): the draft went
				// home into the composer at refusal time and STAYS there —
				// the learner sends it themselves.
			}}
		/>
		)}
		</SvgEscalationContext.Provider>
		</ChatActionsContext.Provider>
		</NotesProvider>
		</MistakesContext.Provider>
	);
}

function TranscriptElementReporter({ onElement }: { onElement: (element: HTMLElement | null) => void }) {
	const { scrollRef } = useStickToBottomContext();
	useEffect(() => {
		if (scrollRef.current) { onElement(scrollRef.current); return () => onElement(null); }
		const id = window.setInterval(() => {
			if (!scrollRef.current) return;
			window.clearInterval(id);
			onElement(scrollRef.current);
		}, 50);
		return () => { window.clearInterval(id); onElement(null); };
	}, [scrollRef, onElement]);
	return null;
}
