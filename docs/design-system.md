# Twig Design System

Compact contract for UI work under `app/` and `components/`. Enforce mechanically with `node scripts/ui-check.mjs --strict` and `node --test tests/theme-contrast.test.ts tests/themes.test.ts tests/appearance-palette.test.ts`.

## Tailwind v4 Token Architecture
- **CSS-first only** (`app/globals.css`). Never add `tailwind.config.*`.
- **`@theme inline`** holds static ladder tokens (spacing base `4px`, type `text-xs` 11px floor → `text-3xl` 32px, radii `4/8/12/16px`, color aliases).
- **Non-inline `@theme`** holds runtime font overrides (`--font-prose`, `--font-title`) so Appearance changes take effect live.
- **Runtime theme vars** are injected onto `<html>` by `src/core/themes.ts` (`themeVars`). Default literals in `:root, .dark` are pinned by `tests/themes.test.ts`; `.light` fallback literals are pinned by `tests/appearance-palette.test.ts`.
- **Derived surface/motion tokens:** `--lh-surface-sunken` (`.lh-surface-sunken`), `--lh-border-subtle`, `--lh-ease-out`.

## Ladder Laws
- **Type:** use `text-xs` (11px floor) through `text-3xl` (32px), or `.lh-prose` / `.lh-input` for teaching prose and inputs. Never write `text-[...px]`.
- **Radii:** `rounded-sm` (4px), `rounded-md` (8px), `rounded-lg` (12px), `rounded-xl` (16px). Never write `rounded-[10px]` or `rounded-[6px]`. Composer shells and send buttons standardize on `rounded-xl` (`--radius-xl`).
- **Elevation:** floating popovers/menus/banners use `.lh-surface-pop`; dialogs/modals use `.lh-surface-dialog`. Reserve `.lh-glass` exclusively for overlays over the interactive graph canvas. Never add `shadow-md`/`lg`/`xl`/`2xl` to chrome.
- **Motion:** `.lh-enter-pop` (140ms) for overlays/dialogs; `.lh-enter-rise` (120ms) for cards/docks; always honor `prefers-reduced-motion`.

## Contrast, Themes & Focus
- Every built-in theme preset clears WCAG AA (`>= 4.5:1`) for `text`, `textMuted`, `bold`, `italic`, `code`, `error`, `success`, `warning` on **both** `background` and `surface`, plus `>= 3.0:1` for `accent` and the `Toggle` checked disc (`background` on `accent`).
- Never attenuate readable text with `text-muted-foreground/{50,60,70,80}` — use full `text-muted-foreground` and create hierarchy via weight, size, tracking, and position.
- Never write `dark:` utility shades over runtime CSS variables (`--destructive`, `--input`, `--accent`, `--popover`, `--background`).
- **Focus law:** `*:focus-visible` lives in `@layer base`. Whenever you apply `outline-none`, you **must** supply a visible `focus-visible:ring-*`/`focus-visible:border-ring` on the element or `focus-within:` on its wrapping shell.

## Shared Primitives & Icons
- `Button` (`components/ui/button.tsx`), `ChipButton` (`components/ui/chip-button.tsx`), `SegmentedControl` (`components/ui/segmented-control.tsx`), `ComposerShell` (`components/composer-shell.tsx`), `StatusBadge` (`components/ui/status-badge.tsx`), `Input`, `Textarea`, `Toggle`/`SettingsCard`/`SettingsRow` (`components/settings/controls.tsx`).
- Top bars always render `<TopBar>` (`components/top-bar.tsx`) to preserve Electron `.lh-drag` and window-controls clearance.
- Icons live exclusively in `components/icons.tsx` (`SvgIcon` type; never `LucideIcon` or `lucide-react`).

## Explicit Allowlist (exempt from `ui-check.mjs`)
- `dark:`: `components/code-highlight.ts`, `components/graph-canvas.ts`
- Raw Tailwind palette: `components/artifacts/inline-svg-figure.tsx` (`bg-neutral-950` figure matte)
- Tiny micro-radii: `components/review-view.tsx` (`rounded-[2px]` FSRS squares), `components/scratchpad/scratchpad-panel.tsx`, `components/calculator/calculator-panel.tsx`
- CSS `!important`: `app/globals.css:422-423, 524-526` (Mermaid inline SVG width overrides)
