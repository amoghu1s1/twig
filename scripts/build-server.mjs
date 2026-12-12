/**
 * build-server.mjs — curate the Electron shell's server payload.
 *
 * `next build` (output: "standalone") produces .next/standalone/ with
 * server.js + the traced node_modules subset, but leaves two pieces
 * outside that the docs require us to copy: public/ and .next/static/.
 * This script finishes the job and sanity-checks the result — including
 * the exclusion that keeps the repo's real data/ OUT of the bundle
 * (see next.config.ts outputFileTracingExcludes). It also removes exact
 * build-only paths the tracer sweeps in: plugin authoring projects,
 * old installers and the development Electron runtime. Broad trace exclusions break externals.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { validateCorePackages } from "./build-core-plugins.mjs";
import { buildPluginAuthoring } from "./build-plugin-authoring.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");

const copyTree = (from, to) => {
	fs.cpSync(from, to, { recursive: true });
};

const exists = (p) => fs.existsSync(p);

if (!exists(path.join(STANDALONE, "server.js"))) {
	console.error("[build-server] .next/standalone/server.js missing — run `next build` first (output: 'standalone').");
	process.exit(1);
}

// 1) Static assets: public/ → standalone/public, .next/static → standalone/.next/static
const staticFrom = path.join(ROOT, ".next", "static");
const staticTo = path.join(STANDALONE, ".next", "static");
if (!exists(staticFrom)) {
	console.error("[build-server] .next/static missing — the build looks incomplete.");
	process.exit(1);
}
copyTree(staticFrom, staticTo);
if (exists(path.join(ROOT, "public"))) {
	copyTree(path.join(ROOT, "public"), path.join(STANDALONE, "public"));
}
// 2) Safety: the repo's real data/ must NEVER ride along in the bundle.
// Next's Turbopack tracer can still copy repo data/ when the checkout has a
// live profile (the excludes cover module traversal, not every traced read).
// Never ship it: refuse symlinks outright, otherwise remove the traced tree
// and leave an explicit warning so a tracing regression stays visible.
const leakedData = path.join(STANDALONE, "data");
if (exists(leakedData)) {
	const stat = fs.lstatSync(leakedData);
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		console.error("[build-server] REFUSING: standalone data/ is not a plain directory.");
		process.exit(1);
	}
	fs.rmSync(leakedData, { recursive: true, force: true });
	console.warn("[build-server] removed traced repo data/ from standalone — check outputFileTracingExcludes if this persists.");
}

// 2b) Safety: the repo's dev SECRETS must never ride along either — the
// same trace sweep that catches data/ shipped the repo-root auth.json
// (the DEV BYOK key store, 0600) byte-identical into the DMG (caught in
// the 2026-10-08 payload audit; excluded in next.config.ts — this guard
// makes a regression loud instead of silent).
const subscriptionSecrets = fs.readdirSync(STANDALONE).filter((name) => /^(chatgpt|github-copilot|xai)-credentials\.json/.test(name));
for (const secret of ["auth.json", ...subscriptionSecrets, ".env", ".env.local"]) {
	if (exists(path.join(STANDALONE, secret))) {
		console.error(`[build-server] REFUSING: standalone contains ${secret} - dev secrets would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}

// The code-exercise runtime must ship in the app (no CDN): public/pyodide/ is
// copied from the pinned npm package at install time (scripts/copy-pyodide.mjs).
// Checked after the data/secret guards so a leaked secret keeps its own error.
if (!exists(path.join(STANDALONE, "public", "pyodide", "pyodide.asm.wasm"))) {
	console.error("[build-server] REFUSING: public/pyodide/ is missing — code exercises could not run in the app.");
	console.error("             Run `node scripts/copy-pyodide.mjs` (needs the pyodide devDependency installed).");
	process.exit(1);
}

// Plugin payload: staged Core packages and the native loader are build assets,
// not traced modules. Copy them explicitly after the data/secret guards.
copyTree(path.join(ROOT, "scripts", "plugin-loader.cjs"), path.join(STANDALONE, "scripts", "plugin-loader.cjs"));
try {
	const core = path.join(ROOT, "core-plugins");
	const packagedCore = path.join(STANDALONE, "core-plugins");
	validateCorePackages(ROOT, core);
	fs.rmSync(packagedCore, { recursive: true, force: true });
	copyTree(core, packagedCore);
	validateCorePackages(ROOT, packagedCore);
} catch (error) {
	console.error("[build-server] REFUSING: Core plugin payload is missing or unsafe. Run npm run plugins:build-core.", error);
	process.exit(1);
}
buildPluginAuthoring({ root: ROOT, standalone: true });

// 2c) Payload curation (2026-10-11): the trace sweep can copy repo-root
// plugins/ (authoring sources/tests), dist/ (previous installers), and the development Electron
// runtime (the demo helper's dev-only require). Neither belongs in the
// server: packaged helpers use process.execPath, the app's own binary.
// Remove ONLY these standalone-root paths AFTER tracing — excluding a
// generic dist/** earlier broke pi-ai / pi-agent-core's runtime dist/.
// Never touch ROOT/dist or ROOT/node_modules/electron (the running app
// and the build runtime); native canvas/resvg packages stay untouched.
for (const extra of ["plugins", "dist", path.join("node_modules", "electron")]) {
	const target = path.join(STANDALONE, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed build-only payload: ${extra}`);
	}
}

// 2d) Payload curation II: traced trees the packaged server never reads at
// runtime — no src/app code opens tests/, docs/, examples/, skills/, the
// Electron shell sources, build/ icons, or the app/components source
// trees from the standalone tree (the
// shell and icons ship from the repo root via electron-builder; the authoring
// docs/examples/skills content rides inside the zip below). Removal is
// exists-guarded: once outputFileTracingExcludes stops tracing these, each
// line becomes a no-op. The unpacked plugin-authoring tree is NOT pruned:
// it is the shipped authoring bundle (docs/types/examples/SKILL) whose
// completeness and link integrity tests/desktop-payload.test.ts pins, while
// public/plugin-authoring/learnharness-plugins.zip is the served download
// copy of the same bundle. Both shipments are deliberate.
for (const extra of ["tests", "docs", "examples", "skills", "electron", "build", "components", "app"]) {
	const target = path.join(STANDALONE, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed non-runtime traced payload: ${extra}`);
	}
}

// 3) Sanity: the runtime-read prompt assets must be present (the teacher
//    agent reads them from disk at request time).
for (const asset of [
	path.join("scripts", "plugin-loader.cjs"),
	path.join("public", "plugin-loader.js"),
	// The served authoring kit (curation II keeps this zip, drops the tree).
	path.join("public", "plugin-authoring", "learnharness-plugins.zip"),
	path.join("src", "agent", "system-prompt.md"),
	path.join("src", "agent", "prompts", "teacher", "20-teaching.md"),
	// The readings writer (docs/readings.md) reads its own prompt tree.
	path.join("src", "agent", "prompts", "readings", "00-base.md"),
	// The reading companion (Discuss, docs/readings.md §14) does too.
	path.join("src", "agent", "prompts", "discuss", "00-base.md"),
	path.join("src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join("src", "agent", "prompts", "lab", "00-base.md"),
	path.join("src", "agent", "prompts", "lab", "10-doctrine.md"),
	path.join("src", "server", "lab", "python_kernel.py"),
]) {
	if (!exists(path.join(STANDALONE, asset))) {
		console.error(`[build-server] prompt asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

console.log("[build-server] server payload ready:", STANDALONE);