# Architecture

Twig is a Next.js application with an Electron desktop host. The server owns agent runs, conversation records, background work, and filesystem persistence; the browser projects those records into a lesson/practice UI and knowledge graph.

This reference describes the [repository source](README.md#about-these-docs). See [Development](development.md) for commands and [the teaching theory](teaching-methodology.md) for pedagogical intent.

## Code boundaries

| Area | Responsibility / starting points |
| --- | --- |
| `app/` | Pages and HTTP transport; `api/chat/route.ts`, `api/chats/` |
| `components/` | Browser state and presentation; `session-core.ts`, `chat.tsx`, `graph-view.tsx` |
| `src/server/` | Composition, admission, liveness, HTTP-facing services; `chat-handler.ts`, `jobs.ts`, `stores.ts` |
| `src/agent/` | Agent construction, tools, provider streams, workers; `teacher-agent.ts`, `models.ts`, `tools.ts`, `subagents/` |
| `src/core/` | Contracts, record/view projections, domain algorithms; `input-events.ts`, `native-messages.ts`, `view.ts`, `graph.ts` |
| `src/store/` | Filesystem adapters for chats, jobs, graph, settings, and credentials |
| `electron/` | Desktop launch, navigation/permission guards, credential transport, browser helper, updater |

[`eslint.config.mjs`](../eslint.config.mjs) restricts shell imports into `src/` to the core/server barrels, prevents core imports from IO layers, and prevents agents importing server/store adapters. Dependencies arrive through injected contexts/ports. These rules are not a proof of pure core, one composition root, or one writer per store: some core modules are Node-bound and excluded from the browser barrel; server modules can import adapters. Scripts, Electron, and tests are outside these zones.

## Conversations and turns

A **conversation** is a durable `ChatRecord` with native `LhMessage[]`, settings, optional plan, and usage logs. Missing `kind` means teaching; `practice` selects the practitioner. An **engine** is the resolved Pi model, stream function, and thinking level. An application **turn** constructs a fresh native Pi `Agent` from saved history; it can make several model calls and execute tools. It is not an HTTP connection or a single generation.

```mermaid
flowchart LR
    INPUT[Browser input] --> POST[POST /api/chat]
    POST --> SAVE[Validate and save input]
    SAVE --> RUN[Server-owned Agent run]
    RECORD[ChatRecord] --> RUN
    RUN --> ENGINE[PiEngine]
    RUN --> TOOLS[Tools and background dispatch]
    RUN --> SETTLE[Save output and usage]
    SETTLE --> RECORD
    RUN --> STREAM[Replay and live event stream]
    STREAM --> VIEW[SessionModel → projectView → UI]
```

[`chat-handler.ts`](../src/server/chat-handler.ts) resolves readiness, waits for compaction, re-reads durable truth, and claims per-chat liveness. A competing turn gets **409**. Accepted input is saved before inference; subscription automatic inputs can instead remain staged until dispatch admission. The HTTP response acknowledges admission, while `GET /api/chats/:id/stream` carries replay/live events and a terminal state.

The stored record has two projections:

- [`toLlmMessages`](../src/core/native-messages.ts) strips app metadata, flattens model-facing markers, applies the active compaction cut, and repairs eligible interrupted tool pairs at the provider boundary.
- [`projectView`](../src/core/view.ts) derives UI messages, question/problem docks, and artifacts. It is not the stored format or provider wire.

Pi seeds the system prompt/tools at construction; that synthetic system message is not persisted. New turns therefore get current instructions. The app does not use the AI SDK's client-transcript replacement or `addToolOutput` loop.

Settlement persists new native messages, plan snapshots, and usage, including partial output on abort. Failed input writes refuse inference; failed reply writes are surfaced before the terminal and do not masquerade as successful empty turns. Cleanup releases liveness. A memory-only failure notice can inform reattaching views without fabricating saved transcript content.

### Editing the last sent message

Editing the last sent message (`POST /api/chats/[id]/rewind`, `src/server/rewind.ts`) rewinds a chat to just before that message. Only the learner's last message is editable. The rewind stops the running turn and waits for it to settle, claims the chat's turn slot so no wake turn can start mid-rewind, winds the extraction down, and then, in one synchronous block, undoes what the removed tail left behind: the graph rows its extraction wrote, the background jobs it spawned (killed without the abort steer, with their queued deliveries), the learner steers still parked for the chat, and, the other way round, a kept job whose result marker sat inside the tail owes that delivery again. The graph purge (`deleteMessageTraces`) removes node points anchored to a removed message plus everything this chat's extraction runs wrote at or after the first fold of a removed message: chains carry only chat-level provenance, so the fold time is the only thing that dates them. A batch that mixes a kept and a removed message rolls back whole, and the kept message is uncovered again for the next extraction. The record is written last, with the plan tree restored from the last `plan_init` the kept messages still hold, so a retry finishes an interrupted rewind. Usage logs are kept: that spend happened. The response carries the removed text, and the client puts it back in the composer; the client also holds its own copy of that text, so a rewind that lands while its response is lost still restores the composer (the record proves the message is gone).

### Streaming and recovery

[`pi/ui-stream.ts`](../src/server/pi/ui-stream.ts) emits native agent events. Partial-message updates replace a slot; they are not accumulated text deltas. Replay retains settled events and the latest in-flight updates, with coalesced live fan-out. Tool IDs are uniquified against history so persistence, answer routing, and provider context agree.

Disconnecting a browser detaches a view, not the agent. Explicit abort is separate. [`session-core.ts`](../components/session-core.ts) owns reattachment, bounded 409 recovery, and adoption of canonical state. One recovery attachment is allowed after premature EOF/read failure; repeated transport failure shows an error.

Question drafts survive optimistic unmount in memory. Uncertain submissions reconcile the saved record and running state before resending, scoped to the same question occurrence. Provider-response retry is explicit: it preserves failed attempts on disk while omitting the eligible failed tail from temporary model context. It is not mount-time replay or automatic retry of arbitrary failures.

### Notes

Each session has one learner notes page, stored as `ChatRecord.notes`: Markdown with `$…$`/`$$…$$` math, where `>` lines are the tutor's words (quote-to-notes inserts them). The field is absent when the text is empty. [`notes-state.tsx`](../components/notes-state.tsx) debounces edits into `PUT /api/chats/:id/notes` and flushes on `pagehide`. On mount it re-reads `GET /api/chats/:id/notes`, because Back/Forward can replay a stale page payload; local edits win. A save carries the fingerprint of the text the view last saw — a mismatch answers 409 with the current server text, so a second window's work is warned about ("changed in another view") instead of silently dropped, and the stale view's next save re-reads and applies its newer edits on top. Per this write's convention a save changes neither `updatedAt` nor the event bus (the 409 does publish nothing; adopting happens client-side). [`notes-panel.tsx`](../components/notes-panel.tsx) sits right of the transcript, toggled by the top bar's Notes chip (resizable, auto-folded on narrow windows). It stays mounted while folded so the editor keeps its draft; the editor is a plain textarea — Markdown and `$` math source, deliberately dependency-free. Notes never enter `messages`, agent context, extraction, coverage, or compaction.

### Side questions

A learner can ask about any paragraph-level block of teacher prose (teaching and practice sessions): a hover question-mark icon in the block's corner, **Ask about this** on a text selection, or a `/btw <question>` composer send (a bare `/btw` opens the same window unstated; without settled teacher prose it stays in the composer untouched — it is never sent to the teacher). Each Ask opens a new thread in an inline window right after that block; the window collapses to a one-line bar in place, and a block's windows stack in opening order. Blocks are Streamdown's own markdown split, reached through its `BlockComponent` seam for teacher prose only ([`side-chat.tsx`](../components/side-chat.tsx)). An anchor is `(text-part id, block index)`, stable because settled prose never changes.

A side answer is **not an application turn**. [`server/side-chat.ts`](../src/server/side-chat.ts) runs one tool-less streamed call on the session's own model, with a turn's readiness gates (configured model, provider key) but no turn liveness, so it works while a check is pending, a problem is active, or a turn runs. Threads live in `ChatRecord.sideChats`, written through the per-field `updateSideChats`, never directly in `messages`—extraction, coverage, and live-turn liveness ignore them, though `sideConversationEntries` ([`core/side-chat.ts`](../src/core/side-chat.ts)) surfaces append-only `Recorded learner–helper conversation` updates to the main agent on subsequent turns as read-only context. The side model receives the lesson as a quoted document in its first user turn ([`core/side-chat.ts`](../src/core/side-chat.ts), honoring the active compaction cut). The open check and the active problem appear without their answer key, explanation, committed answer, or solution; answered checks and concluded problems appear in full. The run is server-owned: a closed view detaches and the answer still saves; Stop keeps the partial answer. Usage lands in `turns` keyed to the side answer's id, so the cost meter counts it and the context meter, which reads messages, does not. Changes announce on `side-chats-changed`; routes live under `app/api/chats/[id]/side-chats/`.

## Teaching and practice

[`teacher-agent.ts`](../src/agent/teacher-agent.ts) and the [tool registry](../src/agent/tools.ts) compose different agents over the same teaching history:

| Agent | Interaction | Other tools |
| --- | --- | --- |
| Prober | `probe` or `recall`, `ask_user_question`, `probe_done` | Read-only files, research/PDF dispatch; gated graph readers |
| Teacher | `quiz` or `explain`, `ask_user_question`, `plan_init` | Read-only files, research/PDF/demo/visual dispatch; `show_image` |
| Practitioner | `problem`, `conclude` | Read-only files, research/PDF dispatch; gated graph readers |

Mechanic choices, settings toggles, and readiness affect availability. Practice side tools are composed separately from teaching toggles. Claude-family agents can receive `send_to_user`. Argument healing precedes semantic validation; invalid calls return errors the model can correct.

Question tools validate and execute server-side, returning a synthetic terminating placeholder. It stops a clean question pose, including mixed tool batches, but is not saved. The actual learner answer becomes the call's result later. The browser shuffles options and grades select questions; free recall exposes the committed answer for model judgment. Sibling pending questions are answered without inference until the last is resolved.

A matching successful `probe_done` result selects the teacher and queues a fresh-agent handoff. A bare/refused call does not. Planning begins at that seam; displayed teaching begins at the first node-tagged `quiz`/`explain`, not `plan_init`. The plan is a validated Mermaid DAG, replaceable through `plan_init`. Current/visited positions derive from tagged calls, not grades. Waiting for the learner's natural reply to the plan is prompt doctrine, not an acceptance transaction.

## 4a. Twig Lab sessions

`kind: "lab"` is an interactive notebook + guided programming studio backed by a real folder on disk. Unlike teaching (`teach`), Lab has no learning plan, no readings, and no graph extraction (`extractionEnabled` is skipped on settle); graph proposition picks on creation are optional context only.

- **Nbformat, coaching telemetry & metadata.** [`src/core/contracts/lab.ts`](../src/core/contracts/lab.ts) defines `LabSessionMeta` (`workspaceDir`, `notebookFile`, `language`, `interpreterPath`, `nudgeLevel`) stored on `ChatRecord.lab` / `ChatSummary.lab`, along with `LabCell` (`sourceHashAtRun`, `lastExecutedAt`, `failedRunCount`), structured `LabCheckResult` (`checkPassed`, `status`, `cases[]`), `LabMilestoneSummary`, `KernelStatus`, `KernelVariable`, and `PythonEnvInfo`. [`src/core/lab-ipynb.ts`](../src/core/lab-ipynb.ts), [`src/core/lab-nudge.ts`](../src/core/lab-nudge.ts), [`src/core/lab-summary.ts`](../src/core/lab-summary.ts), and [`src/core/lab-python.ts`](../src/core/lab-python.ts) handle nbformat v4.5 serialization, stale detection (`isCellStale`), milestone rollups (`summarizeLabChecks`), per-cell nudge-stage calculation (`pointer_only` vs `escalate_ok` vs `direct`), Python symbol extraction, and wrap-up gap seeding.
- **Workspace & disk persistence.** [`src/server/lab/workspace.ts`](../src/server/lab/workspace.ts) provisions folders (`~/Documents/Twig Labs/<slug>/notebook.ipynb` or a user-chosen directory), reads/writes `.ipynb` with optimistic revision hashes, and gates sibling workspace file/folder create, rename, read, write, and delete operations cleanly within `workspaceDir`. Deleting a Lab session stops its kernel and removes the Twig chat JSON without deleting user files on disk.
- **Local Python kernel.** [`src/server/lab/python-kernel.ts`](../src/server/lab/python-kernel.ts) spawns [`src/server/lab/python_kernel.py`](../src/server/lab/python_kernel.py) (stdlib-only Python worker speaking NDJSON over authenticated `127.0.0.1` TCP) behind [`kernel-types.ts`](../src/server/lab/kernel-types.ts) (`LabKernel`), keeping execution stateful, auto-reloading modified workspace `.py` modules on run, streaming stdout/stderr + matplotlib PNG plots + HTML outputs, evaluating Check assertions/tests independently into structured `LabCheckCase[]`, inspecting live variables, and supporting interrupt/restart across envs discovered by [`python-envs.ts`](../src/server/lab/python-envs.ts). [`kernel-manager.ts`](../src/server/lab/kernel-manager.ts) supervises one kernel per active Lab chat and persists cell run telemetry.
- **Agent, coaching control & graph bridge.** [`createLabAgent`](../src/agent/teacher-agent.ts) composes [`src/agent/prompts/lab/`](../src/agent/prompts/lab/00-base.md) with `shared/` fragments plus the active session nudge banner. [`src/agent/tools/lab.ts`](../src/agent/tools/lab.ts) exposes `read_notebook` (structured `milestones` + per-cell coaching stage), `inspect_variables`, `insert_cell`, `update_mentor_cell`, `delete_mentor_cell`, `lab_summary` (validating gap targets against real graph nodes without mutating the graph), optional read-only `list_sessions`/`list_propositions`, and read-only workspace-scoped `read`/`ls`/`find`/`grep`.
- **Split-pane UI & HTTP/SSE routes.** `app/api/labs/**` serves notebook sync, streamed cell execution, kernel control, session coaching settings (`PATCH /settings`), env discovery, and workspace files/folders/renames. `app/chat/[id]/page.tsx` mounts [`LabWorkspace`](../components/lab/lab-workspace.tsx) (`LabMilestoneStrip`, CodeMirror 6 cells with stale badges + hint presets, `ExtractModuleDialog`, `VariableInspector`, `WorkspaceFilesDrawer`, and `LabSummaryCard` follow-up links) beside embedded [`Chat`](../components/chat.tsx). Pre-existing `kind: "capstone"` records remain readable via `isLegacyCapstone` with turns rejected (`400`) server-side and a read-only banner in chat.

## 4. Conversational practice

Practice uses the same turn/persistence/recovery path, not a separate problem-set service. [`tools/practice.ts`](../src/agent/tools/practice.ts) supports four pose formats (`problem`, `practice_check`, `practice_match`, `practice_code` — each committing a `modelSolution` before display), `conclude` (recording outcomes including `voided` for replaced bad questions and revealing the committed solution), and `practice_summary` (wrapping up sessions into a tiered recap card with seeded *Practice again* / *Start remedial Teach* launchers). A turn-scoped `PracticeGate` enforces one active problem and rejects same-turn `conclude` → pose chains (allowing immediate replacement only after `outcome: "voided"`); when `verifySolutions` is enabled on [`ChatRecord.practice`](../src/core/contracts/practice.ts), `verifyPracticeProblem` ([`subagents/practice-verifier.ts`](../src/agent/subagents/practice-verifier.ts)) blind-checks new poses on the Cheap model slot (at most 1 retry per turn). Session dials (`coaching`, `depth`, `presentation`, `verifySolutions`) persist on `ChatRecord.practice` via `PATCH /api/chats/[id]/practice` with global defaults in Settings; [`foldPracticeLedger`](../src/core/practice-ledger.ts) derives live target coverage, modes tested, and a retest queue across compaction cuts for both the agent prompt and [`PracticeProgressStrip`](../components/practice-progress-strip.tsx). Clean first-try structured submissions auto-conclude immediately without an extra model turn; multi-select/matching misses and open-ended `problem` turns flow through the coaching loop, Next adds an explicit marker, Mistakes can seed a Practice session directly, and graph picks include strict 1-hop chain neighbors as background context. Practice outcomes remain session evidence only (never mutating graph mastery or triggering extraction).

If the answer reaction completes with no text or tool call, the same agent makes one continuation request with a system reminder to respond to the saved answer. Both requests retain normal admission and usage accounting. A second empty completion becomes a persisted failure with the existing Retry action; Retry omits the empty attempts from its temporary history while keeping the answer and attempts on disk. Provider errors, aborts and practice pauses do not trigger this recovery.

**Review (Twig fork).** The fork derives a spaced-repetition schedule from that evidence without storing it: `reviewEventsFromMessages` folds practice records into one retrieval event per target proposition (ignoring `dismissed` and `voided`), `foldReviews` replays them through FSRS-6, and `GET /api/review` recomputes what is due on every request. Nothing is written back to the graph, and deleting a practice session deletes its review evidence. “Start review” opens an ordinary practice session seeded with the due propositions as graph context. See [`docs/review-plan.md`](review-plan.md).

[Prompt composition](../src/agent/prompts/README.md) and [tool-content display recovery](tool-content-recovery.md) have separate references.

## Background work

Research, PDF, demo, and visual tools persist jobs, acknowledge dispatch, and start independent workers through [`subagents/runner.ts`](../src/agent/subagents/runner.ts). Demos are checked using the browser helper; visuals use render-and-inspect loops. PDF/SVG rendering is native; demo execution uses Electron's browser service with system Chrome fallback. Ordinary figure SVGs receive the same two render-only repairs as their display (a missing root namespace and HTML `&nbsp;`), then rasterize only with resvg. Annotation inputs remain strict. Saved SVGs/downloads are not rewritten. Native SVG parsing/rendering failures go to the visual-maker's existing revision/failure handling, never a browser fallback; unsupported content silently ignored by resvg is not rescued by another engine.

Worker completion and session delivery are separate. The worker saves its outcome and pending-delivery metadata before queueing a marker. [`server/jobs.ts`](../src/server/jobs.ts) delivers by steering a live agent at a native boundary or waking an idle, eligible session. Pending questions, pause, consent, or admission races can hold delivery. Only computing workers are abortable.

A marker in the **saved conversation** acknowledges delivery—not HTTP acceptance or visibility in a stream. Reconciliation avoids replaying saved results; restart recovery restores known pending obligations and can respawn unfinished builtin workers. Plugin jobs recover from canonical task records without replaying plugin code. Legacy terminal jobs without delivery metadata are not guessed into replay. Deleting a session discards its obligations.

This is single-process coordination over JSON files, not a transactional queue or exactly-once provider execution. In-memory composer steers do not have the same durability as job delivery.

**Readings.** A learner can ask for an opt-in companion document beside a lesson — a primer, overview, deep dive, recap, or graph-node deep dive. The writer runs its own globalThis registry under the background semaphore rather than as a job, so finishing one never wakes the teacher. Every citation is validated against that run's successful fetch log; records live in `data/readings/<id>.json`. Optional Discuss threads run a companion on the writer role and stream their answer; a finished exchange queues a held note that rides the learner's next run. Nothing about a reading reaches the graph or the assessment path. See [`readings.md`](readings.md).

### Learner-image snapshots

`show_image` displays a local raster picture; `visual` with an image path annotates it. Both use the file-access policy and shared processing: input bounds of 25 MiB, 16 megapixels, and 8192px per side; off-thread orientation/metadata cleanup; stored PNG/JPEG bounded to 1600px per side and below 1 MiB of base64.

[`learner-image.ts`](../src/agent/tools/learner-image.ts) stores processed bytes under SHA-256 identities in `ChatRecord.imageSnapshots`, deduplicated per session. Cards and annotation SVGs reference snapshots, so moving the original does not break saved results. Session-scoped image reads resolve references; SVG downloads embed their image. The annotator edits a placeholder href, not base64, and uses static native rendering. Ordinary visual SVGs retain their existing behavior. Offline regression tests exercise snapshot storage, display, and payload delivery, not model-driven annotation quality.

## Knowledge graph and imports

The graph records objective propositions and jointly-entailing reasoning chains, not learner understanding levels. Construction is post-hoc and independent of the lesson plan:

```mermaid
flowchart LR
    SOURCE[Teacher prose or imported notes] --> EXTRACT[Extractor]
    EXTRACT --> AUDIT[Identity auditor]
    AUDIT --> MERGE[Deterministic merge and simplification]
    MERGE --> LEDGERS[Graph and coverage ledgers]
    LEDGERS --> VIEW[Canvas and chains view]
```

[`coverage.ts`](../src/core/coverage.ts) fingerprints teacher prose, including successful `send_to_user` text, by actual message ID. Learner text, thinking, questions, other tool results, and markers do not count. Automatic extraction is gated by `graph.enabled` and an uncovered-token threshold (default **4096**, minimum **500**). Rendering is a separate switch. Manual extraction/import routes do not themselves check the automatic-extraction switch.

The pipeline batches oldest uncovered messages without splitting one message. Trigger and batch budgets are distinct: current app wiring does not inject the configurable trigger value as the batch budget. Each source's batches run serially; cross-source work can overlap under the shared request-level admission gate. A process-wide FIFO lock serializes audit through merge. These registries survive module entries through `globalThis`, not separate server processes.

The [extractor](../src/agent/subagents/extraction.ts) reads source text and proposes anchored propositions/chains. The auditor sees propositions and the current graph, not source passages or chains, and submits identity links. The deterministic merger resolves identities/endpoints, unions provenance, deduplicates arguments, simplifies redundant chains, and checkpoints coverage after graph writes. Failed stages leave material uncovered; completed chunks and usage survive later failure/abort. Ordered ledger operations are not an atomic multi-file transaction.

### Notes and source organization

`POST /api/graph/import` feeds text or locally converted PDF Markdown into the same pipeline, without chat-message anchors. Before source registration or extraction, the route enforces the shared filename-extension list, recognizes PDFs by their `%PDF-` header, and refuses other files containing a zero byte in the first 8 KiB. Non-PDF files are decoded as UTF-8; the zero-byte rule is a limited binary-file heuristic, not complete text or encoding validation. The [import UI](../components/notes-import.tsx) queues one request per supported file, up to three in flight. Files are capped at 25 MiB; server aggregate file bytes per request are also capped at 25 MiB, with a 26 MiB multipart/proxy bound. PDF conversion has no OCR; skipped image-only pages and scanner caveats are reported.

Source identity hashes the original path/name; safe folder-relative paths can be supplied alongside matching filenames. Renaming or reorganizing a displayed source does not change its identity. Every explicit import processes the whole file, even unchanged text; retry is not exactly-once processing. Same-source overlap is refused as busy. Per-file outcomes distinguish completed, partial, failed, aborted, and busy; zero findings can still be a completed import.

`graph/source-organization.json` holds display overrides and folder placement, not original file contents. Folder imports reconstruct directories containing supported files. Organization is separate from session-sidebar placement. Both the chains browser and practice’s node picker hide practice-session source rows; this is a read projection, not deletion of conversations, graph contributions or placements. Folder selection excludes those hidden sources. Empty source names are muted in place, using full contents rather than search-filtered counts. Ordinary chains-view selection selects sources/folders, including descendants hidden by search; practice can select finer-grained graph material.

Deleting sources removes their graph contributions while preserving knowledge supported elsewhere. Deleting conversations too is an explicit, unchecked-by-default option. Extraction/live-work preflights prevent conflicting deletion; filesystem failures can leave reported partial progress. Source organization uses validated operation-based updates. These guarantees are not a transaction across all graph/session files.

### Read model and other writers

[`graphSnapshot`](../src/core/graph.ts) derives the presentation without starting extraction. Single-premise arguments draw direct arrows; joint premises produce geometry junctions, not extra stored propositions. Clusters derive from birth-source provenance, not embeddings, Louvain, or LLM naming. Layout/render settings are server-persisted; camera state is device-local.

Prober/practice graph tools require both graph and graph-tool switches; the teacher has no graph-reader registry. Explicit graph selections at session creation are a separate context path, not automatic semantic top-K injection.

Extraction is the construction writer, not the only mutation: source/session/node deletion, simplification, and position commits also write graph files. Deleting a proposition removes chains using it; preserving graph on session deletion retains provenance while removing extraction bookkeeping.

## Storage and notifications

[`config.ts`](../config.ts) anchors immutable prompt assets to the application root and mutable state to `LH_DATA_DIR` (default repo `data/`). Storage ports are semantic interfaces in [`ports.ts`](../src/core/ports.ts).

| Data | Files |
| --- | --- |
| Conversations, plans, usage, image snapshots, notes, side question threads | `chats/*.json` |
| Worker computation and delivery obligations | `jobs/*.json` |
| Propositions, chains, checkpoints, coverage | `graph/{nodes,chains,sessions,coverage}.jsonl` |
| Sources, organization, positions, render preferences | JSON maps under `graph/` |
| Preferences and prompt overrides | `settings.json`, `prompts/` |
| Core plugin writable records | `core-plugin-data/<id>/` |
| Community plugin code and writable records | `plugins/<id>/{dist,data}/` |
| Keys and custom-endpoint binding | Separate `auth.json`, selected by `LH_AUTH_FILE` |

Adapters use synchronous filesystem operations. JSONL reads skip corrupt/invalid lines; graph derivation merges repeated assertions. Some replacements use temp-file rename, but ordinary whole-file writes are not database transactions. Same-event-loop serialization is not cross-process locking or crash atomicity. Use **one server owner per data/auth profile**.

Chats and graph-family files have separate version guards; absent stamps read as v1, and newer versions are refused. Positions are rebuildable and unstamped. Settings have their own version/sanitization policy. Format counters are not app versions. Golden fixtures exercise compatibility. Graph-store initialization removes retired ledgers, so importing stores is not a universally read-only inspection method.

`/api/chats/:id/stream` is a turn/view stream. `/api/events` is a separate window-level notification stream: an ephemeral, process-local signal to fetch canonical data. [`SERVER_EVENT_TYPES`](../src/core/events.ts) is the event vocabulary. Consumers debounce and refetch on reconnect; notifications have no durable replay. A live turn's terminal controls settlement adoption so a notification fetch does not overwrite partial state. Settlement signals the end of work, not proof of a successful disk write.

## Host and providers

Packaged Electron launches a private standalone Next child on loopback, sets data/auth paths, and loads a sandboxed renderer. Its navigation/permission and credential transport guards are desktop boundaries, not web multi-user authentication. [Desktop releases](desktop-release.md) covers tracing/packaging checks.

[`models.ts`](../src/agent/models.ts) composes Pi providers and app bridges. Strong/Cheap/Vision slots have no factory model pins. Sessions retain explicit choices; background roles resolve independently. Missing configuration/readiness refuses rather than silently choosing another provider.

API environment values override saved keys. Packaged subscription refresh credentials stay in Electron main; web/dev uses server-owned connection files. Subscription routes do not fall back to API billing. [Claude Code](claude-code.md) retains native CLI authentication/routing but bridges Twig tools; [custom endpoints](custom-providers.md) bind authorization to URL/mode and resolve settings per operation. Neither route has inferred zero-dollar pricing. [Accounting](compaction-accounting.md) owns context/cache/cost semantics.

### File access and external services

Read-only file tools default to the server user's home, not a selected project or app data root. Walk exclusions reduce noise; they are not access authority. Session attachments carry local paths rather than uploads.

The **sensitive-path guard** refuses known private home locations, `.env` files, configured auth/subscription files, and recognized credential temporary files. It checks named/canonical paths and aliases; walks skip protected locations. It is path-based defense in depth, not a content scanner, sandbox, or allowed-folders setting. Other sensitive files and learning records can remain readable. See [`fs-shared.ts`](../src/agent/tools/fs-shared.ts).

File/PDF/visual images share image postprocessing. Search supports Tavily, Brave, Exa, Firecrawl, and hosted Ollama adapters; page fetching is independent and does not need a search key. Dictation mints short-lived tokens server-side and streams audio browser → Deepgram. These external effects are not isolated by a scratch data directory alone.

## Trusted local plugins (API v1)

The [plugin architecture](plugin-architecture.md) specifies the runtime and [authoring guide](plugin-authoring.md) documents its public contract. Plugins are optional, disabled by default, and trusted like other local programs: no sandbox or permission fiction. Core and community packages use the same context API. The app loads its four catalog-selected core packages directly from app `core-plugins/<id>/`; writable core records live in `<learning data>/core-plugin-data/<id>/`. Community workspaces under `<learning data>/plugins/<id>/` load their manifest, browser module, Node backend and CSS/assets from fixed `dist/`, with optional source and persistent sibling `data/`. Core IDs are reserved: conflicting community copies are skipped with a visible diagnostic, not loaded or deleted. Existing explicit enable/disable choices survive app updates; startup never copies core code into user data or migrates old development records. The backend runs inside the existing Next Node server; disable is cooperative.

`instrumentation.ts` starts the server singleton in `src/server/plugins.ts`. Its `globalThis` anchor survives Next's separately compiled route modules. The native `scripts/plugin-loader.cjs` sidecar loads external CommonJS backends without asking Next to bundle user-installed code. The HTTP adapter exposes list/enable/call and allowlisted frontend assets; private plugin data and backend modules are never asset responses. LearnHarness's existing desktop-API origin protection still covers those routes. Branded host errors retain their HTTP meaning across separately compiled module instances.

`PluginsProvider` owns one frontend lifecycle per window. The external loader uses native dynamic import, not eval. Explicitly placed actions open plugin views in the main content area; Settings → Core plugins / Community plugins controls enablement and links to individual plugin settings. Registrations, subscriptions, mounts, CSS, and async teardown follow plugin lifetime. Re-enabling awaits that plugin's previous frontend cleanup; other plugins are independent. `plugins-changed` announces host availability changes; `plugin-message` carries plugin-scoped, non-durable JSON notifications. Reconnect/resync rereads host availability and lets plugin views reread their authoritative backend state.

Supported services include read-only learning records, configured/authenticated model calls, plugin-local managed agent sessions, detached workers, bounded document conversion, host-owned UI widgets, and fenced-block/tool-result renderers. Backend contributions append per-turn instructions and native Pi tools without replacing builtin prompts/tools. Builtin presentations retain precedence; missing/failing renderers leave readable fallbacks. These are trusted presentation and lifecycle boundaries, not a sandbox.

The [bounded question contract](plugin-question-contract.md) and [practice problem contract](plugin-problem-contract.md) preserve saved-schema/version and exact occurrence authority. Renderers own controlled editors and optional presentation, not routing identity or host chrome. Optional backend grading/processing runs before genuine accepted results are saved and ordinary continuation proceeds. Unknown or failed canonical sync retains readable saved content and Retry, rather than fabricating unavailability. Host Thinking, native keyboard ownership, pending siblings and stale/duplicate rejection remain authoritative.

The [session-extension contract](plugin-session-extension-contract.md) specifies frontend submission interception, explicit learner images, whole-view snapshots and surfaces. Preparation reserves the original target before awaits, finalizes dictation only for that target, and rechecks ownership without retargeting. Cancellation/failure retains drafts and pending plugin material. Acknowledgment callbacks are live best-effort API acceptance, not durable delivery or model success. Surfaces cover the whole page body including inputs, not top bar/sidebar; covered bodies remain mounted. See the [host input/source map](plugin-architecture.md#submission-preparation-images-and-view-snapshots) for implementation and verification seams.

## Shared dialog and interaction foundation

Native and plugin dialogs, anchored popups and page surfaces share [`interaction-layers.tsx`](../components/interaction-layers.tsx). Escape belongs to one eligible topmost owner; covered scopes cannot submit, dictate, or steal focus. Dialogs use the shared host frame, while plugins mount content through controlled HTMLElement/cleanup contracts. Settings has a single host-owned instance. Focus entry/return respects newer owners; visual stacking alone does not make one plugin the lifetime owner of another plugin's surface. See [plugin UI contracts](plugin-authoring.md#controlled-host-ui) and [plugin architecture](plugin-architecture.md).

## Verification starting points

Tests use injected engines/ports, fake transports, and renderer seams. Start with `chat-flow`, `session-core`, `turn-recovery`, `job-delivery-recovery`, `extraction`, `notes-import-route`, `practice-flow`, `prompt-overrides`, `golden-fixtures`, and `plugin-*` under `tests/`. Fixture checks establish their exercised contracts, not live account entitlements, teaching quality, or cross-process durability. Commands and runtime prerequisites belong in [Development](development.md#checks). Historical plugin verification records live in the [archive](archive/plugin-implementation-history.md), not the current runtime contract.
