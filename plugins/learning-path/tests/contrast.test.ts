import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_THEMES } from "../../../src/core/themes.ts";

const PLUGIN_ROOT = fileURLToPath(new URL("../", import.meta.url));
const AA_NORMAL = 4.5;
const AA_UI = 3.0;

function parseRgb(hex: string): [number, number, number] {
	const plain = hex.slice(1);
	const full = plain.length === 3 ? plain.split("").map((c) => c + c).join("") : plain;
	return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
	const [r, g, b] = parseRgb(hex).map((v) => v / 255).map((c) =>
		c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
	);
	return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function mixHex(a: string, b: string, weightA: number): string {
	const ra = parseRgb(a);
	const rb = parseRgb(b);
	const ch = (i: number) => Math.round(ra[i]! * weightA + rb[i]! * (1 - weightA)).toString(16).padStart(2, "0");
	return `#${ch(0)}${ch(1)}${ch(2)}`;
}

function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi! + 0.05) / (lo! + 0.05);
}

// Every semantic color token used by Learning Paths v2 pills, badges, progression dots, and labels
const LP_TEXT_INKS = ["text", "textMuted", "italic", "code", "error", "success", "warning"] as const;

test("11-preset WCAG AA contrast verification for all Learning Paths v2 tokens", () => {
	assert.ok(BUILTIN_THEMES.length >= 11, `Expected >=11 Twig presets, found ${BUILTIN_THEMES.length}`);
	for (const theme of BUILTIN_THEMES) {
		const sunken = mixHex(theme.colors.background, theme.colors.surface, 0.5);
		const errorTint = mixHex(theme.colors.error, theme.colors.surface, 0.1);
		const warningTint = mixHex(theme.colors.warning, theme.colors.surface, 0.1);
		const surfaces = {
			background: theme.colors.background,
			surface: theme.colors.surface,
			sunken,
		};
		for (const ink of LP_TEXT_INKS) {
			for (const [label, bg] of Object.entries(surfaces)) {
				const ratio = contrast(theme.colors[ink], bg);
				assert.ok(
					ratio >= AA_NORMAL,
					`Theme ${theme.id} (${theme.mode}): ${ink} on ${label} = ${ratio.toFixed(2)}:1 (< ${AA_NORMAL}:1)`,
				);
			}
		}
		assert.ok(contrast(theme.colors.text, errorTint) >= AA_NORMAL, `Theme ${theme.id}: text on error banner`);
		assert.ok(contrast(theme.colors.text, warningTint) >= AA_NORMAL, `Theme ${theme.id}: text on warning pivot banner`);
		for (const [label, bg] of Object.entries(surfaces)) {
			const ratio = contrast(theme.colors.accent, bg);
			assert.ok(
				ratio >= AA_UI,
				`Theme ${theme.id} (${theme.mode}): accent on ${label} = ${ratio.toFixed(2)}:1 (< ${AA_UI}:1)`,
			);
		}
	}
});

test("static hygiene & subtraction proof bar (<=8,000 TS LOC, <=600 CSS LOC, 0 hacks, 0 hardcoded hex)", () => {
	const collectFiles = (dir: string, ext: string): string[] => {
		const out: string[] = [];
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) out.push(...collectFiles(full, ext));
			else if (entry.name.endsWith(ext)) out.push(full);
		}
		return out;
	};

	const srcDir = path.join(PLUGIN_ROOT, "src");
	const tsFiles = collectFiles(srcDir, ".ts");
	const cssPath = path.join(srcDir, "styles.css");
	const css = fs.readFileSync(cssPath, "utf8");
	const cssLines = css.split("\n").length;
	let tsLines = 0;

	for (const file of tsFiles) {
		const text = fs.readFileSync(file, "utf8");
		tsLines += text.split("\n").length;
		assert.equal(/position\s*:\s*fixed/i.test(text), false, `Forbidden position:fixed in ${file}`);
		assert.equal(/getComputedStyle/.test(text), false, `Forbidden getComputedStyle chrome-crawling in ${file}`);
		assert.equal(/lh\.openingPrompt\./.test(text), false, `Forbidden sessionStorage openingPrompt hack in ${file}`);
		assert.equal(/text-muted-foreground\//.test(text), false, `Forbidden muted opacity attenuation in ${file}`);
		assert.equal(/style\s*[:=]\s*["'`][^"'`]*#[0-9a-fA-F]{3,8}\b/.test(text), false, `Forbidden hardcoded hex in inline style in ${file}`);
	}

	assert.equal(/position\s*:\s*fixed/i.test(css), false, "Forbidden position:fixed in styles.css");
	assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, "Forbidden hardcoded hex color in styles.css");
	assert.equal(/text-muted-foreground\//.test(css), false, "Forbidden muted opacity attenuation in styles.css");

	// Cap raised from 7,000 -> 8,000 after fixing 54 audit bugs (explicit validation, non-destructive studio updates, dialogs).
	assert.ok(tsLines <= 8000, `TS LOC ${tsLines} exceeded 8,000 cap`);
	assert.ok(cssLines <= 600, `CSS LOC ${cssLines} exceeded 600 cap`);
});
