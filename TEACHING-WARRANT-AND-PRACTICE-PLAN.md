# Teaching Epistemic Warrant, Practice v2 Follow-Ups & Chat Decomposition — Implementation Plan

> **Purpose:** Self-contained, execution-ready implementation plan covering:
> 1. **Stage 1:** Teaching methodology zero-risk bugfixes & prompt/doc alignment, all 9 follow-ups from `PRACTICE-FOLLOWUPS.md`, and `components/chat.tsx` decomposition.
> 2. **Stage 2:** The unified **Epistemic Warrant** primitive (`src/core/warrant.ts` + `src/agent/warrant-gate.ts` + warrant-gated automatic graph extraction + `docs/teaching-methodology.md` §9a).
>
> Execute Stage 1 completely and verify (`npm run typecheck && npm run test:agent`) before starting Stage 2.

---

## 1. Core Invariants (Non-Negotiable)

1. **Zero added learner logistics (`docs/teaching-methodology.md` §7a):** Never add learner-facing workflow steps, self-grading tags, confirmation modals, or meta-narration for Teaching Warrant. The system absorbs all machinery.
2. **Preserve core pedagogy (§5, §7b, §9):** One reasoning step at a time, `predict → teach → check` cadence (with direct assertion + `check` for root foundations), and minimal-tree parsimony.
3. **Pure event-fold architecture ("store events, derive state"):** Zero new JSONL/JSON storage files; zero schema migrations to `ChatRecord`, `PlanTree`, `Phase3`, or `graph/*.jsonl`.
4. **Zero regressions:** All 550+ tests in `npm run test:agent`, `npm run typecheck`, and `npm run lint` must pass at the end of Stage 1 and Stage 2.

---

## 2. Locked Design Decisions (Human-Approved — Do Not Re-Interpret)

### Teaching Epistemic Warrant
- **Staging:** Two independently verifiable stages (Stage 1, then Stage 2).
- **`WarrantGate` strictness:** Hard-block **all 5 invariants (G1–G5)** on active Prober/Teacher runs (`ctx !== undefined && opts.tools === undefined`). On G3 (prerequisite not yet warranted), the Teacher can always call `plan_init` to prune or restructure a skipped prerequisite, so it never deadlocks.
- **Fragile MC passes:** An explicit low-confidence correct MC answer (`confidenceTouched === true && confidence <= Math.max(50, 100 / optionCount)`) marks the node `"fragile"`, requiring 1 reinforcing `check` before `"warranted"`.
- **Free recall (`explain` / `recall`):** Add optional `priorVerdict?: "solid" | "fragile" | "missed"` to question/`probe_done` schemas; G4 requires it on the next tool call whenever an unanswered free-recall `toolResult` precedes the call.
- **Extraction gating:** `warrantedMessageIds` gates **automatic background `triggerExtraction` only**. Manual `"Extract now"` in the Graph UI and Notes imports (`src_*`) stay unrestricted.

### Practice Follow-Ups (`PRACTICE-FOLLOWUPS.md` #1–#9) & `chat.tsx`
- **#1:** Run `repairMathForDisplay` in `src/core/practice-summary.ts` and render `item.area` / `item.note` with `<ToolContentResponse>` in `components/practice-summary-card.tsx`.
- **#2:** Shared quote-routing ref (`components/chat/use-quote-router.ts`) so `SideSelectionAsk`'s `onQuote` inserts into the active Practice dock thinking input when a problem is open, else the main composer; enable selection actions on settled Practice cards (`[data-practice-card]`).
- **#3:** Add optional `topic?: string` to all 4 Practice pose schemas (`problem`, `practice_check`, `practice_match`, `practice_code`) so untagged retests track and clear per-topic rather than wiping all untagged items.
- **#4 (Option A):** Gate zero-turn auto-conclude on blank `"Why?"` (`!(input.thinking?.trim())`). Non-empty `"Why?"` on a first-try structured pass routes through the Practice agent to inspect reasoning and catch lucky guesses (`retest: true`).
- **#5:** Hide per-item red/green borders on missed retries in `PracticeMatchDock` (show aggregate score banner only until `conclude`) and update `src/agent/prompts/practice/00-base.md` to encourage uneven buckets / distractor categories.
- **#6 (Option C):** Enable `/btw` & inline Side Questions on settled Practice cards **and** add `"ask"` to `PRACTICE_THINKING_ACTIONS` (with a quiet `"Ask"` dock button) that does **not** increment `activePose.attempts` or `activePose.hints`.
- **#7:** Relabel the post-wrap-up bottom CTA from `Next problem →` to **`Continue practicing →`** when the last settled practice tool is `practice_summary`.
- **#8:** Index active/concluded Practice problems (`tool-problem`, `tool-practice_check`, `tool-practice_match`, `tool-practice_code`) in `extractSessionQuestions` (`components/session-outline.tsx`) with jump-to-card support (`data-answered-card`).
- **#9:** Keep `src/agent/prompts/shared/10-voice.md` unchanged; add a 1-line Practice-specific warmth nuance in `src/agent/prompts/practice/00-base.md`.
- **`chat.tsx` decomposition:** Extract quote routing, `TopBar` + `OutlineChipWithHighlights`, and `DockOverlay` / bottom dock slot out of `components/chat.tsx` into `components/chat/` while keeping all existing exports of `components/chat.tsx` backwards-compatible.

---

## 3. Stage 1 — Exact File-by-File Specification

### 3.1 Teaching Zero-Risk Bugfixes & Prompt Alignment

1. **`src/core/question-core.ts` (L823–L846, `compactAnswerForModel`)**
   - At L837 (`if (ad.confidence !== undefined) out.confidence = ad.confidence;`), immediately add:
     ```ts
     if (ad.confidenceTouched !== undefined) out.confidenceTouched = ad.confidenceTouched;
     ```
   - Why: `buildAnswer` (L786) records `confidenceTouched`, but `compactAnswerForModel` stripped it, causing untouched resting `50` sliders to look like explicit coin flips on live Prober/Teacher turns.

2. **`src/core/mistakes.ts` (L113–L204, `quizDraft` & `findMistakes`)**
   - In `quizDraft` (L133): exclude untaught predictions:
     ```ts
     if (a.questionType === "predict") return null;
     ```
     *Critical:* Keep `a.questionType === undefined` and `a.questionType === "check"` recorded (existing `tests/mistakes.test.ts` fixtures omit `questionType`).
   - In `findMistakes` (L167–L201): add handling for `result.toolName === CODE_EXERCISE_TOOL` (`"code-exercises"`):
     - Read `details` as `Partial<CodeExerciseAnswerData>`. Skip if `!details || details.dismissed || !details.graded || details.lastRun?.passed !== false`.
     - Emit a `MistakeDraft` with `id: \`${chatId}:${result.toolCallId}\``, `kind: "problem"` (or `"missed"`), `origin: result.toolName`, `question: details.questionText`, `yourAnswer: details.lastRun.error ?? details.lastRun.stdout ?? "(failed run)"`, `correctAnswer: details.explanation ?? "(see explanation)"`, `...(details.thinking ? { thinking: details.thinking } : {})`, `answeredAt: details.answeredAt`.

3. **`src/core/review-events.ts` (L14–L20, L104)**
   - Import `isPracticePoseTool` from `./native-messages.ts`.
   - At L104, replace `if (block.name === PRACTICE_PROBLEM_TOOL)` with:
     ```ts
     if (isPracticePoseTool(block.name)) {
     ```
   - Why: `practice_check`, `practice_match`, and `practice_code` were silently ignored by FSRS-6 spaced repetition.

4. **Prompt & Doc Contradictions**
   - **`src/agent/tools/plan.ts` (L71):** Replace `"5–15 nodes: a map, not a syllabus — one reasoning step per node, compress."` with:
     `"Nodes are coarse structural landmarks (foundations at roots, goal at sink), NOT 1-to-1 reasoning steps; a single node may span several reasoning steps, with no artificial node-count cap."`
   - **`src/agent/prompts/teacher/20-teaching.md` (L34):** Remove `"The same rule applies to \`ask_user_question\`: it arrives behind the button like a check."` (contradicts `questionNeedsReveal` in `src/core/question-core.ts:257-260`). Add 2 sentences noting that join/sink landmarks (`inDegree >= 2` or `outDegree === 0`) require a synthesis check deriving the conclusion from its prerequisites.
   - **`src/agent/prompts/teacher/28-predictions.md` (L3–L15):** Clarify that derived nodes (`inDegree > 0`) default to `predict → teach → check`, whereas root foundation nodes (`inDegree === 0`, unconditional truths) default to plain assertion + `check` unless a concrete everyday intuition makes a prediction useful.
   - **`src/agent/prompts/side-chat/00-base.md` (L3) & `docs/architecture.md` (L70):** Update `"nothing you say reaches the teacher"` / `"never see them"` to reflect `sideConversationEntries` (`src/core/side-chat.ts:415-462`): side threads run out-of-band without interrupting the active turn, and append-only `Recorded learner–helper conversation` notes are surfaced to the main agent on subsequent turns as read-only context.

---

### 3.2 Practice Follow-Ups #1–#9

1. **#1 Math in `PracticeSummaryCard`**
   - **`src/core/practice-summary.ts` (L16–L44):** Import `repairMathForDisplay` (from `./view.ts` or whichever pure core module exports it — check with `rg "repairMathForDisplay" src/` before editing). Apply `repairMathForDisplay` to `summary`, `area`, and `note` inside `parsePracticeSummaryInput` / `parseSummaryItems`.
   - **`components/practice-summary-card.tsx` (L82–L146):** Replace plain `<span>{item.area}</span>` and `<span> — {item.note}</span>` in `solid`, `needsPractice`, and `remedialTeach` lists with `<ToolContentResponse>` inside inline/flex-safe wrappers (`<div className="lh-prose inline ...">`).

2. **#3 Per-Topic Untagged Retests**
   - **`src/core/practice-problems.ts` (L4–L25)** & **`src/core/practice-formats.ts` (L36–L65, L118–L146, L227–L245):** Add optional `topic?: Type.String({ description: "Optional short concept label for free-form sessions without graph target ids (e.g. 'chain rule', 'integration by parts')." })` to `practiceProblemInputSchema`, `practiceCheckInputSchema`, `practiceMatchInputSchema`, and `practiceCodeInputSchema`.
   - **`src/core/practice-ledger.ts` (L36–L41, L137–L145, L192–L280):**
     - Add `topic?: string` to `PracticeRetestItem` and `activePose`.
     - Populate `topic: typeof args.topic === "string" && args.topic.trim() ? args.topic.trim() : undefined` when folding pose calls (L196–L204).
     - On `conclude` (L268–L271): when `pose.targets.length === 0 && (outcome === "solved" || outcome === "solvedWithHints") && !wantsRetest`, filter `retestQueue` so untagged items are cleared **only if** `(pose.topic && item.topic?.toLowerCase() === pose.topic.toLowerCase())` (or if both `pose.topic` and `item.topic` are absent, clear only the single oldest untagged item—never wipe unrelated named-topic retests).
     - When pushing to `retestQueue` (L274–L279), store `topic: pose.topic` and prefer `pose.topic` in `formatPracticeLedgerForPrompt` over the raw truncated stem.

3. **#4 Gate Auto-Conclude on Blank `"Why?"`**
   - **`src/core/input-events.ts` (L480–L483):**
     ```ts
     const cleanFirstPass =
       input.passed === true &&
       !(input.thinking?.trim()) &&
       (ledger.activeProblem?.attempts ?? 0) === 0 &&
       (ledger.activeProblem?.hints ?? 0) === 0;
     ```
   - When `input.thinking?.trim()` is non-empty on a first-try pass, `cleanFirstPass` is `false`, so `chat-handler.ts:711` sees `activeProblemOf !== null` and runs the Practice agent turn to inspect the reasoning and call `conclude` (with `retest: true` if it was a lucky guess).

4. **#5 Hide Per-Item Leak in `PracticeMatchDock`**
   - **`components/practice-match-dock.tsx` (L49–L138):**
     - Replace `perItemFeedback: Record<string, boolean> | null` with `lastMissScore: { right: number; total: number } | null`.
     - On `submit`: if `!grade.correct`, call `setLastMissScore(grade.score)`; on `assign`, clear `setLastMissScore(null)`.
     - Remove `border-error/60 bg-error/5` and `border-success/50 bg-success/5` per-item styling (L132–L136); instead render a concise aggregate feedback banner above/below the items when `lastMissScore` is non-null: `"{lastMissScore.right} of {lastMissScore.total} matched — review and try again"`.

5. **#6 Separate Clarifying Questions (`action: "ask"`) + Side Questions on Practice Cards**
   - **`src/core/contracts/practice.ts` (L67–L74):** Add `"ask"` to `PRACTICE_THINKING_ACTIONS`: `["submit", "ask", "hint", "show-solution", "step-down", "flag-bad"]`.
   - **`src/core/input-events.ts` (L348–L369):** Allow `action === "ask"` only when `text.trim().length > 0` (unlike `"hint"`/`"show-solution"` which allow empty text).
   - **`src/core/native-messages.ts` (L447–L482, `newThinkingMessage`):** Add `case "ask": content = \`[CLARIFYING QUESTION]\n${text}\`; break;`.
   - **`src/core/practice-ledger.ts` (L162–L171):** Only increment `activePose.hints` when `action === "hint"` and `activePose.attempts` when `action === "submit"` (`action === "ask"` leaves both counters unchanged).
   - **`components/practice-dock-actions.tsx` (L69–L160):** Add an `"Ask"` ghost button (between `⋯` and `Hint`, or inside `PracticeDockActionBar` with `data-testid="practice-ask"`) calling `fire("ask")`, wired in `practice-dock.tsx`, `practice-check-dock.tsx`, `practice-match-dock.tsx`, and `practice-code-dock.tsx` (if text is empty, focus the dock's text input instead of submitting an empty question).
   - **`components/practice-cards.tsx` (L56–L238) & `components/practice-summary-card.tsx` (L65):** Add `data-practice-card=""` and `data-answered-card={part.toolCallId}` to `ProblemCard`, `PracticeCheckCard`, `PracticeMatchCard`, `PracticeCodeCard`, `ConcludeCard`, and `PracticeSummaryCard`.
   - **`components/side-chat.tsx` (`SideSelectionAsk`, L629–L646):** Detect `const startPracticeCard = elementOf(range.startContainer)?.closest("[data-practice-card]");` and `const inSettledPractice = Boolean(startPracticeCard && !startProse?.getAttribute("data-source-message-id")?.startsWith("c_"));`. Enable `Quote`, `Add to notes`, and `Ask about this` / `/btw` anchoring when `inSettledPractice` is true (using the enclosing message's `data-source-message-id` + synthetic/resolved block anchor when inside a settled assistant message).

6. **#7 Post-Wrap-Up Bottom CTA & #8 Practice Outline**
   - **`components/chat.tsx` (L1303–L1323) & `components/composer.tsx` (L230–L240):**
     - Derive `afterPracticeSummary`: true when `nextReady` is true and the last settled `practice_summary` tool call occurred after the last pose/conclude tool call.
     - Pass `nextLabel={afterPracticeSummary ? "Continue practicing" : "Next problem"}` to `ChatSessionComposer` / `Composer` (keep `data-testid="next-problem-button"` so existing tests stay green).
   - **`components/session-outline.tsx` (L88–L130, `extractSessionQuestions`):**
     - Also index Practice pose parts (`tool-problem`, `tool-practice_check`, `tool-practice_match`, `tool-practice_code`) with `part.toolCallId`. Pair each with its subsequent `tool-conclude` part's `outcome` (if concluded) as `badge` (`solved`, `solved with hints`, `surrendered`, etc., skipping `voided`), using `topic || statement` as `excerpt`.

7. **`src/agent/prompts/practice/00-base.md` (#5, #6, #9, #3)**
   - Document `[CLARIFYING QUESTION]` (answer concisely without treating it as a failed attempt).
   - Encourage uneven buckets & optional unused distractor categories in `practice_match`.
   - Document optional `topic` on free-form poses.
   - Add 1 sentence for **#9**: *"Keep `shared/10-voice.md`'s no-flattery rule intact: avoid empty praise or exclamation marks, while acknowledging genuine breakthroughs naturally."*

---

### 3.3 `components/chat.tsx` Decomposition & Quote Routing (#2)

Refactor `components/chat.tsx` (3,548 lines) into focused modules under `components/chat/` without changing any public exports of `components/chat.tsx`:
1. **`components/chat/use-quote-router.ts` (Practice Follow-Up #2):**
   - Provide a small hook/registry `useQuoteRouter(fallbackQuote)` returning `{ registerQuoteTarget, handleQuote }`.
   - When an active Practice dock (`PracticeDock`, `PracticeCheckDock`, `PracticeMatchDock`, `PracticeCodeDock`) is mounted and expanded, it registers `(quote: string) => void` (inserts `> ${quote}\n\n` into its `thinking` state and focuses its input). On unmount/collapse, cleanup unregisters it so `handleQuote` falls back to `textRef`/`applyText` + `composerInputRef.current?.focus()`.
2. **`components/chat/chat-top-bar.tsx`:**
   - Extract `TopBar` (`chat.tsx:2185-2357`) and `OutlineChipWithHighlights` (`chat.tsx:2768-2796`).
3. **`components/chat/chat-dock-slot.tsx`:**
   - Extract `DockOverlay` (`chat.tsx:2854-3548`) and the `DockOverlay` invocation wiring (`chat.tsx:2504-2645`), passing `registerQuoteTarget` into each Practice dock.
   - Re-export `DockOverlay` from `components/chat.tsx` so existing imports do not break.

---

## 4. Stage 2 — Epistemic Warrant Specification

### 4.1 New Pure Core Module: `src/core/warrant.ts`

Browser-safe (zero `node:*` imports). Derives epistemic state purely from `LhMessage[]` + `PlanTree`:

```ts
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
```

**Exact fold rules in `foldWarrantLedger(messages, tree)`:**
1. **Topology classification:** For each `node ∈ tree.nodes`:
   - `inDegree = edges.filter(e => e.to === node.id).length`
   - `outDegree = edges.filter(e => e.from === node.id).length`
   - `role = inDegree === 0 ? "foundation" : (inDegree >= 2 || outDegree === 0) ? "synthesis" : "derived"`
2. **Phase & plan confirmation (`planConfirmed`):**
   - Tracks `phase` identically to `phaseAt3Lh`.
   - `planInitCount` increments on each clean `plan_init` result (`!isError && details.ok !== false`).
   - On the first `plan_init`, `planConfirmed = false`. It flips to `true` as soon as any subsequent `role === "user"` message appears (or if `phase === "teach"` already). Mid-lesson `plan_init` rewrites while `phase === "teach"` keep `planConfirmed = true`.
3. **Prose tracking (`proseSinceLastQuestion`):**
   - Reset `proseSinceLastQuestion = false` whenever any `QUESTION_TOOLS` call's `toolResult` lands.
   - Set `proseSinceLastQuestion = true` whenever an assistant message (`stopReason !== "error" && stopReason !== "aborted"`) emits non-empty `text` or a clean `send_to_user` call.
4. **Pending/resolved `explain` & `recall` closure (`unresolvedExplainCallId`):**
   - When a `toolResult` for `explain` or `recall` arrives with `!isError && !details?.dismissed`, set `unresolvedExplainCallId = result.toolCallId`.
   - When a subsequent clean assistant tool call (`quiz`, `explain`, `probe`, `recall`, `probe_done`) carries `priorVerdict?: "solid" | "fragile" | "missed"`, clear `unresolvedExplainCallId = null` and apply the verdict to the `explain` call's `nodeId` (if teach-phase).
5. **Check outcomes → `warrant` transitions:**
   - `quiz` (`type: "check"`):
     - `dismissed === true` → `stepStage = "idle"` (no warrant change).
     - `dontKnow === true || correct === false` → `warrant = "repairing"`, `unresolvedMisses++`.
     - `correct === true && confidenceTouched === true && confidence <= Math.max(50, 100 / Math.max(2, optionCount))` → `warrant = "fragile"` (needs 1 reinforcing check).
     - `correct === true` otherwise → `passedChecks++`; `unresolvedMisses = 0`; `warrant = "warranted"` (for `"synthesis"` nodes, mark `synthesisVerified = true` once prerequisites are warranted and ≥1 check passed).
   - `code-exercises`: `passed === true` → `warranted`; `passed === false` → `repairing`.
   - `quiz` / `explain` with `type: "predict"`: sets `stepStage = "predicted"` only; **never** changes `warrant` to `"repairing"` or `"warranted"`.
6. **`warrantedMessageIds`:**
   - If `!tree || tree.nodes.length === 0`, return `warrantedMessageIds: null`.
   - Otherwise, associate each assistant message that contains user-facing prose (`userFacingTextOf(...).length > 0`) with its active/tagged `nodeId` episode. Include `message.id` in `warrantedMessageIds` iff its associated node has `warrant === "warranted"` (plus pre-teach confirmed plan prose).
7. **`formatWarrantLedgerForPrompt(ledger)`:**
   - Emits a compact, compaction-proof markdown block listing each node's `[warrant]`, `role`, `prerequisites`, and any `repairing`/`fragile` flags (highlighting `[SYNTHESIS — verify joint derivation from: ...]` on `synthesis` nodes).

---

### 4.2 New Runtime Gate: `src/agent/warrant-gate.ts`

`makeWarrantGate(ctx: WarrantGateContext): ToolCallHooks`:
- Runs in `beforeToolCall` / `afterToolCall` on active Prober/Teacher runs (`ctx !== undefined && opts.tools === undefined`).
- Maintains turn-local `questionPosedInTurn` (tracks `AssistantMessage` reference; resets when `assistantMessage` changes) and `deliveredProseInMessage = new WeakSet<AssistantMessage>()`.
- **Enforced invariants (all return `{ block: true, reason }` with actionable recovery instructions):**
  - **G1 (Single Question Per Turn):** If `QUESTION_TOOLS.includes(toolCall.name)` and `questionPosedInTurn` is already true for this `assistantMessage`, block: `"Only ONE question tool call per turn is allowed. Wait for the learner's answer before asking the next question."`
  - **G2 (Plan Confirmation Pause):** On `quiz`/`explain`/`code-exercises`, if `ledger.phase === "plan" && !ledger.planConfirmed`, block: `"Plan was just initialized — end your turn now so the learner can confirm or adjust the plan before teaching begins."`
  - **G3 (DAG Prerequisite Warrant):** On `quiz`/`explain`/`code-exercises` for `nodeId = v`, check every `(u --> v) ∈ tree.edges`. If any prerequisite `u` has `ledger.nodes.get(u)?.warrant !== "warranted"`, block: `"Prerequisite '${u}' is currently '${warrant}', not yet warranted. Verify '${u}' with a non-fragile check first, or call plan_init to restructure/prune skipped prerequisites."`
  - **G4 (Provider-Agnostic Prose-Before-Check & `priorVerdict`):**
    - If `ledger.unresolvedExplainCallId !== null` and `QUESTION_TOOLS.includes(toolCall.name)` or `toolCall.name === "probe_done"`, and `!toolCall.arguments?.priorVerdict`, block: `"Provide \`priorVerdict\` ('solid' | 'fragile' | 'missed') grading the learner's preceding free-recall answer before posing the next question or concluding."`
    - On `quiz(type: "check")`, `explain(type: "check")`, or `code-exercises`: if `!ledger.proseSinceLastQuestion && !deliveredProseInMessage.has(assistantMessage) && !hasNonEmptyTextBlock(assistantMessage)`, block: `"Deliver your teaching explanation in visible prose (or send_to_user) before calling a check or code exercise."`
  - **G5 (Probe Evidence Floor):** In `prober` kind, on `probe_done`: if `record.messages.some(m => m.role === "user")` and `ledger.probeAnsweredCount === 0 && !ledger.usedGraphLookup`, block: `"Ask and resolve at least one diagnostic probe/recall/ask question (or inspect prior-session graph strands) before calling probe_done."`

---

### 4.3 Stage 2 Integration Deltas

1. **`src/core/question-core.ts` & `src/core/contracts/probe.ts`:**
   - Add optional `priorVerdict` (`Type.Optional(Type.Union([Type.Literal("solid"), Type.Literal("fragile"), Type.Literal("missed")]))`) to `quizInputObject`, `explainInputObject`, `probeQuizInputSchema`, `explainInputBase`, and `probeDoneInputSchema`.
2. **`src/core/mistakes.ts`:**
   - Pair `explain`/`recall` `toolResult`s with the subsequent `priorVerdict` argument; emit a `MistakeDraft` when `priorVerdict === "missed"`.
3. **`src/agent/teacher-agent.ts` (L246–L322, L434–L455):**
   - In `createProberAgent` and `createTeacherAgent`: when `ctx !== undefined && opts.tools === undefined`, create `warrantGate = makeWarrantGate(...)` and compose it in `beforeToolCall` / `afterToolCall` alongside `narrationHooks` and `questionLedger`.
   - In `createTeacherAgent`: compute `foldWarrantLedger(record.messages, record.tree)` and pass `formatWarrantLedgerForPrompt(ledger)` as `extraPromptSection` into `baseAgentOptions`.
4. **`src/core/compaction.ts` (L386–L402, `planTreeToText`):**
   - Compute `foldWarrantLedger(messages, tree)` and render `[${status} | warrant: ${warrant}]` per node so post-compaction summaries never misreport failed prerequisites as completed.
5. **`src/agent/tools.ts` (L467–L552) & `src/server/chat-handler.ts` (L968–L980):**
   - Add optional `graphStore?: GraphStore` to `TeacherToolContext`. When present, register `proberGraphTools({ chatStore: ctx.chatStore, graphStore: ctx.graphStore })` in `createTeacherTools` (wired from `chat-handler.ts` when `graphToolsEnabled(effective)`).
6. **`src/core/coverage.ts` (L115–L150), `src/server/turn-service.ts` (L109–L144) & `src/agent/subagents/extraction.ts` (L772, L1076–L1106):**
   - Add optional `eligibleMessageIds?: ReadonlySet<string>` parameter to `coverageOf` (skip slots whose `message.id` is not in `eligibleMessageIds` when provided) and `runExtraction(chatId, opts?: { eligibleMessageIds?: ReadonlySet<string> })`.
   - In `triggerExtraction` (`turn-service.ts`), when `record.tree?.nodes.length`, compute `ledger = foldWarrantLedger(record.messages, record.tree)` and pass `{ eligibleMessageIds: ledger.warrantedMessageIds }` to `coverageOf` and `extraction.runExtraction`. Manual `"Extract now"` callers omit `opts` and remain unrestricted.
7. **`docs/teaching-methodology.md`:**
   - Append **§9a. Epistemic Warrant (Exposure ≠ Hold)** documenting the four warrant states, foundation vs derived entry, synthesis checks at joins/sinks, and warrant-gated traversal/graph extraction.
8. **`components/plan-block.tsx` (optional cosmetic polish):**
   - Derive passive `warranted` (solid check accent) / `repairing` (amber ring) styling from `foldWarrantLedger` with zero learner interaction changes.

---

## 5. Existing Test Pins & Critical Pitfalls (Do Not Break)

1. **`tests/question-tools.test.ts` (L93–L108):** Calls `teachQuizToolFor({ chatId, chatStore })` directly with empty `messages` and `nodeId: "expressions"` despite edge `arith -> expressions`. **Must stay green** because G1–G5 live in `warrant-gate.ts` (`createTeacherAgent` hook), NOT inside `teachQuizToolFor`.
2. **`tests/probe-done.test.ts` (L73–L91):** Calls `probeDoneTool` directly on empty `messages`. **Must stay green** because G5 lives in `warrant-gate.ts` and only triggers when `record.messages` has user messages.
3. **`tests/chat-flow.test.ts` (L86–L108):** Uses `createTeacherAgent(undefined, ...)` (no `ctx`) emitting prose-less `quiz(type: "check")`. **Must stay green** because `WarrantGate` activates only when `ctx !== undefined && opts.tools === undefined`.
4. **`tests/narration-guard.test.ts` (L46–L49):** Pins exact string constants `SEND_TO_USER_DELIVERY_RULE`, `NARRATION_BLOCK_REASON`, and `narrationGuardApplies`. Keep `src/agent/narration-guard.ts` exports verbatim.
5. **`tests/mistakes.test.ts` (L62–L95):** Uses `questionType: undefined` on `q1`/`q3`. Only exclude strict `a.questionType === "predict"`.
6. **`tests/extraction.test.ts` (L52–L58):** Pins `EXTRACTION_CORE` / `EXTRACTOR_INSTRUCTIONS` and runs `pipeline.runExtraction(chatId)` on chats with no `PlanTree`. Keep prompt constants verbatim and only filter when `eligibleMessageIds` is explicitly passed.
7. **`tests/phases.test.ts` & `tests/plan-tree.test.ts`:** Do NOT change `phaseAt3`, `phaseAt3Lh`, `derivePlanStatuses`, or `createTree` contracts.

---

## 6. Verification Plan & Falsifiable Test Cases

### Stage 1 Verification
- **New/updated tests:**
  - `tests/question-core.test.ts`: `compactAnswerForModel` preserves `confidenceTouched: false`.
  - `tests/mistakes.test.ts`: `questionType: "predict"` (wrong & `dontKnow`) produces `[]`; `code-exercises` with `passed: false` produces a mistake.
  - `tests/review-events.test.ts`: `practice_check`, `practice_match`, and `practice_code` emit `ReviewEvent`s on conclude.
  - `tests/practice-summary.test.ts`: LaTeX in `area`/`note` is repaired via `repairMathForDisplay` and rendered with `<ToolContentResponse>`.
  - `tests/practice-ledger.test.ts`: `topic`-tagged untagged retests only clear matching topics; `action: "ask"` does not increment `attempts` or `hints`.
  - `tests/practice-v2-flow.test.ts`: Non-empty `"Why?"` on a first-try structured pass skips auto-conclude and runs a Practice agent turn; `PracticeMatchDock` hides per-item red/green borders on miss.
  - `tests/session-outline.test.tsx`: `extractSessionQuestions` indexes Practice pose cards with outcome badges.
- **Commands:** `npm run typecheck && npm run test:agent`

### Stage 2 Verification
- **New test files:**
  - `tests/warrant-ledger.test.ts`: Topology role assignment (`foundation`/`derived`/`synthesis`), `confidenceTouched` fragile downgrade, `priorVerdict` closure, `warrantedMessageIds` span mapping, compaction `planTreeToText` warrant display.
  - `tests/warrant-gate.test.ts`:
    - **G1:** Parallel `[quiz, quiz]` batch in one turn → 2nd blocked.
    - **G2:** Same-turn `[plan_init, quiz]` before learner reply → `quiz` blocked.
    - **G3:** Edge `a --> b` with `a` `repairing`/`upcoming` → `quiz(nodeId: "b")` blocked; `plan_init` pruning `a` unblocks `b`.
    - **G4:** Non-Claude engine (`google/gemini-4-neon`) calling `quiz(type: "check")` with empty prose → blocked; `explain` answer followed by `quiz` without `priorVerdict` → blocked; supplying `priorVerdict: "missed"` sets node `repairing` and records a `MistakeDraft`.
    - **G5:** `createProberAgent` on `[newUserMessage("Teach me SVD")]` calling `probe_done` with 0 answers → blocked.
  - `tests/warrant-extraction.test.ts`: `triggerExtraction` with a `PlanTree` buffers unchecked / `dontKnow` node prose (0 nodes merged) until a non-fragile `check` passes, while manual `runExtraction(chatId)` still extracts all uncovered prose.
- **Commands:** `npm run typecheck && npm run lint && npm run test:agent`

---

## 7. Honest Floor (Irreducible Ceilings — Do Not Over-Engineer)

1. **Free-recall semantic equivalence vs. zero logistics:** `WarrantGate` enforces `priorVerdict` emission, but judging whether paraphrased prose matches `correctAnswer` remains bounded by the grading LLM's semantic reasoning without forcing rigid learner DSLs.
2. **Confident parametric hallucinations:** `WarrantGate` guarantees internal pedagogical coherence, not external domain truth if the model asserts a falsehood with zero subjective uncertainty.
3. **Intra-session active priming vs. durable FSRS retrieval:** A session `check` (even a join/sink synthesis check) tests active working-memory derivation; long-term retention across time/interference belongs to FSRS-6 Practice (`src/core/review.ts`), now seeded cleanly via warrant-gated Graph extraction.
