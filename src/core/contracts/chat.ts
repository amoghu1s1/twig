/**
 * Chat-session contracts — records, summaries, UI extension points
 *
 * Part of the domain-split contracts (src/core/contracts/): each domain file
 * is owned outright by its stream — cross-domain schema changes go through
 * master. Pure types + protocol docs + tiny pure helpers. See docs/archive/vision.md.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhMessage } from "../native-messages.ts";
import type { ChatHighlight } from "../highlights.ts";
import type { Phase3 } from "../phases.ts";
import type { PlanNodeStatus, PlanTree } from "./plan.ts";
import type { EmissionStats } from "./graph.ts";
import type { LabSessionMeta } from "./lab.ts";
import type { PracticeSessionMeta } from "./practice.ts";

// ─── Chat records (the session store's on-disk format) ───────────────────────

/** One persisted session: data/chats/<id>.json. Wave B (owner-approved
 * 2026-09-26): the stored messages are pi-NATIVE history (LhMessage — the
 * agent loop's own shapes, provider/model/usage/thinkingSignature stamped
 * by pi) — the canonical session record IS the agent state; replay is
 * `state.messages = record.messages` + continue(). The client-shaped view
 * is the client's own grouping fold (core/view.ts, Wave D) — a pending quiz
 * is an unanswered question tool call, which is exactly what makes
 * resume-mid-question free. */
/** The session's kind: "teach" is the default and ABSENT on pre-practice
 *  records (no migration — absence reads as teach); "practice" marks an
 *  adaptive-practice session; "lab" marks a guided interactive notebook lab
 *  backed by a workspace directory and persistent local kernel. */
export type ChatKind = "teach" | "practice" | "lab";

/** All persisted session kinds, including archived legacy capstone records. */
export type PersistedChatKind = ChatKind | "capstone";

export function isLegacyCapstone(kind: unknown): kind is "capstone" {
	return kind === "capstone";
}

/** One persisted native session under data/chats/<id>.json. Messages retain
 * native agent history; transcript rendering groups them into a separate view.
 * Usage, images, plan state and side conversations are session-owned records. */
export interface ChatRecord {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	messages: LhMessage[];
	/** Session-local processed pictures; artifact records carry references only. */
	imageSnapshots?: Record<string, ImageSnapshot>;
	/** The session's kind; an absent field reads as teach. */
	kind?: PersistedChatKind;
	/** Bound workspace folder + .ipynb + interpreter metadata for kind === "lab". */
	lab?: LabSessionMeta;
	/** Practice v2 dials (coaching, depth, presentation, verifySolutions) for kind === "practice". */
	practice?: PracticeSessionMeta;
	/** The session's plan tree, written by the native plan tools. */
	tree?: PlanTree;
	/** Append-only usage log, separate from message history: one entry per billed
	 * turn, deduplicated by request identity. messageId associates usage with the
	 * transcript; token/cost aggregates are computed from the log at read time. */
	turns?: TurnUsage[];
	/** Append-only background-extraction usage for this chat, separate from
	 * messages. Finished runs include failed runs with usage; appends are
	 * idempotent by startedAt. */
	extractions?: ExtractionRunUsage[];
	/** Per-chat model/thinking overrides for the conversation agents. */
	settings?: ChatSettings;
	/** The session's learner notes (notes wave, 2026-11): Markdown with
	 *  $…$ / $$…$$ math, where `>` lines are the tutor's words (the
	 *  quote-to-notes convention). Absent when empty. DELIBERATELY outside
	 *  `messages`: notes never enter agent context, extraction, coverage
	 *  or compaction — nobody re-reads the field but its own route. */
	notes?: string;
	/** Side questions (inline clarification threads, side-question wave):
	 *  learner questions anchored to a teacher-prose block, answered by a
	 *  separate tool-less call on the session's model. DELIBERATELY outside
	 *  `messages`: the teaching/practice agents, extraction, coverage and
	 *  compaction never read this field. Absent = none. */
	sideChats?: SideChatThread[];
	/** Persistent learner highlights anchored to tutor prose or side-chat
	 *  answers. DELIBERATELY outside `messages`: agents, extraction, coverage,
	 *  and compaction never read this field. Absent = none. */
	highlights?: ChatHighlight[];
	/** Session context attachments (2026-10-29): files the learner attached
	 *  from the composer, stored once by content under data/attachments/. The
	 *  agent sees them through the system prompt's attachments section and
	 *  reads them on demand — contents never ride the record. Records are
	 *  never deleted: removal sets `detachedAt`, Undo clears it. */
	attachments?: AttachmentRecord[];
	/** SCHEMA STAMP (schema-versioning wave): LAZY v1 —
	 *  existing records stay unstamped (absence reads as v1); every write
	 *  stamps the current version. A record stamped NEWER than this build
	 *  (the downgrade scenario) is REFUSED on read: a read-modify-write
	 *  store must never rewrite what it doesn't understand. */
	version?: number;
}

// ─── Session context attachments (session attachments wave) ──────────────────

export type AttachmentKind = "image" | "pdf" | "epub";

/** One attached file. `file` is the content-addressed blob name
 *  (`<sha256><ext>` under data/attachments/ — relative, so LH_DATA_DIR can
 *  move; chats attaching the same bytes share it); `name` is what the
 *  learner picked. Structure facts are captured once, at upload. */
export interface AttachmentRecord {
	id: string;
	name: string;
	kind: AttachmentKind;
	mimeType: string;
	bytes: number;
	file: string;
	addedAt: string;
	/** PDF page count. */
	pages?: number;
	/** EPUB chapter count (spine items). */
	chapters?: number;
	/** EPUB title metadata. */
	title?: string;
	/** Set when the learner removed the file from the session's context
	 *  (ISO time); absent = active. The record and its blob stay so Undo
	 *  needs no re-upload. */
	detachedAt?: string;
}

/** Accepted attachment types by extension — single-sourced for the
 *  composer's file picker and the upload route's validation. */
export const ATTACHMENT_TYPES: Readonly<Record<string, { kind: AttachmentKind; mimeType: string }>> = {
	".png": { kind: "image", mimeType: "image/png" },
	".jpg": { kind: "image", mimeType: "image/jpeg" },
	".jpeg": { kind: "image", mimeType: "image/jpeg" },
	".gif": { kind: "image", mimeType: "image/gif" },
	".webp": { kind: "image", mimeType: "image/webp" },
	".pdf": { kind: "pdf", mimeType: "application/pdf" },
	".epub": { kind: "epub", mimeType: "application/epub+zip" },
};

/** Per-file upload ceiling. */
export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

/** The lowercased extension of a file name ("" when none). */
export function attachmentExtension(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** The chat record format this build writes and understands. */
export const CURRENT_CHAT_VERSION = 2;

/** Per-session model and thinking choices for native conversation agents.
 * Each absent field falls back independently to the strong model slot; no
 * configured model means conversation work is unavailable. Choices resolve
 * when composing a turn, not midway through an active request. Background
 * worker roles use their own model resolution. */
export interface ChatSettings {
	/** Explicit provider-qualified model coordinates from the host catalog. */
	model?: { provider: string; id: string };
	/** pi thinking level — must be in the chosen model's supported list
	 *  (getSupportedThinkingLevels; enforced by the settings route). */
	thinkingLevel?: ThinkingLevel;
}


// ─── Background-extraction usage (the money channel, extraction side) ────────

/** One pipeline stage's model usage — the stage's model + every step it
 *  billed (CallUsage per agent step). Steps, not a sum: cost and context
 *  folds happen at read time (core/prices.ts). */
export interface ExtractionStageUsage {
	/** The model that ran this stage, provider-qualified ("provider:id")
	 * for key-independent Pi catalog lookup at read time. */
	model: string;
	steps: CallUsage[];
}

/** One finished (or failed mid-flight) extraction run's usage record.
 *  Appended to the chat's `extractions` log when the run ends — success or
 *  failure, because money was spent either way; `stats` is present only
 *  when the merger actually ran. */
export interface ExtractionRunUsage {
	/** The run's registry startedAt (ms) — the idempotency key. */
	startedAt: number;
	at: string;
	durationMs: number;
	/** What the run merged into the graph; absent when it failed first. */
	stats?: EmissionStats;
	/** Model usage per stage, in pipeline order (merger is deterministic —
	 *  no model call, no entry). */
	stages: {
		extractor: ExtractionStageUsage;
		auditor: ExtractionStageUsage;
	};
}

// ─── Usage accounting (the money channel) ─────────────────────────────────────

// ─── Side questions (inline clarification threads) ───────────────────────────

/** Where a side thread sits in the transcript: after one paragraph-level
 *  block (Streamdown's markdown block split) of one teacher prose part.
 *  Settled teacher prose never changes, so (partId, blockIndex) is stable. */
export interface SideChatAnchor {
	/** The native assistant message carrying the prose. */
	messageId: string;
	/** projectView's text-part identity (`<messageId>-t<n>`). */
	partId: string;
	/** 0-based block index inside that part's rendered markdown. */
	blockIndex: number;
	/** The block's markdown source when the thread was opened — the
	 *  default quote, and the anchor's text if the record is ever re-split. */
	blockText: string;
}

/** One message in a side thread. Plain text, never native pi history: the
 *  thread is replayed to the side model as user/assistant text turns. */
export interface SideChatMessage {
	id: string;
	role: "user" | "assistant";
	/** The learner's question, or the side answer (markdown). */
	text: string;
	/** user only: the passages the learner attached to this question. */
	quotes?: string[];
	/** Matching canonical Tutor quote links retain each passage's actual
	 * native source and exact-text selector, independent of segment identity. */
	quoteCitations?: string[];
	/** ISO time the message was saved. */
	at: string;
	/** assistant only: provider-qualified model ("provider:id"). */
	model?: string;
	/** Idempotency identity of the ask/retry producing this reply. */
	requestId?: string;
	/** assistant only: the learner stopped the answer; `text` is partial. */
	stopped?: boolean;
	/** Delivery snapshot only: this reply was still generating at capture. */
	pending?: boolean;
	/** assistant only: the call failed; `text` is whatever arrived. */
	error?: string;
}

/** One side thread = one inline window. A block may carry several,
 *  stacked in creation order. */
export interface SideChatThread {
	id: string;
	anchor: SideChatAnchor;
	/** Window state (open window vs. the one-line closed bar). */
	open: boolean;
	createdAt: string;
	messages: SideChatMessage[];
	/** Compatibility snapshot retained when reading records that use a one-shot
	 * context cutoff. Current delivery uses immutable native update entries. */
	contextSnapshot?: SideChatMessage[];
}

/** One model call's token accounting — the SDK's LanguageModelUsage
 * flattened to the fields we persist (undefined = provider didn't report;
 * renderers show absent, never zero). */
export interface CallUsage {
	/** Pi-normalized fresh input tokens; cache buckets are disjoint. */
	inputTokens: number | undefined;
	outputTokens: number | undefined;
	/** Cached input tokens READ (billed at the cache-read rate, if any). */
	cacheReadTokens: number | undefined;
	/** Input tokens written to the cache this call; undefined when not reported. */
	cacheWriteTokens: number | undefined;
	/** Subset of cacheWriteTokens written with one-hour retention. Missing
	 * on older logs; new native captures explicitly record zero if absent. */
	cacheWrite1hTokens?: number;
	/** The reasoning portion of the output tokens. */
	reasoningTokens: number | undefined;
}

/** Usage for one native conversation-handler invocation, including user and
 * wake turns. A tool-using turn may span several separately billed model calls.
 * Accounting is captured when the turn persists; cost is estimated from the
 * recorded calls and model catalog at read time. */
export interface TurnUsage {
	/** Request identity for one handler invocation and the append-only log's
	 * idempotency key. Distinct from the transcript association in messageId. */
	id: string;
	/** The assistant message the turn produced — provenance, keys this
	 *  entry to the transcript (the block this turn "belongs" to). */
	messageId: string;
	at: string;
	/** The model that ran the turn, provider-qualified ("provider:id")
	 * for key-independent Pi catalog lookup at read time. */
	model: string;
	/** One entry per agent step (model call) in this turn. */
	steps: CallUsage[];
}

// ─── Plan blocks (the plan lives in the chat) ────────────────────────────────

/** Payload of the persisted `data-plan-block` UI part (2026-09 design): a
 * SNAPSHOT of the plan at the moment it changed, rendered as a block in the
 * chat flow. Attached to the assistant message that carries the plan_init
 * tool call (kind "full") or the answered check quiz part (kind
 * "neighborhood"). Data parts never reach the model (convertToModelMessages
 * drops them) — the block is pure UI history, reappearing identically on
 * reload because it lives in the record.
 *
 * Rendering contract: a "full" block renders the whole DAG borderless,
 * horizontally filling the chat column, natural height; a "neighborhood"
 * block renders current node + direct parents + direct children in its own
 * small container, the current node glowing — clearly a fragment, not the
 * whole plan. Clicking either opens the full plan in a popup. */

/** The model-facing text of the probe→teach handoff wake (the custom-message
 *  scheme): the wake message carries only the data-probe-handoff part, and
 *  the adapter flattens it to THIS. Single-sourced so the prober's seam, the
 *  tests, and reality can't drift apart.
 *
 *  REASONING-FIRST PACING (owner, 2026-09-26): the wake is the one per-turn
 *  cue on the launch turn — the old one-liner read as a dispatch order
 *  ("author now") and the teacher skipped the deliberation the planning
 *  fragment asks for. So the wake paces it: reason out the optimal way to
 *  teach THIS person THIS thing BEFORE plan_init. Honest to the machinery
 *  — plan_init is still the first tool, the plan map still the first
 *  artifact, and presenting still ends the turn (the verdict death,
 *  2026-09-26: the learner's next message is a natural reply — a change
 *  request or the go-ahead). */
export const HANDOFF_TEXT =
	"Next: plan the full teaching arc from my current understanding to the goal understanding. " +
	"Apply the teaching methodology in your system prompt, and find the optimal way to teach me this. " +
	"Find the unconditional truths, plan the motivated derivations/discoveries, so every reasoning step has to land as obviously true. " +
	"Take your time here and really think this through. " +
	"When it's genuinely reasoned out, call plan_init and present the plan; I'll accept it or ask for changes.";

// ─── Practice sessions (owner, 2026-10-04) — marker + ack texts ──────────────
// Single-sourced here per the marker law: the model-facing text of every
// custom marker lives in core/contracts, never in the flattening seam.

/** The model-facing register of a thinking submission (newThinkingMessage
 *  prefixes the learner's text with this label). Hints and commits ride
 *  one channel — the label is the ONLY difference the model sees. */
/** The single submission label (owner round, 2026-10-05): one send
 *  lane — whether a submission claims an answer is read from the text,
 *  not declared by a button. */
export const THINKING_LABEL = "Your thinking";

/** Model-facing labels for structured Practice v2 dock actions. */
export const HINT_REQUEST_LABEL = "[HINT REQUEST] — the learner asked for a hint on the active problem";
export const SHOW_SOLUTION_TEXT =
	"[SHOW SOLUTION] — the learner wants to end this problem and see the committed model solution.";
export const STEP_DOWN_TEXT =
	"[EASIER / STEP DOWN] — the learner wants to drop this problem and try an easier step on the same target.";
export const FLAG_BAD_TEXT =
	"[FLAG BAD QUESTION] — the learner flagged the active problem as unclear, ambiguous, or broken.";
export const PRACTICE_WRAP_UP_TEXT =
	"[WRAP UP] — the learner wants to end this practice session. Call `practice_summary` grounded in the session ledger to summarize what was solid, what needs more practice, and what needs remedial teaching.";

/** The conclude tool's ack — shared by the executed call (agent layer) and
 *  the dismissal-synthesized pair (input-events), so a concluded problem
 *  reads identically to the model however it concluded. Owner round 16:
 *  the turn ENDS after concluding (a system-prompt law, no tool-level
 *  terminate — the model may speak its closing words first, then must
 *  stop calling tools); the next problem waits for the learner's
 *  explicit go-ahead. */
export const CONCLUDE_ACK_TEXT =
	"Problem concluded. Say your closing words about the learner's work if useful, then END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, answer their questions about the concluded one.";

/** The learner's explicit move-on signal (owner round 16, 2026-10-06):
 *  the model-facing text of the practice-next marker — single-sourced
 *  like THINKING_LABEL. The button/Enter-on-empty path appends the
 *  marker; the model reads this and poses (or wraps) per the doctrine. */
export const NEXT_PROBLEM_TEXT =
	"[NEXT PROBLEM] — the learner's explicit go-ahead: pose the next problem now per the selection rules, or wrap the session in text if the arc is complete.";

/** The compaction marker's model-facing header (owner round 14,
 *  2026-10-05). The marker's content is this header + the summary — the
 *  single text the provider sees in place of the dropped span. Wording
 *  law: it must tell the model (a) a cut happened and is routine, (b) the
 *  summary replaces everything before it, (c) what follows is verbatim
 *  recent transcript — so the model neither re-asks covered ground nor
 *  distrusts the seam. */
export const COMPACTED_HISTORY_HEADER =
	"[SESSION HISTORY COMPACTED] The transcript before this point was summarized to fit the context window; the summary below replaces it. Everything after this message is the verbatim recent transcript.";


export interface PlanBlockData {
	/** Only "full" survives (the 2026-09-11 pivot): the plan renders IN
	 *  FLOW once, at authoring. The neighborhood fragments are retired —
	 *  position derives live from the transcript (the persistent DAG
	 *  window is the successor). */
	kind: "full";
	at: string;
	/** The current node at snapshot time (the glow target; null = none). */
	current: string | null;
	/** All nodes of the authored tree. Statuses are the snapshot's,
	 * derived at emission time — the block never re-derives at render. */
	nodes: Array<{ id: string; title: string; status: PlanNodeStatus }>;
	edges: Array<{ from: string; to: string }>;
}

/** Saved-session summary with a message count instead of full history.
 * Phase and pending-input flags derive from native transcript events.
 * Live turn/compaction state is added separately in ChatListItem, not
 * inferred from the saved record. */
export interface ChatSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	/** Normalized kind (absent record field reads as teach). */
	kind: PersistedChatKind;
	/** Bound Lab metadata when kind === "lab". */
	lab?: LabSessionMeta;
	/** Practice v2 dials when kind === "practice". */
	practice?: PracticeSessionMeta;
	messageCount: number;
	/** Transcript-derived phase: probe ends at successful probe_done completion;
	 * plan ends at the first node-tagged teaching question call, not its answer. */
	phase: Phase3;
	/** An unanswered quiz/ask question is waiting for the learner. */
	pendingQuestion: boolean;
	/** A practice problem is posed but not concluded. False on teaching sessions. */
	pendingProblem: boolean;
	/** Saved per-session model/thinking choices included in the list payload. */
	settings?: ChatSettings;
}

/** Session-list row combining a saved summary with live server state.
 * busy means a native conversation turn is in flight; detached background
 * jobs do not make the session busy. These flags are not persisted status. */
export interface ChatListItem extends ChatSummary {
	busy: boolean;
	/** True while background context compaction holds the chat's model gate.
	 * Supplied by the live compaction registry, not by saved compaction markers. */
	compacting: boolean;
}

// ─── Learner images in the lesson (issue #363) ──────────────────────────────

/** One upright, metadata-free picture, stored once per session. */
export interface ImageSnapshot {
	mimeType: "image/png" | "image/jpeg";
	data: string;
	width: number;
	height: number;
}

/** The show_image record payload. Its session-owned snapshot is never model-facing. */
export interface ShowImageDetails {
	/** The absolute path the image was read from. */
	path: string;
	caption?: string;
	mimeType: "image/png" | "image/jpeg";
	/** SHA-256 identity in ChatRecord.imageSnapshots. */
	snapshotId: string;
	width: number;
	height: number;
}

// ─── Artifact renderer registry (client extension point) ────────────────────

/**
 * components/chat.tsx renders any tool part it doesn't specially handle via
 * components/artifacts/index.ts's registry, keyed by tool name ("research",
 * "demo", "visual", …). Workers add renderers there — chat.tsx is off-limits
 * to artifact work. Renderer receives the raw tool part; it typically renders
 * an activity card while state is input-available (poll /api/jobs) and the
 * artifact (iframe / svg) when output-available.
 */
export interface ArtifactPartProps {
	part: {
		type: string;
		state: string;
		toolCallId: string;
		sourceMessageId?: string;
		sourceContentIndex?: number;
		input?: unknown;
		output?: unknown;
		/** Native result images, separate from the tool's presentation metadata. */
		images?: ImageContent[];
		/** The pose-side fold (owner round 17): the whole problem-call
		 * arguments joined onto the conclude part by projectView — the
		 * observability drawer's data. */
		problemInput?: unknown;
		/** The view-seam join for conclude cards (owner round, 2026-10-05):
		 *  the modelSolution committed at POSE time, folded onto the part by
		 *  projectView — the reveal is never re-authored. */
		reveal?: unknown;
	};
}
