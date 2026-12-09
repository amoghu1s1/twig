# Parked tests (0.6.1 integration, audited 2026-12-09)

These `.parked` files are excluded from both `tsc` and the test runner
(`.test.ts(x)` suffix filter). They were parked during the 0.6.1/upstream-0.6
integration. An audit on 2026-12-09 found the remaining files are the *sole*
coverage of still-live production code — unpark and adapt them when next
touching those surfaces, rather than deleting:

- `commit-input.test.tsx` — settings `CommitInput` draft/commit/pending-ACK
  races (`components/settings/controls.tsx` still implements this logic).
  One case asserts upstream's Escape-commits; Twig's ruling is Escape
  discards — fix that case when unparking.
- `side-chat-cli-budget.test.ts`, `side-chat-delivery.test.ts`,
  `side-conversation-context.test.ts`, `side-plugin-assessments.test.ts` —
  side-question context budgets, append-only delivery into the main context,
  and plugin-payload privacy in side context. The floating side companion is
  now adopted alongside inline threads (`components/chat.tsx` wires both
  `side-chat.tsx` and `side-thread.tsx`/`use-side-thread.ts`).
- `side-thread-float.test.ts`, `side-thread-input.test.tsx`,
  `side-thread-stream.test.tsx`, `side-thread.test.tsx`,
  `use-side-thread.test.ts` — floating thread geometry (drag/resize),
  dictation-first send, stream rewind races, and the side-thread reducer.

Deleted in the same audit (obsolete or duplicated by active tests):
`headless-isolation` (SUT symbols removed; replaced by demo-sandbox/browser
tests), `host-markdown` (cases duplicated by `render-markdown`,
`render-md-blocks`, `host-markdown-math`, `plugin-markdown`),
`side-chat` (near-verbatim duplicate of active `side-questions.test.ts`).
