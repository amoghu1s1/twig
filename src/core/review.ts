/**
 * THE REVIEW SCHEDULER (docs/review-plan.md §4.3, §12–14): FSRS-6 (ts-fsrs,
 * default weights) over the practice events of review-events.ts. State is
 * DERIVED — every read replays each proposition's events from an empty
 * card, so nothing is stored and nothing can go stale (vision: derived
 * never stored).
 *
 * Pure: `now` is a parameter, no clock, no IO. Server-side only (it carries
 * ts-fsrs): like core/graph.ts it is deliberately NOT in the core barrel —
 * the browser shell reads the payload types from review-payload.ts.
 *
 * The scheduler is configured for DAY-scale intervals: Anki's minute-scale
 * learning steps are off (a practice session is the "learning step"), fuzz
 * is off (determinism), and FSRS-6's short-term weights stay on so several
 * problems on one proposition within a session do not inflate its stability.
 *
 * Two noise rules sit in front of FSRS (the events are LLM-graded, the
 * default weights are trained on flashcards):
 *   R1 (gradeOf)  — slips on knowledge the learner held are not forgetting.
 *   R2 (replay)   — a first failure on an ESTABLISHED node is provisional:
 *                   FSRS state is untouched and the node returns in a day.
 */

import { createEmptyCard, fsrs, generatorParameters, Rating, type Card, type Grade } from "ts-fsrs";
import type { ChatSummary } from "./contracts/chat.ts";
import { getGraph } from "./graph.ts";
import type { ChatStore, GraphStore } from "./ports.ts";
import { reviewEventsFromMessages, type ReviewEvent, type ReviewOutcome } from "./review-events.ts";
import {
	REVIEW_DAILY_LIMIT,
	REVIEW_FORECAST_DAYS,
	REVIEW_SESSION_SIZE,
	type ReviewForecastDay,
	type ReviewItem,
	type ReviewPayload,
} from "./review-payload.ts";

/** Target probability of recall at the due date. */
export const REVIEW_RETENTION = 0.9;

/** A node is ESTABLISHED once its stability reaches this many days (owner,
 *  2026-10-23). Stability, not `reps`: FSRS counts every same-day review in
 *  `reps`, while stability only grows after a real gap. */
export const ESTABLISHED_STABILITY_DAYS = 7;

/** How long a provisional failure waits before the node is due again. */
const VERIFY_DELAY_MS = 86_400_000;

const DAY = 86_400_000;

/** A node whose FSRS lapse count reaches this is a leech: more retrieval
 *  practice on it is not working, so the page suggests re-learning instead. */
export const LEECH_LAPSES = 3;

const scheduler = fsrs(
	generatorParameters({
		request_retention: REVIEW_RETENTION,
		enable_fuzz: false,
		learning_steps: [],
		relearning_steps: [],
	}),
);

/** The lowest rung that counts as "the problem needed help" (R2: the
 *  doctrine's difficulty readout — only R0–R1 means about right). */
const HELPED_RUNG = 2;

/**
 * Practice event → FSRS grade (owner, 2026-10-23: no Easy).
 *   - surrendered → Again; on a MULTI-target problem the surrender is
 *     ambiguous (the miss may concern only one of the propositions), so it
 *     downgrades to Hard. A solve is unchanged — solving a joint problem
 *     is positive evidence for every constituent.
 *   - R1: a solve whose miss was `execution` or `careless` is Good — the
 *     proposition was retrieved; the rung it needed is not evidence of
 *     forgetting.
 *   - otherwise a solve with no hint or only R0–R1 is Good; one that needed
 *     R2+ or ended `solvedWithHints` is Hard.
 */
export function gradeOf(event: Pick<ReviewEvent, "outcome" | "rung" | "missClass" | "targetCount">): Grade {
	if (event.outcome === "surrendered") return event.targetCount > 1 ? Rating.Hard : Rating.Again;
	if (event.missClass === "execution" || event.missClass === "careless") return Rating.Good;
	if (event.outcome === "solvedWithHints") return Rating.Hard;
	return event.rung !== null && event.rung >= HELPED_RUNG ? Rating.Hard : Rating.Good;
}

/** One proposition's derived review state. Times are epoch ms. */
export interface NodeReview {
	nodeId: string;
	dueAt: number;
	lastReviewAt: number;
	/** Days for recall probability to fall to REVIEW_RETENTION. */
	stability: number;
	difficulty: number;
	reps: number;
	lapses: number;
	/** R2: a provisional failure is waiting to be confirmed or cleared. */
	verifying: boolean;
	/** Enough repeated forgetting that the fix is teaching, not more review. */
	leech: boolean;
	/** The last countable evidence event's outcome, for the why-this-is-due line. */
	lastOutcome: ReviewOutcome | null;
	/** When that last countable event happened (a provisional failure counts:
	 *  it is an attempt, even though the FSRS card stays untouched). */
	lastAttemptAt: number | null;
}

/** A first failure on an established node, awaiting a later session. */
interface Pending {
	at: number;
	session: string;
}

interface Replayed {
	card: Card;
	pending: Pending | null;
	lastOutcome: ReviewOutcome | null;
	lastAttemptAt: number | null;
}

function advance(card: Card, at: number, grade: Grade): Card {
	return scheduler.next(card, new Date(at), grade).card;
}

/**
 * Replay one proposition's events (already time-ordered). The retest
 * lookahead runs first: an event marked `retest` (the conclude wanted a
 * fresh-surface retest later in the same session) is dropped when the
 * NEXT event of the same session exists — the retest is the session's
 * confirming observation; with no same-session successor the marked event
 * stands. R2 (§13–14) then runs on the events that remain:
 *   - A failure on an established node (stability ≥ ESTABLISHED_STABILITY_DAYS)
 *     leaves the FSRS card untouched and becomes `pending`.
 *   - While pending, events of the SAME session are ignored — they follow the
 *     revealed answer and prove no lasting recall.
 *   - The first event of a LATER session settles it: a failure is confirmed
 *     (Again); a success counts at most Hard.
 */
function replay(events: readonly ReviewEvent[]): Replayed {
	// Retest deferral: skip a retest-marked event that has a same-session
	// successor (lookahead over the ordered list), keep the rest.
	const counted = events.filter(
		(event, index) => !(event.retest && events[index + 1]?.session === event.session),
	);
	let card = createEmptyCard(new Date(counted[0]!.at));
	let pending: Pending | null = null;
	let lastOutcome: ReviewOutcome | null = null;
	let lastAttemptAt: number | null = null;
	for (const event of counted) {
		const grade = gradeOf(event);
		if (pending) {
			if (event.session === pending.session) continue;
			card = advance(card, event.at, Math.min(grade, Rating.Hard) as Grade);
			pending = null;
			lastOutcome = event.outcome;
			lastAttemptAt = event.at;
			continue;
		}
		if (grade === Rating.Again && card.stability >= ESTABLISHED_STABILITY_DAYS) {
			pending = { at: event.at, session: event.session };
			lastOutcome = event.outcome;
			lastAttemptAt = event.at;
			continue;
		}
		card = advance(card, event.at, grade);
		lastOutcome = event.outcome;
		lastAttemptAt = event.at;
	}
	return { card, pending, lastOutcome, lastAttemptAt };
}

function toNodeReview(nodeId: string, { card, pending, lastOutcome, lastAttemptAt }: Replayed): NodeReview {
	return {
		nodeId,
		dueAt: pending ? pending.at + VERIFY_DELAY_MS : card.due.getTime(),
		lastReviewAt: card.last_review?.getTime() ?? card.due.getTime(),
		stability: card.stability,
		difficulty: card.difficulty,
		reps: card.reps,
		lapses: card.lapses,
		verifying: pending !== null,
		leech: card.lapses >= LEECH_LAPSES,
		lastOutcome,
		lastAttemptAt,
	};
}

/**
 * Fold events into per-proposition review states. Events from many
 * sessions may arrive in any order: each proposition's are sorted by time
 * first (ts-fsrs rejects time running backwards), ties keeping input
 * order. Propositions not in `liveNodeIds` (deleted from the graph) are
 * dropped. Result is ordered by `dueAt` ascending, then node id.
 */
export function foldReviews(
	events: readonly ReviewEvent[],
	liveNodeIds: ReadonlySet<string>,
): NodeReview[] {
	const byNode = new Map<string, ReviewEvent[]>();
	for (const event of events) {
		if (!liveNodeIds.has(event.nodeId)) continue;
		const list = byNode.get(event.nodeId);
		if (list) list.push(event);
		else byNode.set(event.nodeId, [event]);
	}
	const reviews: NodeReview[] = [];
	for (const [nodeId, list] of byNode) {
		const ordered = list
			.map((event, index) => ({ event, index }))
			.sort((a, b) => a.event.at - b.event.at || a.index - b.index)
			.map(({ event }) => event);
		reviews.push(toNodeReview(nodeId, replay(ordered)));
	}
	return reviews.sort((a, b) => a.dueAt - b.dueAt || a.nodeId.localeCompare(b.nodeId));
}

/** The storage ports the payload derivation reads. */
export interface ReviewDeps {
	chatStore: Pick<ChatStore, "listChats" | "getChat">;
	graphStore: Pick<GraphStore, "readNodes" | "readChains">;
}

/**
 * Per-practice-chat CACHE of extracted review events (Part 3.2-review):
 * `reviewEventsFromMessages` walks a whole record every GET /api/review,
 * so the extracted `ReviewEvent[]` is memoized per chat id under a
 * STAMP taken from the chat's ChatSummary — invalidation is purely
 * stamp-based, no write plumbing crosses into core.
 *
 * Stamp choice: `updatedAt|messageCount|phase|pendingQuestion|pendingProblem`.
 * Every message-bearing store write bumps `updatedAt` (saveMessages →
 * saveMessagesWithUsage and rewindMessages both stamp it in
 * store/chats.ts; message writes also change `messageCount`, and the
 * transcript-derived flags ride along free). Writes that do NOT bump
 * updatedAt (settings, tree, side chats, image snapshots, usage logs)
 * provably cannot change the extracted events — reviewEventsFromMessages
 * reads `messages` only. A summary WITHOUT a usable stamp (no updatedAt
 * / no finite messageCount — e.g. test doubles casting partial objects)
 * is UNCACHEABLE: always re-read, never served stale.
 *
 * On top of that sits a SINGLE-ENTRY fold memo: `foldReviews` output keyed
 * by (every practice stamp in listing order + the sorted live node ids).
 * A hit requires every contributing stamp unchanged and the graph's live
 * set unchanged, so the memo is exactly as fresh as the events cache —
 * any practice write or node add/remove refolds. Node name/statement are
 * NOT in the key because they never enter a NodeReview; the item
 * projection reads them from the per-call graph every time. One entry,
 * replaced on change: bounded by construction. When any practice summary
 * is unstamped the memo is bypassed entirely (its events could change
 * undetectably between calls).
 */
interface ReviewEventsCacheEntry {
	stamp: string;
	events: ReviewEvent[];
}

const reviewEventsCache = new Map<string, ReviewEventsCacheEntry>();

/** The single-entry fold memo (see the cache note above). */
let foldMemo: { key: string; reviews: NodeReview[] } | null = null;

/** The cache stamp for one summary, or null when it carries no usable
 *  stamp fields (uncacheable — see the cache note above). */
function reviewStamp(summary: ChatSummary): string | null {
	if (typeof summary.updatedAt !== "string" || summary.updatedAt.length === 0) return null;
	if (typeof summary.messageCount !== "number" || !Number.isFinite(summary.messageCount)) return null;
	return [
		summary.id,
		summary.updatedAt,
		summary.messageCount,
		summary.phase ?? "",
		summary.pendingQuestion ? 1 : 0,
		summary.pendingProblem ? 1 : 0,
	].join("|");
}

/**
 * Seven-day workload forecast by day offset: 0 = due now through the next
 * 24 hours (overdue folds in), 1 = 24–48 hours, … 6 = 144–168 hours.
 * Reviews beyond the horizon are not shown: this is a load signal, not an
 * inventory.
 */
export function reviewForecast(reviews: readonly NodeReview[], now: number): ReviewForecastDay[] {
	const forecast = Array.from({ length: REVIEW_FORECAST_DAYS }, (_, daysFromNow) => ({ daysFromNow, count: 0 }));
	for (const review of reviews) {
		const diff = review.dueAt - now;
		const bucket = diff <= 0 ? 0 : Math.ceil(diff / DAY) - 1;
		if (bucket >= 0 && bucket < forecast.length) forecast[bucket]!.count++;
	}
	return forecast;
}

/**
 * GET /api/review: every practice session's events, folded and split at
 * `now`. A PURE READ — nothing is written. Extracted per-chat events are
 * cached by summary stamp and the fold by a stamp+live-ids memo (see
 * reviewStamp); the graph and the item projection run fresh per call, so
 * the payload is byte-identical to the uncached derivation. A proposition
 * the graph no longer holds is dropped; sessions that fail to load are
 * skipped (the store returns null for a corrupt file), a failed load
 * caches nothing, and any failed load bypasses the fold memo for that
 * call (its key cannot see the missing chat's events).
 */
export function reviewPayload(deps: ReviewDeps, now: number): ReviewPayload {
	const events: ReviewEvent[] = [];
	const seenPractice = new Set<string>();
	const stamps: string[] = [];
	let memoUsable = true;
	for (const summary of deps.chatStore.listChats()) {
		if (summary.kind !== "practice") continue;
		seenPractice.add(summary.id);
		const stamp = reviewStamp(summary);
		if (stamp === null) memoUsable = false;
		else stamps.push(stamp);
		const cached = stamp !== null ? reviewEventsCache.get(summary.id) : undefined;
		if (cached && cached.stamp === stamp) {
			events.push(...cached.events);
			continue;
		}
		const record = deps.chatStore.getChat(summary.id);
		if (!record) {
			// A stale entry under a different stamp must not survive a failed load.
			if (stamp !== null) reviewEventsCache.delete(summary.id);
			memoUsable = false;
			continue;
		}
		const extracted = reviewEventsFromMessages(record.messages, summary.id);
		if (stamp !== null) reviewEventsCache.set(summary.id, { stamp, events: extracted });
		events.push(...extracted);
	}
	// Prune chats this listing no longer holds as practice (deleted, or
	// re-kinded): the cache tracks exactly the current practice set and
	// cannot grow without bound across the process lifetime.
	for (const id of reviewEventsCache.keys()) {
		if (!seenPractice.has(id)) reviewEventsCache.delete(id);
	}
	const nodes = new Map(getGraph(deps.graphStore).nodes.map((n) => [n.id, n]));
	// Fold memo: hit only when every practice stamp (in listing order) and
	// the live node id set are unchanged since the memoized fold.
	const memoKey = memoUsable ? `${stamps.join(";")}#${[...nodes.keys()].sort().join(",")}` : null;
	let reviews: NodeReview[];
	if (memoKey !== null && foldMemo?.key === memoKey) {
		reviews = foldMemo.reviews;
	} else {
		reviews = foldReviews(events, new Set(nodes.keys()));
		if (memoKey !== null) foldMemo = { key: memoKey, reviews };
	}
	const item = (r: NodeReview): ReviewItem => {
		const node = nodes.get(r.nodeId)!;
		return {
			id: r.nodeId,
			name: node.name,
			statement: node.statement,
			dueAt: r.dueAt,
			stability: r.stability,
			reps: r.reps,
			lapses: r.lapses,
			verifying: r.verifying,
			leech: r.leech,
			lastOutcome: r.lastOutcome,
			lastAttemptAt: r.lastAttemptAt,
		};
	};
	return {
		now,
		due: dueReviews(reviews, now).map(item),
		upcoming: upcomingReviews(reviews, now).map(item),
		sessionSize: REVIEW_SESSION_SIZE,
		forecast: reviewForecast(reviews, now),
		dailyLimit: REVIEW_DAILY_LIMIT,
	};
}

/** The propositions due at `now` (dueAt ≤ now), most overdue first. */
export function dueReviews(reviews: readonly NodeReview[], now: number): NodeReview[] {
	return reviews.filter((r) => r.dueAt <= now);
}

/** The propositions not yet due, soonest first. */
export function upcomingReviews(reviews: readonly NodeReview[], now: number): NodeReview[] {
	return reviews.filter((r) => r.dueAt > now);
}
