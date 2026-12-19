import { compactionInFlight, deleteChatSession, getChat, isTurnRunning, sessionCoverage, sessionCost, stores, turnFailure, type ChatDeleteMode, pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, type QuestionTypeResolver, getPluginHost, pluginProblemAvailabilityOf, type ProblemTypeResolver, projectNativePoseMessages, sideChats } from "@/src/server";
import { pendingPluginQuestionOf, activeProblemOf, subscribe } from "@/src/core";

/** `?fields=turns` (stats bar): the record's usage log + read-time pricing,
 *  the live-state flags, and nothing transcript-shaped —
 *  a few hundred bytes instead of the whole record. `turns` stays ABSENT
 *  when the record has no log yet, exactly as the full GET projects it
 *  (components/chat.tsx syncTurns: `if (Array.isArray(record.turns))`). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (new URL(req.url).searchParams.get("fields") === "turns") {
		const record = getChat(id);
		if (!record) return Response.json({ error: "Not found" }, { status: 404 });
		return Response.json({
			turns: record.turns,
			pricing: sessionCost(record),
			turnInFlight: isTurnRunning(id),
			turnError: turnFailure(id),
			compacting: compactionInFlight(id),
		});
	}
	// ONE record read per request in the common case (performance plan 2.2).
	// The awaited plugin startup below no longer forces a re-read per
	// resolver: the resolvers only read the host's in-memory package map, and
	// the writers that can move this projection during that await announce
	// themselves on the events bus AFTER persisting (turn-started/
	// turn-settled, record-changed for dismissals/compaction/rewinds/
	// question reconciliation, chats-changed for create/rename/delete), so a
	// write landing inside an await flips this flag and the one guarded
	// re-read below keeps the projection fresh. The subscription starts
	// before the first await so no announced write can slip between the read
	// and the response unannounced. The store's deliberately silent
	// per-field writers (notes/settings/highlights/attachments — the
	// SILENCE LAW in store/chats.ts) announce nothing; one landing inside
	// the resolver await is served stale from this snapshot and corrected
	// by the next sync — the accepted stale window of the one-read design
	// (no cheap exported version signal exists to poll instead).
	let changed = false;
	const unsubscribe = subscribe((event) => {
		if (event.type === "turn-started" || event.type === "turn-settled" || event.type === "record-changed") {
			if (event.chatId === id) changed = true;
		} else if (event.type === "chats-changed") {
			// Unscoped (create/rename/delete): only a delete matters here and it
			// has no id on the event, so any list mutation re-checks the record.
			changed = true;
		}
	});
	try {
		// Reconcile first: it is the only call that may WRITE the record
		// (a cancellation append, announced as record-changed), so reading
		// after it needs no comparison — the one read below already carries it.
		await reconcilePluginQuestionCompatibility(stores.chatStore, id);
		let chat = getChat(id);
		if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
		changed = false; // this read includes every write announced so far

		// One host await serves both resolvers (getPluginQuestionTypeResolver
		// was just (await getPluginHost()).resolveQuestionType). The resolvers
		// only read the in-memory packages map — they never touch the record.
		let questionResolver: QuestionTypeResolver | undefined;
		let problemResolver: ProblemTypeResolver | undefined;
		const initialProjected = projectNativePoseMessages(chat);
		const needsResolvers = pendingPluginQuestionOf(initialProjected) !== undefined || activeProblemOf(initialProjected)?.pluginProblem !== undefined;
		if (needsResolvers) {
			try {
				const host = await getPluginHost();
				questionResolver = host.resolveQuestionType;
				problemResolver = host.resolveProblemType;
			} catch { /* unavailable fallback */ }
		}
		// A turn that settled (or a dismissal that landed) during that await
		// changed the record; re-read ONCE and project the fresh snapshot with
		// the already-resolved resolvers — no second await. A turn already in
		// flight is the quiet case: its write-ahead persists after turn-started
		// without its own record event, so an await that overlapped it also
		// earns the one refresh.
		if (changed || (needsResolvers && isTurnRunning(id))) {
			const fresh = getChat(id);
			if (!fresh) return Response.json({ error: "Not found" }, { status: 404 });
			chat = fresh;
		}
		// turnInFlight lets a returning client re-attach to a running turn
		// (chat-handler write-ahead + registry — see src/server/turn-liveness.ts).
		// coverage (extraction-UX redesign, 2026-09-24): the chat view's ring
		// meter + sidebar block — THE coverage surface (the all-sessions GET
		// route died with the redesign; the Extract POST stays). getChat
		// already 404'd, so the block exists.
		// Wave D (owner-approved 2026-09-26): the record's messages are native
		// agent history, served VERBATIM — the client derives its view
		// (core/view.ts projectView). turnInFlight lets a returning client
		// re-attach to a running turn; coverage is the chat view's ring meter.
		// Snapshot bytes have a session-scoped endpoint; do not resend the whole image pool on every poll.
		const { imageSnapshots: _imageSnapshots, antigravityResume: _nativeSession, ...record } = chat;
		const projected = { ...record, messages: projectNativePoseMessages(chat), ...(record.sideChats ? { sideChats: sideChats.projectThreads(chat) } : {}) };
		return Response.json({
			...projected,
			pluginQuestionAvailability: pluginQuestionAvailabilityOf(projected, questionResolver),
			pluginProblemAvailability: pluginProblemAvailabilityOf(projected, problemResolver),
			pricing: sessionCost(chat),
			turnInFlight: isTurnRunning(id),
			// Also reaches idle views that missed the failing turn's stream.
			turnError: turnFailure(id),
			compacting: compactionInFlight(id),
			// The already-read snapshot — sessionCoverage never re-reads it here.
			coverage: sessionCoverage(chat),
		});
	} finally {
		unsubscribe();
	}
}

/**
 * Rename (2026-09-17): the header's click-to-edit title commits here.
 * Validation is a single rule — a non-empty string after trim (the store's
 * "Untitled session" floor is never reached from this route). updatedAt is
 * deliberately NOT bumped: a rename must not reorder the sidebar (same
 * rule as the settings PUT).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { title?: unknown } | null;
	if (typeof body?.title !== "string" || body.title.trim() === "") {
		return Response.json({ error: "title must be a non-empty string" }, { status: 400 });
	}
	const title = body.title.trim();
	const record = stores.chatStore.renameChat(id, title);
	return Response.json({ title: record.title });
}

/**
 * DELETE /api/chats/[id]?mode=preserve-graph|delete-nodes — session deletion
 * (wave 6, owner rulings 2026-09-22/23). The mode is REQUIRED and explicit:
 * no default, because the two differ in destructiveness —
 *
 *   preserve-graph  the session record, its jobs, and its extraction
 *                   bookkeeping (coverage/checkpoint rows) die; the graph
 *                   keeps every contribution the session merged.
 *   delete-nodes    "this session never happened": every ledger trace of
 *                   the session goes too — provenance, link lines,
 *                   events, mappings — and orphaned nodes die entirely
 *                   (shared nodes survive automatically, their other
 *                   sessions' content intact).
 *
 * Gates are the server orchestration's (server/chats.ts deleteChatSession):
 * 409 while a turn or background job is running, 503 while the session's
 * extraction is winding down after its abort — both retryable. The
 * response carries what was removed plus the new graphRevision (the
 * version stamp the UI polls to refetch clusters/layout).
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const mode = new URL(req.url).searchParams.get("mode");
	if (mode !== "preserve-graph" && mode !== "delete-nodes") {
		return Response.json(
			{
				error: 'mode is required and must be "preserve-graph" or "delete-nodes"',
				code: "bad_mode",
			},
			{ status: 400 },
		);
	}
	const outcome = await deleteChatSession(id, mode as ChatDeleteMode);
	if (!outcome.ok) {
		return Response.json(
			{
				error: outcome.error,
				code: outcome.code,
				...("jobIds" in outcome ? { jobIds: outcome.jobIds } : {}),
		},
			{ status: outcome.status },
		);
	}
	return Response.json({
		ok: true,
		mode: outcome.mode,
		stats: outcome.stats,
		jobsRemoved: outcome.jobsRemoved,
		graphRevision: outcome.graphRevision,
	});
}

