# Twig Inline SVG Feature — Deep Analysis & Implementation Spec

> **Purpose:** Engineering audit and step-by-step improvement blueprint for Twig's inline SVG (` ```svg `) feature and its relationship with `visual` and `demo` artifacts. Written as a self-contained implementation guide for a coding agent running inside a harness.
>
> **Status:** Implemented on this branch (owner executed after the grill). Commits: `83d27e0d` WS2 (bare-`&` + duplicate deletion), `a3f82b18` WS3 (prompt tightening), `40586660` WS1+WS4 (shared `InlineSvgFigure`, `chartSize` fix, practice parity, invert/PNG/escalation). §0 decisions below governed the implementation.
> **Branch:** `feat/inline-svg-improvements`

## 0. Decisions Locked (Owner Grill)

These override the original spec where they conflict. Implementation must follow this section.

| # | Decision | Locked choice |
| :--- | :--- | :--- |
| D1 | Branch scope now | **Plan update only.** No code in this commit. Implementation follows later, on explicit instruction, in the §6 commit sequence. |
| D2 | Duplicate `lib/svg-image-source.ts` | **Delete it.** `src/core/svg-source.ts` is the sole implementation (the copy `SvgImage` uses via `@/src/core`). Implementation commit must re-grep for any importer of `lib/svg-image-source` / `@/lib/svg-image-source` before deleting; deletion ships in the WS2 commit. |
| D3 | Math-unit viewBoxes | **Prefer px, keep fallback.** Prompt requires a pixel-scale viewBox (`300–520` units wide, `font-size` 13–15), but do **not** outright forbid math-unit viewBoxes. Keep `figureDisplayWidth()` scaling (`<100` units → `360px`) as a safety net for legit unit-circle diagrams. |
| D4 | Light/dark hardcoded fills (WS2B) | **Always invert toggle.** Show a lightweight invert toggle on the shared figure whenever `!inControl` (local state, `InvertDiscIcon` + `invert(1) hue-rotate(180deg)`, same treatment as `VisualOutputCard`). **Drop** the `hasExplicitLightBackground()` detection heuristic — no detector, no false positives. |
| D5 | Escalation buttons (WS4) | **Chat context only.** "Fix figure" / "Explore as interactive demo" render only when `ChatActionsContext` is present (and `!inControl`), using the spec's `sendText` strings verbatim (§4 WS4). Do not add new mounting in readings/answered surfaces for this branch. |
| D6 | Shared component location (WS1B) | **New shared file** `components/artifacts/inline-svg-figure.tsx`. It owns the seams `SvgFigure` needs today (streaming-incomplete flag, session overlay, `inControl` detection) as props/internal logic; `md-blocks.tsx` delegates to it. Existing testids (`md-svg`, `md-svg-expand`, `md-svg-source`) and markup behaviour must be preserved. |
| D7 | Practice fullscreen | **Required.** Practice figures get the same stage-ink fullscreen overlay as inline figures (`prepareSvgFigure(source, FIGURE_STAGE_INK)` + overlay open). If the overlay context is absent, degrade gracefully (no expand button) rather than failing. |
| D8 | Prompt work (WS3) | **Tighten existing, do not rewrite.** Much of WS3 already landed (see §3 Defect 7 correction). Keep the landed pairing language in `40-formatting.md`, `50-demos.md`, `20-teaching.md:30`, and `jobs.ts` `DEMO_DESCRIPTION`; add only the missing pieces listed in WS3 below. Test-pinned substrings stay verbatim. |
| D9 | Bare-`&` technique (WS2A) | Extend the **existing tokenizer** in `svgImageSource()` (which already copies comments/CDATA/PIs verbatim) rather than adding the spec's standalone regex — the standalone regex would also rewrite entities inside comments/CDATA. Idempotency is a hard acceptance test. |

## 1. Current Architecture Map

Twig currently has **four distinct SVG paths** across the codebase. Before changing anything, understand how they differ and which security/rendering invariants must stay intact.

| Path | Entry Point | Server Validation | UI Renderer | Theme Handling | Security Boundary |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Inline Markdown ` ```svg `** | `components/md-blocks.tsx` (`MarkdownCode` → `SvgFigure`) | None (blind one-shot from LLM) | `prepareSvgFigure()` + `SvgImage` | Injects `useThemeInk()` (`color` + default `fill: currentColor`) | Inert `<img src="data:image/svg+xml,...">` |
| **2. Question `figure` (`quiz` / `explain`)** | `src/agent/tools.ts` → `components/question-dock.tsx` / `answered-card.tsx` | `figureProblems()` (`sanitizeSvg` + `Resvg` parse check, cap `FIGURE_MAX_CHARS`) | Question figure renderer | Depends on host surface | Sanitized + `SvgImage` |
| **3. Practice `practice_check` `svg`** | `src/agent/tools/practice.ts` → `components/practice-cards.tsx:100`, `practice-check-dock.tsx:160` | `figureProblems()` (`sanitizeSvg` + `Resvg` parse check) | **Raw `<SvgImage svg={parsed.svg} />`** (bypasses `prepareSvgFigure`) | **Broken on dark themes** (no `useThemeInk` or `color` injection) | Sanitized + `SvgImage` |
| **4. Async `visual` sub-agent** | `src/agent/subagents/visual-maker.ts` → `components/artifacts/visual-card.tsx` (`VisualOutputCard`) | Headless Chromium `renderSvg` + vision inspection loop (`maxIterations: 8`) | `VisualOutputCard` + `SvgImage` | White backing (`bg-white`) + persisted `invert(1) hue-rotate(180deg)` toggle | `sanitizeSvg` + sandboxed Chromium + `SvgImage` |

### Non-Negotiable Invariants (Do Not Break)
1. **Never inject generated SVG directly into the app DOM** (no `dangerouslySetInnerHTML` for user/model SVGs). Every SVG must render inside `SvgImage` (`<img src="data:image/svg+xml;charset=utf-8,...">`) so scripts, external fetches, CSS rules, and duplicate `<defs>` IDs cannot leak into the app.
2. **Never add JavaScript or interactivity to inline ` ```svg ` blocks.** Interactivity belongs exclusively to `demo` (sandboxed `<iframe sandbox="allow-scripts">` with no-network CSP).
3. **Preserve `inControl` suppression in `SvgFigure` (`components/md-blocks.tsx:254-258`).** When an inline SVG renders inside a `<button>` or `<a>` (such as a quiz option), no corner action buttons may nest inside it.
4. **Preserve pinned prompt assertions in `tests/svg-figure.test.tsx:130-137`:**
   - `src/agent/prompts/shared/40-formatting.md` MUST retain the exact substrings:
     - `write an \`\`\`svg fenced block. It renders as a real picture, both in messages and inside question text`
     - `Do not draw ASCII-art diagrams`
   - `src/agent/prompts/teacher/50-demos.md` MUST retain the exact substring:
     - `any figure inside a question, can be an inline \`\`\`svg block`
5. **Do not mutate stored SVG bytes** during display-only repairs (`svgImageSource` and `prepareSvgFigure` must remain pure, idempotent display transforms).

---

## 2. What Is Currently Good (Keep As-Is)

- **Clean `<img>` isolation boundary (`components/artifacts/svg-image.tsx`):** Zero DOM/CSS/ID pollution, zero script execution, and `draggable={false}` so panning in fullscreen overlay works smoothly.
- **Theme-ink injection (`components/svg-figure.ts`):** `useThemeInk()` observes `document.documentElement` (`class`, `style`) via `MutationObserver` and injects `SAFE_INK`-validated `svg{color:...}` plus `svg:not([fill]):not([style*="fill"]){fill:currentColor}` into the rendered image document.
- **Graceful streaming & error fallback (`components/md-blocks.tsx:246-278`):** Shows a spinner while `useIsCodeFenceIncomplete()` is true, caps raw source at `SVG_FIGURE_MAX_CHARS` (`40_000`), and falls back cleanly to an XML `CodeFence` (`data-testid="md-svg-source"`) if `prepareSvgFigure()` returns `null` or the browser fires `onError`.
- **White-stage fullscreen viewer (`components/md-blocks.tsx:289-294`, `components/session-overlay.tsx`):** Re-prepares the SVG with `FIGURE_STAGE_INK` (`#1f2328`) when opening the pan/zoom fullscreen overlay so dark-theme figures stay crisp on the white stage.
- **Strong existing unit test coverage:** `tests/svg-figure.test.tsx`, `tests/svg-image.test.tsx`, and `tests/svg-sanitize.test.ts` cleanly test pure helpers, SSR markup, mounted DOM behavior, and security boundaries.

---

## 3. What Is Currently Lacking or Broken

### Defect 1 — `practice_check` SVGs Bypass `prepareSvgFigure` and Break on Dark Themes
- **Files:** `components/practice-cards.tsx:98-102`, `components/practice-check-dock.tsx:158-162`
- **Problem:** Both render `<SvgImage svg={parsed.svg} />` directly without `prepareSvgFigure`, `useThemeInk`, `figureDisplayWidth`, `onError` fallback, or fullscreen expand.
- **Impact:** Any `practice_check` diagram using `currentColor` or relying on SVG's default black fill becomes invisible or nearly unreadable on dark themes. It also lacks width capping and error recovery.

### Defect 2 — `chartSize()` Fails on Single-Quoted or Comma-Separated `viewBox`
- **File:** `components/session-overlay.tsx:59-75`
- **Problem:** Line 60 uses:
  ```ts
  /<svg[^>]*\bviewBox="([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)"/
  ```
  Valid SVG allows single quotes (`viewBox='0 0 400 240'`) and comma/whitespace separators (`viewBox="0, 0, 400, 240"`). When a model emits either, `chartSize()` misses the `viewBox` and falls back to `{ w: 600, h: 400 }`, causing distorted sizing in both `SvgFigure` and `MermaidOverlay`.

### Defect 3 — Bare Unescaped `&` in SVG Text/Attributes Crashes the Entire Figure
- **File:** `src/core/svg-source.ts:4-21`
- **Problem:** `svgImageSource()` repairs missing `xmlns` and `&nbsp;`, but does not escape stray bare `&` characters (e.g., `<text>R & L Circuit</text>` or `<text>P & Q</text>`). Because `data:image/svg+xml` is parsed strictly as XML, a single bare `&` triggers `img.onError` and dumps the entire SVG as raw XML code.

### Defect 4 — The LaTeX-in-SVG Prompt Contradiction
- **File:** `src/agent/prompts/shared/40-formatting.md:5-11`
- **Problem:** Line 5 instructs: *"Math should be written in LaTeX everywhere text renders: formulas, symbols, and even single variables."* Line 11 then introduces ` ```svg ` without clarifying that **KaTeX does not run inside `<svg>` `<text>` nodes**.
- **Impact:** Models frequently write `<text>$V_{rms}$</text>` or `<text>\omega L</text>`, rendering ugly literal `$` and `\` symbols in diagrams.

### Defect 5 — Hardcoded Light/Dark Fills and Math-Unit Typography Blowup
- **Files:** `components/svg-figure.ts:21-28`, `components/svg-figure.ts:46-48`
- **Problem A (Theme clashes):** If a model adds `<rect width="100%" height="100%" fill="#ffffff"/>` or `stroke="#000"`, `prepareSvgFigure`'s root `color` rule cannot override explicit attributes. Unlike `VisualOutputCard`, `SvgFigure` has no invert toggle to rescue unreadable figures.
  - **Resolution (D4):** always-available invert toggle on the shared figure; no background-detection heuristic.
- **Problem B (Math-unit scaling):** `figureDisplayWidth()` scales any viewBox narrower than `MATH_UNITS_BELOW` (`100`) up to `360px`. If a model uses a unit-circle viewBox (`-1.2 -1.2 2.4 2.4`) while still following `40-formatting.md`'s `font-size="14"`, text renders at ~2,000px.
  - **Resolution (D3):** prompt requires pixel-scale viewBoxes, but the `figureDisplayWidth` scaling stays as a safety net — do not forbid math-unit viewBoxes outright.

### Defect 6 — Missing Export & Feedback-Loop Parity with `visual` and `demo`
- **File:** `components/md-blocks.tsx:279-301`
- **Problem:** `SvgFigure` only exposes Copy Source and Fullscreen (both `opacity-0 group-hover/md:opacity-100`, which is hard to discover on touch/trackpad). It lacks:
  - Safe **PNG download** (already implemented in `components/artifacts/download.ts` as `svgToPng`).
  - A **"Fix figure" / "Make interactive demo"** recovery/escalation button (analogous to `DemoErrorChip`'s *"Send to teacher"* button in `components/artifacts/demo-card.tsx:246-254`).

### Defect 7 — Why Inline SVG Cannibalizes `demo` (and `visual`) — PARTIALLY FIXED, verify before touching
- **Files:** `src/agent/prompts/shared/40-formatting.md`, `src/agent/prompts/teacher/50-demos.md`, `src/agent/prompts/teacher/20-teaching.md:30`, `src/agent/tools/jobs.ts`
- **⚠️ Correction (verified on current tree, commit `75486e83` "pair inline SVG snapshots with interactive demo dispatches"):** the original diagnosis is now largely mitigated. Re-read these files before editing; do not duplicate landed guidance:
  - `40-formatting.md:11` (last sentence) already pairs static SVG with `demo` instead of substituting.
  - `50-demos.md:5` already states inline ` ```svg ` and `demo` "do different jobs and work best together," including the setup-bridge pairing; line 21 already covers hold-quiz-until-demo-lands.
  - `20-teaching.md:30` already rewrites the old finish-before-check incentive into dispatch-during-explanation with hold-or-check-now options.
  - `jobs.ts:118` `DEMO_DESCRIPTION` already says an inline ` ```svg ` "does not replace `demo` — pair both when helpful."
- **Root causes that remain:**
  1. **Sync vs. Async friction:** Inline ` ```svg ` is synchronous and finishes cleanly inside the current turn. `demo` is async fire-and-forget, so the substitution incentive still exists even with the guidance above.
  2. **Missing formal decision rule:** there is no labeled 3-tier ladder, no ≤15-primitive scope cap for inline SVG, and no explicit "reserve `visual` for precision-critical figures" sentence in `VISUAL_DESCRIPTION` (`jobs.ts:121-127`).
  3. **Missing guardrails:** no-LaTeX-in-SVG rule (Defect 4) and no "never draw a solid white background `<rect>`" warning yet.

---

## 4. Prioritized Implementation Plan

Implement these workstreams **in order**. Run the test suite after each workstream before moving to the next.

### Workstream 1 — Unify SVG Rendering Across Practice & Fix `chartSize()` (High Priority, Low Risk)

#### 1A. Fix `chartSize()` in `components/session-overlay.tsx`
- Update the `viewBox` regex in `chartSize(svg: string)` (around line 60) to accept:
  - Single or double quotes (`["']`)
  - Whitespace and/or comma separators (`[\s,]+`)
  - Optional leading/trailing whitespace inside the attribute value
- Suggested pattern:
  ```ts
  const m = /<svg\b[^>]*\bviewBox\s*=\s*["']\s*([\d.eE+-]+)[\s,]+([\d.eE+-]+)[\s,]+([\d.eE+-]+)[\s,]+([\d.eE+-]+)\s*["']/i.exec(svg);
  ```

#### 1B. Extract & Reuse `InlineSvgFigure` for Practice Cards and Docks
- **Locked (D6):** create a new shared component `components/artifacts/inline-svg-figure.tsx` that encapsulates:
  - `useThemeInk(holderRef)`
  - `prepareSvgFigure(source, ink)`
  - `figureDisplayWidth(chartSize(svg).w)` max-width cap
  - `SvgImage` with `onError` → fallback source view
  - Optional corner controls (`showControls = true`, disabled when inside a button/control)
  - Seams for today's `SvgFigure` coupling: streaming-incomplete flag (spinner vs source fallback), session overlay (fullscreen), and `inControl` detection (`closest("button, a, [role='button']")`)
- `md-blocks.tsx` `SvgFigure` then delegates to the shared component, preserving testids `md-svg` / `md-svg-expand` / `md-svg-source` and current markup/behaviour. Do not break the `inControl` suppression (Invariant 3).
- Replace the raw `<SvgImage svg={parsed.svg} />` calls in:
  - `components/practice-cards.tsx` (around line 100)
  - `components/practice-check-dock.tsx` (around line 160)
- **Acceptance criteria:** Practice check SVGs using `currentColor` or default fill render visibly on dark themes, respect natural width capping, open in fullscreen on click (**required**, D7 — stage-ink overlay; graceful no-button degradation only when the overlay context is absent), and fall back gracefully if malformed.

---

### Workstream 2 — Harden XML Repair & Dark-Mode Resilience (High Priority, Low Risk)

#### 2A. Escape Stray Bare `&` in `src/core/svg-source.ts`
- Extend `svgImageSource(svg: string)` so that outside comments (`<!--...-->`), CDATA (`<![CDATA[...]]>`), and processing instructions (`<?...?>`), any bare `&` that is **not** part of a valid XML entity (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&#123;`, `&#x1F;`) is replaced with `&amp;`:
  - Keep `&nbsp;` → `&#160;` conversion first (or inside the same pass).
  - **Locked technique (D9):** implement inside the existing tokenizer pass (which already copies comments/CDATA/PIs verbatim and consumes quoted attribute values), e.g. a negative-lookahead entity check applied to text/attribute segments — **not** a standalone global regex, which would also rewrite `&` inside comments/CDATA.
- **Important:** Preserve idempotency (`svgImageSource(svgImageSource(x)) === svgImageSource(x)`) and verify all existing tests in `tests/svg-image.test.tsx` still pass untouched.
- **Locked cleanup (D2):** in this same commit, delete the dead duplicate `lib/svg-image-source.ts` (byte-identical, no importers) after a final grep for `lib/svg-image-source` / `@/lib/svg-image-source`. `src/core/svg-source.ts` remains the single implementation.

#### 2B. Always-On Invert Toggle for Theme-Clashing Fills
- **Locked (D4):** do **not** build `hasExplicitLightBackground()` detection. Instead, the shared `InlineSvgFigure` (WS1B) always exposes a lightweight local-state invert toggle in its hover corner when `!inControl`, reusing `InvertDiscIcon` (`components/artifacts/invert-disc.tsx`) and the `invert(1) hue-rotate(180deg)` filter treatment from `VisualOutputCard` (`components/artifacts/visual-card.tsx:126`).
- The toggle is display-only local state; stored SVG bytes are never mutated (Invariant 5).
- Keep `prepareSvgFigure(source, ink)` backwards-compatible with all existing tests in `tests/svg-figure.test.tsx`.

---

### Workstream 3 — Prompt & Tool Doctrine: Tighten Existing 3-Tier Ladder + Demo Synergy (Highest Impact)

This workstream makes inline ` ```svg ` **complement** `demo` and `visual` instead of cannibalizing them.

**Locked approach (D8): tighten, don't rewrite.** The pairing/setup-bridge/hold-quiz guidance and the `DEMO_DESCRIPTION` sentence already landed (see Defect 7 correction). Re-read `40-formatting.md`, `50-demos.md`, `20-teaching.md:30`, and `jobs.ts` first and only add the missing pieces below — deduplicate ruthlessly rather than pasting the original spec wording over landed text.

#### 3A. Update `src/agent/prompts/shared/40-formatting.md`
Keep the two test-pinned sentences verbatim (`write an \`\`\`svg fenced block. It renders as a real picture, both in messages and inside question text` and `Do not draw ASCII-art diagrams`), keep the landed final pairing sentence, and tighten the SVG paragraph to add only:
1. **No LaTeX inside SVG:** Explicitly state: *"Never write LaTeX (`$...$`, `\frac`, `\omega`) inside `<svg>` `<text>` tags—KaTeX does not run inside SVG images. Use plain Unicode (`ω`, `θ`, `φ`, `∠`, `√`, `±`, `²`, `→`) and `<tspan dy="...">` for subscripts/superscripts."*
2. **Pixel-scale viewBox (D3):** Require a pixel-scale `viewBox` (`0 0 W H` with `W` between `300` and `520`, matching `font-size="13"`–`"15"`). Do **not** add an outright ban on math-unit viewBoxes; the code-side scaling fallback stays.
3. **Theme safety:** Remind the model never to draw a solid white background `<rect>` and to use `currentColor` for primary strokes/text plus the 4 theme-safe accents (`#3b82f6`, `#f59e0b`, `#10b981`, `#ef4444`).
4. **Hard scope cap (new):**
   - Limit inline ` ```svg ` to **simple static snapshots** (chalkboard sketches: circuit schematics, free-body diagrams, single triangles/phasors, quick quiz figures — roughly ≤ 15 primitives).
   - The negative trigger protecting `demo`/`visual` already exists in landed text; only strengthen it if the ≤15 cap sentence needs a one-clause pointer, don't duplicate the paragraph.

#### 3B. Update `src/agent/prompts/teacher/50-demos.md`
Keep the test-pinned substring (`any figure inside a question, can be an inline \`\`\`svg block`) and the landed pairing/setup-bridge/hold-quiz language. Add only:
1. **The labeled 3-Tier Decision Rule** near the top of `50-demos.md` (the landed text states the distinction in prose; this adds the labels):
   - **Inline ` ```svg ` (Chalkboard Sketch):** Static, simple (≤ ~15 primitives), instant. Use for schematics, FBDs, single triangles, notation setup, and quiz figures.
   - **`visual` (Textbook Plate):** Static, high-precision, render-verified. Use for exact function plots, multi-curve comparisons, dense coordinate geometry, or annotating learner images.
   - **`demo` (Lab Bench):** Dynamic, interactive, tested. Use whenever sweeping a parameter, animating a process, or manipulating a system teaches the core concept.
2. No other changes — the Setup-Bridge pattern and async-check clarification already landed; verify wording still matches §3 (Defect 7) and leave them alone.

#### 3C. Update `src/agent/tools/jobs.ts`
- `DEMO_DESCRIPTION`: **already done** (`jobs.ts:118` — "an inline ` ```svg ` does not replace `demo` — pair both when helpful"). Verify only; do not edit unless wording drifted.
- Add one crisp distinguishing sentence to `VISUAL_DESCRIPTION` (`jobs.ts:121-127`): *"Use inline ```svg for quick simple sketches; reserve `visual` for complex or precision-critical static figures that need visual render verification."*

---

### Workstream 4 — UX Parity & One-Click Escalation on `SvgFigure` (Medium Priority)

In the shared `InlineSvgFigure` (`components/artifacts/inline-svg-figure.tsx`, WS1B) — so `md-blocks` delegation inherits it — when `svg && !inControl`. **Locked (D5):** escalation buttons render only when `ChatActionsContext` is present; do not add new mounting in readings/answered surfaces in this branch.
1. **Add PNG download alongside Copy Source:**
   - Reuse `svgToPng` + `downloadFile` from `components/artifacts/download.ts`.
   - Always pass `prepareSvgFigure(source, FIGURE_STAGE_INK)` into `svgToPng(...)` so exported PNGs render dark ink on white background regardless of active UI theme.
2. **Add optional "Make interactive" / "Fix figure" escalation buttons (when `ChatActionsContext` is available):**
   - Check `const actions = useContext(ChatActionsContext);`
   - When `actions` is present (i.e., inside an active chat session, not static previews/read-only views):
     - **Fix / verify button** (e.g., subtle wrench/refresh icon, tooltip `"Ask teacher to fix figure"`): calls `actions.sendText("The inline figure above has a visual/geometry issue—please fix it or rebuild it with visual.")`
     - **Promote to demo button** (e.g., subtle sliders/play icon, tooltip `"Explore as interactive demo"`): calls `actions.sendText("Can you build an interactive demo for the inline figure above so I can sweep its parameters?")`
   - Keep corner buttons compact and accessible on touch devices (`opacity-60 sm:opacity-0 sm:group-hover/md:opacity-100 focus-within:opacity-100`).

---

## 5. Verification & New Tests to Add

After each workstream, run (repo runner uses the `tsx` loader — plain `node --test` on `.tsx` files does not work):

```bash
NODE_ENV=test node --import tsx --test tests/svg-figure.test.tsx tests/svg-image.test.tsx tests/svg-sanitize.test.ts tests/demos.test.tsx
npm run typecheck
npm run lint
```

Run the full `npm test` before pushing any implementation commit.

### Required New Test Cases
1. **`tests/svg-image.test.tsx`:**
   - `svgImageSource()` escapes bare `&` in text (`<text>R & L</text>` → `<text>R &amp; L</text>`) and attributes (`aria-label="P & Q"`), while leaving valid entities (`&amp;`, `&#160;`, `&#x20;`), comments, CDATA, and PIs untouched, and remains idempotent.
2. **`tests/svg-figure.test.tsx`** (and `tests/demos.test.tsx` for `chartSize`, where its existing tests live):
   - `chartSize()` parses single-quoted `viewBox='0 0 420 260'` and comma-separated `viewBox="0,0,420,260"`.
   - Practice rendering (`PracticeCheckCard` / `PracticeCheckDock`) passes `parsed.svg` through the shared `InlineSvgFigure` (`prepareSvgFigure` + `useThemeInk`, verifying `svg{color:...}` appears in the rendered `<img src>`, `onError` falls back cleanly, and fullscreen opens the stage-ink overlay).
   - Invert toggle (D4) appears when `!inControl`, applies `invert(1) hue-rotate(180deg)` display-only, and never renders when `inControl` is true.
   - Corner buttons (`Copy figure source`, PNG download, Expand, invert, and optional chat actions) never render when `inControl` is true (nested inside `<button>`); chat escalation buttons render only with `ChatActionsContext` present (D5).
   - Prompt tests still pass all existing assertions AND verify the new No-LaTeX-in-SVG rule and labeled 3-Tier Visual Ladder exist in `40-formatting.md` and `50-demos.md`.
3. **WS2 cleanup check:** grep finds no importer of `lib/svg-image-source` after its deletion (D2), and the full suite stays green.

---

## 6. Suggested Execution Order for the Harness Agent

**Plan commit (this branch, already done):** spec revised with §0 decisions — pushed to `feat/inline-svg-improvements`. No implementation yet; start below only on explicit execute instruction.

1. **Commit 1:** Workstream 1 (`chartSize` regex fix + shared `InlineSvgFigure` in `components/artifacts/inline-svg-figure.tsx` used by `md-blocks`, `practice-cards.tsx`, and `practice-check-dock.tsx`, incl. required practice fullscreen (D6/D7) + tests).
2. **Commit 2:** Workstream 2 (`svgImageSource` bare `&` escaping via existing tokenizer + always-on invert toggle (D4) + delete dead `lib/svg-image-source.ts` (D2) + tests).
3. **Commit 3:** Workstream 3 (**tighten only**, D8 — no-LaTeX rule, ≤15 cap, theme-safety, labeled ladder in `40-formatting.md`/`50-demos.md`, `VISUAL_DESCRIPTION` sentence in `jobs.ts`; `DEMO_DESCRIPTION`/`20-teaching.md` already landed, verify-only + prompt tests).
4. **Commit 4:** Workstream 4 (PNG download + hover *"Fix figure"* / *"Explore as interactive demo"* actions, chat-context only (D5), on the shared figure + UI tests).
