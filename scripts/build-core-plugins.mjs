/** Build app-owned packages only. Never installs into a learning-data profile. */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parsePluginManifest, PLUGIN_ID_PATTERN } from "../src/core/plugins.ts";

const exists = filename => { try { fs.lstatSync(filename); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };
function directory(filename) {
	const stat = fs.lstatSync(filename);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe Core plugin directory: ${filename}`);
}
export function readCoreCatalog(root) {
	const filename = path.join(root, "core-plugins.json");
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error("Unsafe Core plugin catalog");
	const ids = JSON.parse(fs.readFileSync(filename, "utf8"));
	if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)) || new Set(ids).size !== ids.length) throw new Error("Invalid Core plugin catalog");
	return ids;
}
function safeTree(root) {
	directory(root);
	function visit(current) {
		for (const name of fs.readdirSync(current)) {
			if (/^(data|core-plugin-data|node_modules|src|tests|\.sdk|\.git)$/.test(name) || /^(\.env($|\.)|auth\.json($|\.)|(chatgpt|github-copilot|xai)-credentials\.json)/.test(name) || /\.(ts|tsx)$/.test(name) || /^(package|package-lock)\.json$/.test(name)) throw new Error(`Refusing unsafe Core package content: ${path.join(current, name)}`);
			const filename = path.join(current, name), stat = fs.lstatSync(filename);
			if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`Unsafe Core package file: ${filename}`);
			if (stat.isDirectory()) visit(filename);
		}
	}
	visit(root);
}
function validatePackage(root, code, id) {
	safeTree(code);
	const appVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
	const manifest = parsePluginManifest(JSON.parse(fs.readFileSync(path.join(code, "manifest.json"), "utf8")), id, appVersion);
	for (const entry of [manifest.main, manifest.backend, manifest.styles].filter(Boolean)) {
		if (!fs.lstatSync(path.join(code, entry)).isFile()) throw new Error(`Missing Core package entry: ${id}/${entry}`);
	}
}
export function validateCorePackages(root, packages) {
	directory(packages);
	const ids = readCoreCatalog(root);
	if (JSON.stringify(fs.readdirSync(packages).sort()) !== JSON.stringify([...ids].sort())) throw new Error("Core package directories do not match the catalog");
	for (const id of ids) validatePackage(root, path.join(packages, id), id);
}
function publicCodePermissions(root) {
	// A mkdtemp staging root is 0700; app code must also be readable by users
	// other than the build account. Never apply these modes to learner data.
	fs.chmodSync(root, 0o755);
	for (const name of fs.readdirSync(root)) {
		const file = path.join(root, name), stat = fs.lstatSync(file);
		if (stat.isDirectory()) publicCodePermissions(file);
		else fs.chmodSync(file, stat.mode & 0o111 ? 0o755 : 0o644);
	}
}
function runNpm(args, cwd) {
	if (!process.env.npm_execpath) throw new Error("Run through npm run plugins:build-core; run npm run plugins:setup first on a fresh checkout");
	const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${path.basename(cwd)} build failed (${result.signal ?? result.status})`);
}
/** Newest mtime under `filename` (file or tree), or null when freshness
 *  cannot be proven (missing path, symlink, unreadable entry) — callers then
 *  run the real build, which reports the precise refusal. `skip` names
 *  directory entries excluded from the walk. */
function newestMtime(filename, skip = new Set()) {
	try {
		const stat = fs.lstatSync(filename);
		if (stat.isSymbolicLink()) return null;
		if (stat.isFile()) return stat.mtimeMs;
		if (!stat.isDirectory()) return null;
		let newest = -Infinity;
		for (const name of fs.readdirSync(filename)) {
			if (skip.has(name)) continue;
			const child = newestMtime(path.join(filename, name), skip);
			if (child === null) return null;
			if (child > newest) newest = child;
		}
		return newest;
	} catch { return null; }
}
function fileSet(directoryName) {
	const found = new Set();
	(function visit(current, relative) {
		for (const name of fs.readdirSync(current)) {
			const child = path.join(current, name), rel = relative ? `${relative}/${name}` : name, stat = fs.lstatSync(child);
			if (stat.isDirectory()) visit(child, rel);
			else if (stat.isFile()) found.add(rel);
			else throw new Error(`Unsafe Core package file: ${child}`);
		}
	})(directoryName, "");
	return found;
}
/** Skip predicate: staged outputs already carry the current inputs.
 *  Inputs per catalog plugin: plugins/<id>/** (src, scripts, dist, licenses,
 *  manifest/package/lockfiles, .sdk) excluding node_modules (dep content is
 *  proxied by package-lock.json — a hand-patched node_modules without a lock
 *  change is the blind spot --force exists for), tests and data; plus the
 *  root catalog, app package.json, this script and the manifest parser.
 *  Fresh iff validation passes, every staged file set equals its dist file
 *  set (no stale extras, none missing), and the oldest output is at least as
 *  new as the newest input. Outputs are cpSync copies, so their mtimes are
 *  the copy time — after the inputs they were built from. */
function coreOutputsFresh(root, ids, out) {
	try {
		if (!exists(out)) return false;
		const source = path.join(root, "plugins");
		const skip = new Set(["node_modules", "tests", "data", ".git"]);
		let newestInput = -Infinity;
		const consider = (filename) => {
			const mtime = newestMtime(filename, skip);
			if (mtime === null) return false;
			if (mtime > newestInput) newestInput = mtime;
			return true;
		};
		for (const filename of [
			path.join(root, "core-plugins.json"), path.join(root, "package.json"),
			path.join(root, "scripts", "build-core-plugins.mjs"), path.join(root, "src", "core", "plugins.ts"), path.join(root, "src", "core", "plugin-v2.ts"),
		]) if (!consider(filename)) return false;
		validateCorePackages(root, out);
		for (const id of ids) {
			const project = path.join(source, id), dist = path.join(project, "dist"), staged = path.join(out, id);
			if (!exists(dist) || !consider(project)) return false;
			const expected = fileSet(dist), actual = fileSet(staged);
			if (expected.size !== actual.size || [...expected].some(name => !actual.has(name))) return false;
		}
		// Oldest staged output must be at least as new as the newest input.
		let oldestOutput = Infinity;
		for (const id of ids) {
			const mtime = newestMtime(path.join(out, id));
			if (mtime === null) return false;
			if (mtime < oldestOutput) oldestOutput = mtime;
		}
		return newestInput <= oldestOutput;
	} catch { return false; }
}
export function buildCorePlugins(root, { run = runNpm, force = false } = {}) {
	const ids = readCoreCatalog(root), source = path.join(root, "plugins"), out = path.join(root, "core-plugins");
	directory(source);
	if (exists(out)) safeTree(out); // Never clean away accidentally misplaced data or linked files.
	if (!force && coreOutputsFresh(root, ids, out)) {
		console.log("[core-plugins] up to date — skipping rebuild (use --force to rebuild)");
		return;
	}
	const staged = fs.mkdtempSync(path.join(root, ".core-plugins-build-"));
	const previous = path.join(root, `.core-plugins-backup-${randomUUID()}`);
	try {
		for (const id of ids) {
			const project = path.join(source, id), code = path.join(project, "dist");
			directory(project); if (exists(code)) safeTree(code);
			run(["run", "build"], project);
			validatePackage(root, code, id);
			fs.cpSync(code, path.join(staged, id), { recursive: true });
		}
		validateCorePackages(root, staged);
		publicCodePermissions(staged);
		const hadPrevious = exists(out);
		if (hadPrevious) fs.renameSync(out, previous);
		try { fs.renameSync(staged, out); }
		catch (error) { if (hadPrevious) fs.renameSync(previous, out); throw error; }
		if (hadPrevious) fs.rmSync(previous, { recursive: true });
		console.log(`[core-plugins] built ${ids.join(", ")} into ${out}`);
	} finally { if (exists(staged)) fs.rmSync(staged, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try { buildCorePlugins(path.resolve(import.meta.dirname, ".."), { force: process.argv.includes("--force") }); }
	catch (error) { console.error("[core-plugins]", error); process.exitCode = 1; }
}
