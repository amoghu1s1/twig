<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, and batch independent questions into a single `ask_question` call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

# Plan files are local-only

Root-level plan/spec documents are **gitignored and kept only on this machine** — never commit them. When you create a plan file, put the word **"plan" somewhere in its filename** (e.g. `<topic>-PLAN.md` at the repo root) so the `.gitignore` patterns catch it automatically. If a root plan file is already tracked, untrack it with `git rm --cached <file>` (keeps the local copy) instead of deleting it. Durable documentation belongs in `docs/` under a proper guide name, not in a root plan file.

# Design System

Before editing `app/` or `components/`, read `docs/design-system.md` and keep `node scripts/ui-check.mjs --strict` passing. Use Tailwind v4 CSS-first tokens, `components/ui/*` primitives (`Button`, `ChipButton`, `SegmentedControl`, `ComposerShell`), `SvgIcon` from `components/icons.tsx`, and WCAG AA contrast across all 11 presets (`tests/theme-contrast.test.ts`).
