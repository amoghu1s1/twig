#!/usr/bin/env node
/**
 * ui-check — companion to scripts/style-check.mjs enforcing Twig's design-system
 * invariants across components/ and app/ (Tailwind v4 tokens, radii/type ladders,
 * theme-safe dark: rules, muted-text contrast, icon kit hygiene, and shadows).
 *
 * Usage:
 *   node scripts/ui-check.mjs
 *   node scripts/ui-check.mjs --strict
 */

import fs from "node:fs";
import path from "node:path";

const strict = process.argv.includes("--strict");
const ROOTS = ["components", "app"];

/** Per-rule ceilings (ratchet down only; target 0 for clean rules). */
const LIMITS = {
	arbitraryTextPx: 0,
	arbitraryRounded: 0,
	competingShadows: 0,
	darkOverrides: 0,
	lucideIconAlias: 0,
	rawTailwindPalette: 0,
	subAaMutedText: 0,
};

const ALLOW = {
	darkOverrides: new Set([
		"components/code-highlight.ts",
		"components/graph-canvas.ts",
	]),
	rawTailwindPalette: new Set([
		"components/artifacts/inline-svg-figure.tsx",
	]),
	arbitraryRounded: new Set([
		"components/review-view.tsx", // FSRS tiny 2px heat squares
		"components/scratchpad/scratchpad-panel.tsx",
		"components/calculator/calculator-panel.tsx",
	]),
	subAaMutedText: new Set([]),
};

function walk(dir, out = []) {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full.replaceAll(path.sep, "/"));
	}
	return out;
}

const files = ROOTS.flatMap((root) => walk(root));

const RULES = [
	{
		id: "arbitraryTextPx",
		label: "arbitrary text-[...px] (use modular ladder: text-xs..text-3xl or lh-prose)",
		re: /text-\[[0-9.]+px\]/g,
	},
	{
		id: "arbitraryRounded",
		label: "arbitrary rounded-[...] (use 4/8/12/16px ladder: rounded-sm/md/lg/xl)",
		re: /rounded-\[(?:10|6|5|4|2)px\]/g,
	},
	{
		id: "competingShadows",
		label: "competing shadow-md/lg/xl/2xl (use .lh-surface-pop or .lh-surface-dialog)",
		re: /\bshadow-(?:md|lg|xl|2xl)\b/g,
	},
	{
		id: "darkOverrides",
		label: "dark: utility override (use runtime theme CSS variables)",
		re: /\bdark:/g,
	},
	{
		id: "lucideIconAlias",
		label: "LucideIcon alias leftover (use SvgIcon from @/components/icons)",
		re: /\bLucideIcon\b/g,
	},
	{
		id: "rawTailwindPalette",
		label: "raw Tailwind palette color (use semantic tokens)",
		re: /\b(?:bg|text|border|ring)-(?:red|green|amber|yellow|blue|zinc|neutral|slate|gray|emerald|rose|orange|indigo|sky|violet|purple|cyan|teal)-[0-9]{2,3}\b/g,
	},
	{
		id: "subAaMutedText",
		label: "text-muted-foreground/{50,60,70,80} (sub-AA on 9-11/11 themes; use text-muted-foreground)",
		re: /\btext-muted-foreground\/(?:50|60|70|80)\b/g,
	},
];

let failed = false;
console.log(`UI CHECK (${files.length} files)`);

for (const rule of RULES) {
	const hits = [];
	const allow = ALLOW[rule.id];
	for (const file of files) {
		if (allow?.has(file)) continue;
		const lines = fs.readFileSync(file, "utf8").split("\n");
		lines.forEach((line, index) => {
			if (rule.id === "subAaMutedText") {
				// Ignore lines that only style disabled state or SVG/icon fills.
				if (/\b(?:disabled:|pointer-events-none)\b/.test(line)) return;
			}
			const matches = line.match(rule.re);
			if (matches) {
				hits.push(`${file}:${index + 1} (${matches.join(", ")})`);
			}
		});
	}
	const limit = LIMITS[rule.id] ?? 0;
	const ok = hits.length <= limit;
	if (!ok) failed = true;
	const tag = ok ? "PASS" : "FAIL";
	console.log(`  ${tag} ${String(hits.length).padStart(3)} / ${limit}  ${rule.label}`);
	if (!ok) {
		for (const hit of hits.slice(0, 12)) console.log(`       - ${hit}`);
		if (hits.length > 12) console.log(`       ... (+${hits.length - 12} more)`);
	}
}

if (strict && failed) process.exitCode = 1;
