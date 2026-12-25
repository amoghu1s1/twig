"use client";
/**
 * The Appearance + Graph sections (thin settings wave).
 *
 * Appearance controls resolve against the factory in the provider; writes
 * PUT the whole appearance section and hand the delta back so the CSS
 * variables move IMMEDIATELY (the section's whole point — it must DO
 * something). Theme wave (2026-11-04): the theme grid (./theme-cards.tsx)
 * sits on top and sets every color; the "Colors" block below holds one
 * hex override per theme color (empty = the theme's), kept across theme
 * switches; "Typography" holds the type knobs. Hex inputs commit on
 * blur/Enter.
 *
 * Graph graying (owner, 2026-09-20) follows the graph viewer's render-panel
 * convention: the whole row dims when a parent is off (stored values
 * persist but resolve inert — the switch shows stored, the dim effective).
 *
 * Reading font (appearance wave, 2026-09-26, owner ruling): a searchable
 * dropdown of the user's INSTALLED fonts (FontMenuList over model-menu's
 * machine) fed by window.queryLocalFonts() in the desktop shell — the
 * enumeration is click-bound (the API requires user activation), deduped
 * to unique families, the factory family excluded (the DEFAULT row is
 * it). In a plain dev browser the API is absent → a small curated list
 * + a footer that says exactly that — never a fabricated system list.
 * The custom-family input inside the menu is the manual escape path.
 * Empty/unset keeps meaning Source Sans 3.
 *
 * Overrides live in two homes by design: `background` and
 * `mdRendering.boldColor/italicColor` keep their pre-theme keys (existing
 * records keep their colors); the other nine sit in `colors`. core/
 * themes.ts effectiveColors is the one place they merge.
 */

import { useEffect, useRef, useState } from "react";
import { RotateCcwIcon } from "@/components/icons";
import {
	EXTRACTION_CHUNK_TOKENS_FLOOR,
	PROSE_LETTER_SPACING_MAX,
	PROSE_LETTER_SPACING_MIN,
	PROSE_WORD_SPACING_MAX,
	PROSE_WORD_SPACING_MIN,
	resolveSettings,
	THEME_COLOR_KEYS,
	type AppearanceSettings,
	type GraphSettings,
	type Theme,
	type ThemeColorKey,
} from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { BUNDLED_READING_FONTS, useAppearance } from "./appearance.tsx";
import { FontMenuList } from "./model-menu";
import { CommitInput, SettingsCard, SettingsGroup, SettingsMenuTrigger, SettingsRow, Toggle, type SettingsCommitResult } from "./controls.tsx";
import { ModeCards } from "./mode-cards.tsx";
import { ThemeCards } from "./theme-cards.tsx";

/** The factory reading family — the DEFAULT row's identity (unset =
 *  this). Exported for tests. */
export const DEFAULT_READING_FONT = "Source Sans 3";

/** The dev-browser fallback list (queryLocalFonts is absent there):
 *  the app's own knowns plus a handful of ubiquitous macOS families,
 *  honestly LABELED as common — never presented as the system's real
 *  list. The factory family is absent: the DEFAULT row is it. Exported
 *  for tests. */
export const CURATED_FALLBACK_FONTS: readonly string[] = [
	"Arial",
	"Atkinson Hyperlegible Next",
	"CMU Serif",
	"Courier New",
	"Georgia",
	"Helvetica",
	"Helvetica Neue",
	"JetBrains Mono",
	"Lexend",
	"Menlo",
	"Times New Roman",
	"Trebuchet MS",
	"Verdana",
];

/** Global Typography preset tuned for easier tracking & reduced crowding. */
export const DYSLEXIA_PRESET_TYPOGRAPHY = {
	fontFamily: "Atkinson Hyperlegible Next",
	proseLineHeight: 1.9,
	proseLetterSpacing: 0.05,
	proseWordSpacing: 0.16,
} as const;

/** True when all four dyslexia-friendly typography settings match the preset. */
export function isDyslexiaPresetActive(appearance: AppearanceSettings | undefined): boolean {
	return (
		appearance?.fontFamily === DYSLEXIA_PRESET_TYPOGRAPHY.fontFamily &&
		appearance?.proseLineHeight === DYSLEXIA_PRESET_TYPOGRAPHY.proseLineHeight &&
		appearance?.proseLetterSpacing === DYSLEXIA_PRESET_TYPOGRAPHY.proseLetterSpacing &&
		appearance?.proseWordSpacing === DYSLEXIA_PRESET_TYPOGRAPHY.proseWordSpacing
	);
}

/** Enable the dyslexia-friendly typography preset, or restore default typography. */
export function composeDyslexiaPreset(
	appearance: AppearanceSettings | undefined,
	enable: boolean,
): AppearanceSettings {
	if (enable) {
		return {
			...appearance,
			...DYSLEXIA_PRESET_TYPOGRAPHY,
		};
	}
	return {
		...appearance,
		fontFamily: null,
		proseLineHeight: undefined,
		proseLetterSpacing: undefined,
		proseWordSpacing: undefined,
	};
}

function commitBoundedDecimal(
	raw: string,
	min: number,
	max: number,
	apply: (value: number | undefined) => boolean | Promise<boolean>,
): boolean | Promise<boolean> {
	if (raw === "") return apply(undefined);
	const n = Number(raw);
	if (!Number.isFinite(n)) return false;
	const clamped = Math.min(max, Math.max(min, Math.round(n * 100) / 100));
	return apply(clamped === 0 ? 0 : clamped);
}

/** window.queryLocalFonts' shape as this section consumes it (family is
 *  the only field used; the API returns one FontData per FACE — the
 *  caller dedupes). */
type LocalFontsApi = () => Promise<Array<{ family: string }>>;

/** The Local Font Access seam — read lazily (SSR has no window, and
 *  render-time access would evaluate the API on the server). */
function localFontsApi(): LocalFontsApi | null {
	if (typeof window === "undefined") return null;
	return (window as unknown as { queryLocalFonts?: LocalFontsApi }).queryLocalFonts ?? null;
}

/** Compose the reading-font pick: null (or blank) = the factory
 *  Source Sans 3; otherwise the family verbatim (trimmed — the
 *  sanitizer trims again server-side). Pure — exported for tests. */
export function composeFontFamily(
	appearance: AppearanceSettings | undefined,
	family: string | null,
): AppearanceSettings {
	const value = family?.trim() ?? "";
	return { ...appearance, fontFamily: value === "" ? null : value };
}

/** The Colors grid's labels and the one hint that explains a key. */
const COLOR_LABELS: Record<ThemeColorKey, { label: string; note?: string }> = {
	background: { label: "Background" },
	accent: { label: "Accent", note: "Focus rings, toggles, selection" },
	surface: { label: "Surface", note: "Cards, inputs, sidebar" },
	bold: { label: "Bold" },
	border: { label: "Border" },
	italic: { label: "Italic" },
	text: { label: "Text" },
	code: { label: "Inline code" },
	textMuted: { label: "Muted text" },
	error: { label: "Error" },
	success: { label: "Success" },
	warning: { label: "Warning" },
};

/** The legacy test ids of the three pre-theme rows (kept stable). */
const LEGACY_TESTIDS: Partial<Record<ThemeColorKey, string>> = {
	background: "input-background",
	bold: "input-bold-color",
	italic: "input-italic-color",
};

/** The stored override for one theme color ("" = none). Pure — exported
 *  for tests. */
export function colorOverride(appearance: AppearanceSettings | undefined, key: ThemeColorKey): string {
	if (key === "background") return appearance?.background ?? "";
	if (key === "bold") return appearance?.mdRendering?.boldColor ?? "";
	if (key === "italic") return appearance?.mdRendering?.italicColor ?? "";
	return appearance?.colors?.[key] ?? "";
}

/** Compose one override into the section ("" = back to the theme's).
 *  Every other field rides along untouched. Pure — exported for tests. */
export function composeColorOverride(
	appearance: AppearanceSettings | undefined,
	key: ThemeColorKey,
	value: string,
): AppearanceSettings {
	const v = value === "" ? null : value;
	if (key === "background") return { ...appearance, background: v };
	if (key === "bold") return { ...appearance, mdRendering: { ...appearance?.mdRendering, boldColor: v } };
	if (key === "italic") return { ...appearance, mdRendering: { ...appearance?.mdRendering, italicColor: v } };
	const colors = { ...appearance?.colors };
	if (v === null) delete colors[key];
	else colors[key] = v;
	return { ...appearance, colors };
}

/** "Reset all": every color back to the theme's; type knobs untouched. */
export function clearColorOverrides(appearance: AppearanceSettings | undefined): AppearanceSettings {
	const { background: _bg, colors: _colors, ...rest } = appearance ?? {};
	const md = appearance?.mdRendering;
	if (!md) return rest;
	const { boldColor: _b, italicColor: _i, ...mdRest } = md;
	return { ...rest, mdRendering: mdRest };
}

/** Compose a theme pick into the one appearance record: the palette id rides
 *  along with the display mode the theme implies. An explicit dark/light
 *  mode follows the picked theme's variant (a light preset renders light out
 *  of the box); System is PRESERVED because following the OS outranks a
 *  theme's declared variant. Every other field (overrides, type) rides
 *  untouched. Pure — exported for tests. */
export function composeThemeSelection(
	appearance: AppearanceSettings | undefined,
	picked: Theme,
): AppearanceSettings {
	const mode = appearance?.mode ?? "dark";
	return { ...appearance, theme: picked.id, mode: mode === "system" ? "system" : picked.mode };
}

function ColorOverrideRow({
	colorKey,
	value,
	themeColor,
	effective,
	onCommit,
}: {
	colorKey: ThemeColorKey;
	value: string;
	themeColor: string;
	effective: string;
	onCommit: (next: string) => SettingsCommitResult;
}) {
	const { label, note } = COLOR_LABELS[colorKey];
	const pickerValue = /^#[0-9a-fA-F]{6}$/.test(effective) ? effective : themeColor;
	return (
		<div
			data-testid={`row-color-${colorKey}`}
			className="flex items-center justify-between gap-2.5 rounded-md border border-border/50 bg-background/50 px-2.5 py-2"
		>
			<div className="flex min-w-0 items-center gap-2">
				<label className="relative flex size-5 shrink-0 cursor-pointer items-center justify-center">
					<span
						aria-hidden
						data-testid={`swatch-${colorKey}`}
						className="size-5 rounded-sm border border-border shadow-xs"
						style={{ background: effective }}
					/>
					<input
						type="color"
						aria-label={`Pick ${label.toLowerCase()} color`}
						value={pickerValue}
						onChange={(e) => {
							void onCommit(e.target.value);
						}}
						className="absolute inset-0 cursor-pointer opacity-0"
					/>
				</label>
				<span className="min-w-0">
					<span className="block truncate font-ui text-xs font-medium text-foreground">{label}</span>
					<span className="block truncate text-xs text-muted-foreground/70">
						{note ? `${note} · Empty = ${themeColor}` : `Empty = ${themeColor}`}
					</span>
				</span>
			</div>
			<span className="flex shrink-0 items-center gap-1">
				<CommitInput
					value={value}
					placeholder={themeColor}
					ariaLabel={`${label.toLowerCase()} hex`}
					testid={LEGACY_TESTIDS[colorKey] ?? `input-color-${colorKey}`}
					onCommit={onCommit}
					className="w-22 px-1.5"
				/>
				{value && (
					<button
						type="button"
						aria-label={`Reset ${label.toLowerCase()}`}
						title={`Reset to ${themeColor}`}
						onClick={() => void onCommit("")}
						className="flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<RotateCcwIcon className="size-3" />
					</button>
				)}
			</span>
		</div>
	);
}

/** Live reading specimen so learners see typography & color adjustments immediately. */
function LiveReadingSpecimen({ sessionNameSerif }: { sessionNameSerif: boolean }) {
	return (
		<div
			data-testid="appearance-live-specimen"
			className="rounded-lg border border-border/70 bg-background p-4"
		>
			<div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground/75">
				<span>Live reading preview</span>
				<span className="font-mono">a =&gt; b !== c</span>
			</div>
			<div
				className={sessionNameSerif ? "font-title text-lg text-foreground" : "font-prose text-lg font-bold text-foreground"}
			>
				Eigenvalues &amp; invariant directions
			</div>
			<p className="lh-prose mt-1.5 text-foreground">
				A vector is an <em>eigenvector</em> when a matrix scales it without rotating it: <strong>Av = λv</strong>.
				In code, check{" "}
				<code data-streamdown="inline-code" className="rounded px-1 py-0.5 font-mono text-[0.9em]">
					norm(A * v - l * v) &lt;= eps
				</code>{" "}
				before iterating.
			</p>
		</div>
	);
}

export function AppearanceSection({
	appearance,
	onSectionChange,
}: {
	/** The record's appearance delta (absent = factory). */
	appearance: AppearanceSettings | undefined;
	/** PUT the whole appearance section; the page re-applies on success. */
	onSectionChange: (next: AppearanceSettings) => boolean | Promise<boolean>;
}) {
	const { appearance: resolved, activeTheme, colors, themes, refreshThemes } = useAppearance();
	const md = appearance?.mdRendering;
	// The stored display mode (dark | light | system). One appearance system:
	// `mode` picks the rendered variant (OS-follow under system), `theme`
	// picks the 12-color palette.
	const mode = appearance?.mode ?? "dark";

	// The font dropdown's open state + its enumeration cache. undefined =
	// not enumerated yet (desktop: click-bound queryLocalFonts pending);
	// null = enumeration UNAVAILABLE (the API is absent in a plain
	// browser, rejected, or resolved EMPTY — Electron 44's local-fonts
	// grant passes and the enumeration still yields zero fonts,
	// reproduced 2026-09-26) → the curated fallback; a list = the deduped
	// families. enumEmpty distinguishes WHY it fell back, for the footer.
	const [fontMenuOpen, setFontMenuOpen] = useState(false);
	const [localFonts, setLocalFonts] = useState<string[] | null | undefined>(undefined);
	const [enumEmpty, setEnumEmpty] = useState(false);
	const menuAnchorRef = useRef<HTMLSpanElement>(null);
	const interactions = useInteractionLayers();

	// The enumeration runs INSIDE the trigger click — queryLocalFonts
	// requires user activation, so it cannot be a mount effect. First
	// open only: the families are cached for the section's life (font
	// installs mid-dialog are not a case); ANY unavailable enumeration
	// (absent / rejected / empty) falls back to the curated list rather
	// than an empty picker.
	const openFontMenu = () => {
		setFontMenuOpen((open) => {
			if (!open && localFonts === undefined) {
				const api = localFontsApi();
				if (api === null) {
					setLocalFonts(null);
					setEnumEmpty(false);
				} else {
					void api()
						.then((fonts) => {
							const installed = fonts.map((f) => f.family);
							// The bundled families join the installed ones (they
							// render whether or not the OS has them), but only
							// when the OS list was actually read.
							const families = [...new Set(installed.length ? [...installed, ...Object.keys(BUNDLED_READING_FONTS)] : [])]
								.filter((f) => f !== DEFAULT_READING_FONT)
								.sort((a, b) => a.localeCompare(b));
							if (families.length === 0) {
								// Resolved-but-empty: not a failure the catch sees —
								// an honest unavailable (this Electron 44 build
								// enumerates nothing even granted).
								setLocalFonts(null);
								setEnumEmpty(true);
							} else {
								setLocalFonts(families);
							}
						})
						.catch(() => {
							setLocalFonts(null);
							setEnumEmpty(false);
						});
				}
			}
			return !open;
		});
	};

	const pickFont = (family: string | null) => {
		setFontMenuOpen(false);
		onSectionChange(composeFontFamily(appearance, family));
	};

	// The dropdown contract (agent-section's, mirrored): any click
	// outside the open menu — or an Esc — closes it. Esc is CLAIMED with
	// stopPropagation so the settings dialog behind does NOT also close.
	useEffect(() => {
		if (!fontMenuOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="font-menu"]'))) return;
			const target = e.target as Node;
			if (menuAnchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) {
				setFontMenuOpen(false);
			}
			// else: outside the dialog — the dialog's own close handles it.
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				// CAPTURE + immediate: the settings dialog's Escape listener is
				// a bubble listener on the same document and would otherwise
				// close the whole dialog with this menu.
				e.preventDefault();
				e.stopImmediatePropagation();
				setFontMenuOpen(false);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [fontMenuOpen, interactions]);

	return (
		<>
			{/* MODE (light/system wave): the brightness switch. Independent of
			    the theme palette below, but a theme pick nudges an explicit
			    mode to the theme's own variant so light presets (Ivory, Latte,
			    …) render light out of the box. System (OS-follow) is preserved
			    across theme changes — it wins over a theme's declared mode. */}
			<div data-testid="row-mode" className="flex flex-col gap-2 py-1">
				<span className="block font-ui text-sm font-medium text-foreground">Mode</span>
				<ModeCards
					value={mode}
					background={appearance?.background ?? null}
					onSelect={(next) => onSectionChange({ ...appearance, mode: next })}
				/>
			</div>
			<ThemeCards
				themes={themes}
				active={activeTheme}
				appearance={appearance}
				onSelect={(id) => {
					const picked = themes.find((t) => t.id === id);
					if (picked) onSectionChange(composeThemeSelection(appearance, picked));
				}}
				onImported={() => void refreshThemes()}
				onRemoved={(removed) => {
					void refreshThemes();
					// The server already fell back to Default; the write keeps the
					// dialog's record mirror and the live vars in step with it.
					if (removed.id === activeTheme.id) onSectionChange({ ...appearance, theme: "default" });
				}}
			/>
			<SettingsGroup
				label="Colors"
				hint="Overrides on top of the theme, preserved when you switch themes"
				testid="group-colors"
				action={
					<button
						type="button"
						data-testid="colors-reset"
						onClick={() => onSectionChange(clearColorOverrides(appearance))}
						className="h-6 shrink-0 rounded-md px-2 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						Reset all
					</button>
				}
			>
				<div className="grid grid-cols-2 gap-2">
					{THEME_COLOR_KEYS.map((key) => (
						<ColorOverrideRow
							key={key}
							colorKey={key}
							value={colorOverride(appearance, key)}
							themeColor={activeTheme.colors[key]}
							effective={colors[key]}
							onCommit={(v) => onSectionChange(composeColorOverride(appearance, key, v))}
						/>
					))}
				</div>
			</SettingsGroup>
			<SettingsGroup label="Typography" hint="Applies to reading prose, transcripts, and notes (Settings chrome stays steady)">
				<LiveReadingSpecimen sessionNameSerif={appearance?.sessionNameSerif ?? true} />
				<SettingsCard>
			<SettingsRow
				label="Dyslexia-friendly preset"
				hint="Atkinson Hyperlegible Next · 1.9 line · 0.05em letter · 0.16em word"
				testid="row-dyslexia-preset"
			>
				<Toggle
					checked={isDyslexiaPresetActive(appearance)}
					label="Dyslexia-friendly preset"
					onChange={(on) => onSectionChange(composeDyslexiaPreset(appearance, on))}
				/>
			</SettingsRow>
			<SettingsRow
				label="Reading font"
				hint={`Empty = ${DEFAULT_READING_FONT}`}
				testid="row-font"
			>
				<span ref={fontMenuOpen ? menuAnchorRef : undefined} className="relative flex items-center gap-2">
					{(() => {
						const triggerButton = (
							<SettingsMenuTrigger
								value={appearance?.fontFamily || DEFAULT_READING_FONT}
								aria-label="Reading font"
								aria-expanded={fontMenuOpen}
								data-testid="font-trigger"
								onClick={openFontMenu}
								className="min-w-28"
							/>
						);
						return fontMenuOpen ? (
							triggerButton
						) : (
							<Hint label="Choose from your installed fonts" side="left">
								{triggerButton}
							</Hint>
						);
					})()}
					{fontMenuOpen && (
						<MenuShell
							preferredSide="down"
							anchorTestid="font-trigger"
							testid="font-menu"
							onClose={() => { setFontMenuOpen(false); return "closed"; }}
							menuClass="lh-surface-pop lh-pop-enter flex w-[18rem] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs"
						>
							<FontMenuList
								families={localFonts === undefined ? undefined : (localFonts ?? [...CURATED_FALLBACK_FONTS])}
								effectiveFamily={appearance?.fontFamily ?? null}
								onPick={pickFont}
								footer={
									localFonts === undefined
										? undefined
										: localFonts === null
											? enumEmpty
												? "Common families — installed fonts could not be read"
												: "Common families — your installed list needs the desktop app"
											: "Your installed fonts"
								}
							/>
						</MenuShell>
					)}
				</span>
			</SettingsRow>
			<SettingsRow label="Reading font size" hint={`${resolved.proseFontSize}px`} testid="row-prose-size">
				<span className="flex items-center gap-2.5">
					<input
						type="range"
						aria-label="Reading font size slider"
						min={12}
						max={24}
						step={1}
						value={resolved.proseFontSize}
						onChange={(e) => void onSectionChange({ ...appearance, proseFontSize: Number(e.target.value) })}
						className="h-1.5 w-24 accent-primary"
					/>
					<CommitInput
						type="number"
						unit="px"
						value={String(appearance?.proseFontSize ?? "")}
						placeholder="16"
						ariaLabel="prose font size"
						testid="input-prose-size"
						onCommit={(v) => {
							if (v === "") {
								return onSectionChange({ ...appearance, proseFontSize: undefined });
							}
							const n = Number(v);
							if (!Number.isFinite(n)) return false;
							return onSectionChange({ ...appearance, proseFontSize: Math.min(24, Math.max(12, Math.round(n))) });
						}}
					/>
				</span>
			</SettingsRow>
			<SettingsRow label="Reading width" hint={`${resolved.proseWidth}rem`} testid="row-prose-width">
				<span className="flex items-center gap-2.5">
					<input
						type="range"
						aria-label="Reading width slider"
						min={32}
						max={72}
						step={2}
						value={resolved.proseWidth}
						onChange={(e) => void onSectionChange({ ...appearance, proseWidth: Number(e.target.value) })}
						className="h-1.5 w-24 accent-primary"
					/>
					<CommitInput
						type="number"
						unit="rem"
						value={String(appearance?.proseWidth ?? "")}
						placeholder="46"
						ariaLabel="reading width"
						testid="input-prose-width"
						onCommit={(v) => {
							if (v === "") {
								return onSectionChange({ ...appearance, proseWidth: undefined });
							}
							const n = Number(v);
							if (!Number.isFinite(n)) return false;
							return onSectionChange({ ...appearance, proseWidth: Math.min(72, Math.max(32, Math.round(n))) });
						}}
					/>
				</span>
			</SettingsRow>
			<SettingsRow label="Line spacing" hint={`${resolved.proseLineHeight}`} testid="row-prose-leading">
				<span className="flex items-center gap-2.5">
					<input
						type="range"
						aria-label="Line spacing slider"
						min={1.2}
						max={2.2}
						step={0.05}
						value={resolved.proseLineHeight}
						onChange={(e) => void onSectionChange({ ...appearance, proseLineHeight: Number(e.target.value) })}
						className="h-1.5 w-24 accent-primary"
					/>
					<CommitInput
						type="number"
						value={String(appearance?.proseLineHeight ?? "")}
						placeholder="1.65"
						ariaLabel="line spacing"
						testid="input-prose-leading"
						className="w-24"
						onCommit={(v) =>
							commitBoundedDecimal(v, 1.2, 2.2, (proseLineHeight) =>
								onSectionChange({ ...appearance, proseLineHeight }),
							)
						}
					/>
				</span>
			</SettingsRow>
			<SettingsRow
				label="Letter spacing"
				hint={`${resolved.proseLetterSpacing === 0 ? "normal" : `${resolved.proseLetterSpacing}em`} (${PROSE_LETTER_SPACING_MIN}–${PROSE_LETTER_SPACING_MAX}em)`}
				testid="row-prose-letter-spacing"
			>
				<CommitInput
					type="number"
					unit="em"
					value={String(appearance?.proseLetterSpacing ?? "")}
					placeholder="0"
					min={PROSE_LETTER_SPACING_MIN}
					max={PROSE_LETTER_SPACING_MAX}
					step={0.01}
					ariaLabel="letter spacing"
					testid="input-prose-letter-spacing"
					onCommit={(v) =>
						commitBoundedDecimal(v, PROSE_LETTER_SPACING_MIN, PROSE_LETTER_SPACING_MAX, (proseLetterSpacing) =>
							onSectionChange({ ...appearance, proseLetterSpacing }),
						)
					}
				/>
			</SettingsRow>
			<SettingsRow
				label="Word spacing"
				hint={`${resolved.proseWordSpacing === 0 ? "normal" : `${resolved.proseWordSpacing}em`} (${PROSE_WORD_SPACING_MIN}–${PROSE_WORD_SPACING_MAX}em)`}
				testid="row-prose-word-spacing"
			>
				<CommitInput
					type="number"
					unit="em"
					value={String(appearance?.proseWordSpacing ?? "")}
					placeholder="0"
					min={PROSE_WORD_SPACING_MIN}
					max={PROSE_WORD_SPACING_MAX}
					step={0.01}
					ariaLabel="word spacing"
					testid="input-prose-word-spacing"
					onCommit={(v) =>
						commitBoundedDecimal(v, PROSE_WORD_SPACING_MIN, PROSE_WORD_SPACING_MAX, (proseWordSpacing) =>
							onSectionChange({ ...appearance, proseWordSpacing }),
						)
					}
				/>
			</SettingsRow>
			<SettingsRow label="Code ligatures" testid="row-code-ligatures">
				<Toggle
					checked={resolved.codeLigatures}
					label="Code ligatures"
					onChange={(on) => onSectionChange({ ...appearance, codeLigatures: on })}
				/>
			</SettingsRow>
			<SettingsRow label="Session names in serif" testid="row-session-serif">
				<Toggle
					checked={appearance?.sessionNameSerif ?? true}
					label="session names serif"
					onChange={(on) => onSectionChange({ ...appearance, sessionNameSerif: on })}
				/>
			</SettingsRow>
			<SettingsRow label="Heading weight" hint={`${resolved.mdRendering.headingWeight}`} testid="row-heading-weight">
				<span className="flex items-center gap-2.5">
					<input
						type="range"
						aria-label="Heading weight slider"
						min={400}
						max={900}
						step={100}
						value={resolved.mdRendering.headingWeight}
						onChange={(e) =>
							void onSectionChange({
								...appearance,
								mdRendering: { ...md, headingWeight: Number(e.target.value) },
							})
						}
						className="h-1.5 w-24 accent-primary"
					/>
					<CommitInput
						type="number"
						value={String(md?.headingWeight ?? "")}
						placeholder="900"
						ariaLabel="heading weight"
						testid="input-heading-weight"
						className="w-24"
						onCommit={(v) => {
							if (v === "") {
								return onSectionChange({ ...appearance, mdRendering: { ...md, headingWeight: undefined } });
							}
							const n = Number(v);
							if (!Number.isFinite(n)) return false;
							return onSectionChange({
								...appearance,
								mdRendering: { ...md, headingWeight: Math.min(900, Math.max(100, Math.round(n))) },
							});
						}}
					/>
				</span>
			</SettingsRow>
				</SettingsCard>
			</SettingsGroup>
		</>
	);
}

export function GraphSection({
	graph,
	onSectionChange,
}: {
	graph: GraphSettings | undefined;
	onSectionChange: (next: GraphSettings) => boolean | Promise<boolean>;
}) {
	// Wave 7 collapse (owner ruling 2026-09-23): the section is the MASTER
	// SWITCH — the embedding/clustering/labeling rungs are gone; clustering
	// is the free birth-session partition derived on read, labels ARE session
	// names. The chunk budget (2026-10-02) joined it as the section's second
	// and only other control: it denominates the coverage ring AND gates the
	// auto-extraction trigger (turn settle ≥ budget fires the run).
	//
	// Resolved through the SAME core resolver the server's effective
	// settings use (one source of truth, the 4096-fallback fix 2026-10-02):
	// the hint and placeholder report exactly the number the trigger waits
	// for — never a second hand-rolled default.
	const resolved = resolveSettings(graph === undefined ? null : { version: 1, graph }).graph;
	return (
		<SettingsCard>
			<SettingsRow label="Extraction" hint="Off = the graph stops growing" testid="graph-row-enabled">
				<Toggle
					checked={graph?.enabled ?? true}
					label="extraction enabled"
					onChange={(on) => onSectionChange({ ...graph, enabled: on })}
				/>
			</SettingsRow>
			<SettingsRow label="Graph rendering" hint="Off = home shows the chains view" testid="graph-row-rendering">
				<Toggle
					checked={graph?.rendering ?? true}
					label="graph rendering enabled"
					onChange={(on) => onSectionChange({ ...graph, rendering: on })}
				/>
			</SettingsRow>
			<SettingsRow
				label="Extraction chunk budget"
				hint={`${resolved.extractionChunkTokens} tok`}
				testid="graph-row-chunk-tokens"
			>
				<CommitInput
					type="number"
					unit="tok"
					value={String(graph?.extractionChunkTokens ?? "")}
					placeholder={String(resolved.extractionChunkTokens)}
					ariaLabel="extraction chunk budget"
					testid="input-chunk-tokens"
					onCommit={(v) => {
						if (v === "") {
							return onSectionChange({ ...graph, extractionChunkTokens: undefined });
						}
						const n = Number(v);
						if (!Number.isFinite(n) || n <= 0) return false;
						return onSectionChange({
							...graph,
							extractionChunkTokens: Math.max(EXTRACTION_CHUNK_TOKENS_FLOOR, Math.round(n)),
						});
					}}
				/>
			</SettingsRow>
		</SettingsCard>
	);
}