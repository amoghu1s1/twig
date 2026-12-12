/** Build the complete offline authoring skill. No runtime/plugin discovery or learner data. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";

export const AUTHORING_DOCS = [
	"plugin-authoring.md", "plugin-architecture.md", "plugin-question-contract.md",
	"plugin-problem-contract.md", "plugin-session-extension-contract.md", "plugin-tree-contract.md",
	"plugin-view-context.md", "dialog-overlay-contract.md", "plugin-examples.md",
];
export const AUTHORING_EXAMPLES = ["hello-plugin", "managed-agent", "teaching-extension"];
export const AUTHORING_PROJECTS = ["flashcards", "coding-questions", "drawing-pad", "rich-code-blocks", "ui-showcase"];
const PROJECT_FILES = [".gitignore", "README.md", "LICENSE", "THIRD-PARTY.md", "FSRS-LICENSE.txt", "manifest.json", "package.json", "package-lock.json", "tsconfig.json"];
const PROJECT_DIRECTORIES = ["src", "scripts", "tests", "licenses"];
export const AUTHORING_ZIP = "learnharness-plugins.zip";

/** Admit every component below the intended source root before dereferencing it.
 * Final-component checks alone miss linked parent directories. */
function sourcePath(root, source, kind) {
	root = path.resolve(root);
	const filename = path.resolve(source), relative = path.relative(root, filename);
	if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw Error(`Refusing authoring source outside root: ${filename}`);
	let current = root;
	const components = relative ? ["", ...relative.split(path.sep)] : [""];
	for (let index = 0; index < components.length; index++) {
		current = path.join(current, components[index]);
		const stat = fs.lstatSync(current);
		if (stat.isSymbolicLink()) throw Error(`Refusing authoring source symlink: ${current}`);
		const directory = index < components.length - 1 || kind === "directory";
		if (directory ? !stat.isDirectory() : !stat.isFile()) throw Error(`Refusing non-${directory ? "directory" : "file"} authoring source: ${current}`);
	}
	return filename;
}
function files(directory, prefix = "", root = directory) {
	return fs.readdirSync(sourcePath(root, directory, "directory"), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en")).flatMap(entry => {
		const relative = prefix + entry.name, filename = path.join(directory, entry.name);
		if (entry.isSymbolicLink()) throw Error(`Refusing authoring symlink: ${filename}`);
		if (entry.isDirectory()) {
			if (["data", "node_modules", ".git"].includes(entry.name)) throw Error(`Refusing non-authoring directory: ${filename}`);
			return files(filename, relative + "/", root);
		}
		if (!entry.isFile() || /^(?:\.env(?:\..*)?|auth\.json|.*-credentials\.json.*)$/.test(entry.name)) throw Error(`Refusing non-authoring file: ${filename}`);
		return [{ name: relative, data: fs.readFileSync(sourcePath(root, filename, "file")) }];
	});
}

/** Deterministic ZIP32, stored entries: the offline kit contains documentation and canonical source references.
 * Fixed DOS date, UTF-8 names and regular-file attributes; no platform zip executable. */
export function createAuthoringZip(entries) {
	if (entries.length > 65535) throw Error("Too many authoring ZIP entries");
	const local = [], central = [], names = new Set();
	let offset = 0;
	for (const { name, data } of entries) {
		if (!name.startsWith("learnharness-plugins/") || name.includes("\\") || name.split("/").some(part => !part || part === "." || part === "..") || names.has(name)) throw Error(`Invalid authoring ZIP path: ${name}`);
		names.add(name);
		const filename = Buffer.from(name), bytes = Buffer.from(data);
		if (filename.length > 65535 || bytes.length >= 0xffffffff || offset >= 0xffffffff) throw Error("Authoring ZIP32 limit exceeded");
		const checksum = crc32(bytes);
		const header = Buffer.alloc(30);
		header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
		header.writeUInt16LE(33, 12); // 1980-01-01, 00:00:00
		header.writeUInt32LE(checksum, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(filename.length, 26);
		local.push(header, filename, bytes);
		const record = Buffer.alloc(46);
		record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(0x314, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(33, 14);
		record.writeUInt32LE(checksum, 16); record.writeUInt32LE(bytes.length, 20); record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(filename.length, 28);
		record.writeUInt32LE(0o100644 * 65536, 38); record.writeUInt32LE(offset, 42);
		central.push(record, filename);
		offset += header.length + filename.length + bytes.length;
	}
	const directory = Buffer.concat(central), end = Buffer.alloc(22);
	if (offset + directory.length >= 0xffffffff) throw Error("Authoring ZIP32 limit exceeded");
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
	return Buffer.concat([...local, directory, end]);
}

function copyFile(root, source, destination) {
	const admitted = sourcePath(root, source, "file");
	fs.mkdirSync(path.dirname(destination), { recursive: true });
	fs.copyFileSync(admitted, destination);
}
function copyDirectory(root, source, destination) {
	for (const entry of files(source, "", root)) {
		const filename = path.join(destination, entry.name);
		fs.mkdirSync(path.dirname(filename), { recursive: true }); fs.writeFileSync(filename, entry.data);
	}
}
function ownedOutput(root, destination) {
	const relative = path.relative(root, destination);
	if (relative.startsWith("..") || path.isAbsolute(relative) || !relative || !["dist", ".next", "public"].includes(relative.split(path.sep)[0]) || relative.split(path.sep).length < 2) throw Error(`Refusing unsafe authoring output: ${destination}`);
	let current = root;
	for (const part of relative.split(path.sep)) {
		current = path.join(current, part);
		if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error(`Refusing symlinked authoring output: ${current}`);
	}
}

/** Newest mtime under a file/tree, or null when freshness cannot be proven
 *  (missing path, symlink, unreadable entry) — the build then runs and
 *  reports the precise refusal itself. */
function newestMtime(filename) {
	try {
		const stat = fs.lstatSync(filename);
		if (stat.isSymbolicLink()) return null;
		if (stat.isFile()) return stat.mtimeMs;
		if (!stat.isDirectory()) return null;
		let newest = -Infinity;
		for (const name of fs.readdirSync(filename)) {
			const child = newestMtime(path.join(filename, name));
			if (child === null) return null;
			if (child > newest) newest = child;
		}
		return newest;
	} catch { return null; }
}
/** Skip predicate for one output mode. Inputs mirror exactly what the build
 *  stages: root LICENSE, package.json (version → bundle.json + example
 *  manifests), install-plugin-local.mjs, the AUTHORING_DOCS, skills SKILL.md
 *  + README, every example's README + dist tree, every project file/directory
 *  the build copies (PROJECT_FILES / PROJECT_DIRECTORIES), this script, the
 *  two generator scripts it spawns, and src/core (their tsc/reference
 *  inputs). Outputs: the unpacked directory tree and the zip beside it —
 *  the zip is written last, so fresh means: zip exists, bundle.json parses
 *  with this app version, no input is newer than the zip, and no file in
 *  the unpacked tree is newer than the zip either (a post-build stray or
 *  edit trips it, and the rebuild wipes strays). */
function authoringOutputsFresh(root, directory, archiveOutput, appVersion) {
	try {
		const zipStat = fs.lstatSync(archiveOutput);
		if (!zipStat.isFile() || zipStat.isSymbolicLink() || zipStat.size === 0) return false;
		const metadata = JSON.parse(fs.readFileSync(path.join(directory, "bundle.json"), "utf8"));
		if (metadata.appVersion !== appVersion) return false;
		if (newestMtime(directory) === null || newestMtime(directory) > zipStat.mtimeMs) return false;
		let newestInput = -Infinity;
		const consider = (filename, required = true) => {
			if (!required && !fs.lstatSync(filename, { throwIfNoEntry: false })) return true;
			const mtime = newestMtime(filename);
			if (mtime === null) return false;
			if (mtime > newestInput) newestInput = mtime;
			return true;
		};
		const singles = [
			"LICENSE", "package.json", path.join("scripts", "install-plugin-local.mjs"),
			path.join("scripts", "build-plugin-authoring.mjs"), path.join("scripts", "build-plugin-types.mjs"),
			path.join("scripts", "build-plugin-api-reference.mjs"),
			path.join("skills", "learnharness-plugins", "SKILL.md"), path.join("skills", "learnharness-plugins", "README.md"),
			...AUTHORING_DOCS.map(name => path.join("docs", name)),
		];
		for (const relative of singles) if (!consider(path.join(root, relative))) return false;
		if (!consider(path.join(root, "src", "core"), false)) return false;
		for (const id of AUTHORING_EXAMPLES) {
			const source = path.join(root, "examples", "plugins", id);
			if (!consider(path.join(source, "README.md")) || !consider(path.join(source, "dist"))) return false;
		}
		for (const id of AUTHORING_PROJECTS) {
			const source = path.join(root, "plugins", id);
			for (const filename of PROJECT_FILES) if (!consider(path.join(source, filename), false)) return false;
			for (const dirname of PROJECT_DIRECTORIES) if (!consider(path.join(source, dirname), false)) return false;
		}
		return newestInput <= zipStat.mtimeMs;
	} catch { return false; }
}

export function buildPluginAuthoring({ root = path.resolve(import.meta.dirname, ".."), standalone = false, force = false } = {}) {
	const base = standalone ? path.join(root, ".next", "standalone") : root;
	const directory = path.join(base, standalone ? "plugin-authoring" : "dist/plugin-authoring");
	const publicDirectory = path.join(base, "public", "plugin-authoring");
	ownedOutput(root, directory); ownedOutput(root, publicDirectory);
	const app = JSON.parse(fs.readFileSync(sourcePath(root, path.join(root, "package.json"), "file"), "utf8"));
	if (!/^\d+\.\d+\.\d+$/.test(app.version)) throw Error("Authoring requires a numeric app version");
	const archiveOutput = path.join(publicDirectory, AUTHORING_ZIP);
	if (!force && authoringOutputsFresh(root, directory, archiveOutput, app.version)) {
		const metadata = JSON.parse(fs.readFileSync(path.join(directory, "bundle.json"), "utf8"));
		let entries = 0;
		(function count(current) {
			for (const name of fs.readdirSync(current)) {
				const filename = path.join(current, name);
				if (fs.lstatSync(filename).isDirectory()) count(filename); else entries++;
			}
		})(directory);
		console.log("[plugin-authoring] up to date — skipping rebuild (use --force to rebuild):", archiveOutput);
		return { directory, archive: archiveOutput, metadata, entries };
	}
	const stage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-authoring-")));
	try {
		copyFile(root, path.join(root, "LICENSE"), path.join(stage, "LICENSE"));
		copyFile(root, path.join(root, "scripts", "install-plugin-local.mjs"), path.join(stage, "tools", "install-plugin-local.mjs"));
		for (const filename of AUTHORING_DOCS) copyFile(root, path.join(root, "docs", filename), path.join(stage, "docs", filename));
		for (const id of AUTHORING_EXAMPLES) {
			const source = path.join(root, "examples", "plugins", id), destination = path.join(stage, "examples", "plugins", id);
			copyFile(root, path.join(source, "README.md"), path.join(destination, "README.md"));
			copyDirectory(root, path.join(source, "dist"), path.join(destination, "dist"));
			const manifestPath = path.join(destination, "dist", "manifest.json"), manifest = JSON.parse(fs.readFileSync(sourcePath(stage, manifestPath, "file"), "utf8"));
			if (manifest.id !== id || manifest.apiVersion !== 1) throw Error(`Invalid authoring example: ${id}`);
			manifest.minAppVersion = app.version;
			fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, "\t") + "\n");
		}
		// Export canonical source references, never local builds, SDKs, dependencies or learner data.
		for (const id of AUTHORING_PROJECTS) {
			const source = sourcePath(root, path.join(root, "plugins", id), "directory"), destination = path.join(stage, "plugins", id);
			for (const filename of PROJECT_FILES) if (fs.lstatSync(path.join(source, filename), { throwIfNoEntry: false })) copyFile(root, path.join(source, filename), path.join(destination, filename));
			for (const dirname of PROJECT_DIRECTORIES) if (fs.lstatSync(path.join(source, dirname), { throwIfNoEntry: false })) copyDirectory(root, path.join(source, dirname), path.join(destination, dirname));
			for (const filename of ["README.md", "LICENSE", "manifest.json", "package.json", "package-lock.json"]) sourcePath(stage, path.join(destination, filename), "file");
		}
		const skill = fs.readFileSync(sourcePath(root, path.join(root, "skills", "learnharness-plugins", "SKILL.md"), "file"), "utf8").replaceAll("../../docs/", "./docs/").replaceAll("../../examples/", "./examples/");
		fs.writeFileSync(path.join(stage, "SKILL.md"), skill);
		copyFile(root, path.join(root, "skills", "learnharness-plugins", "README.md"), path.join(stage, "README.md"));
		const types = spawnSync(process.execPath, [sourcePath(root, path.join(root, "scripts", "build-plugin-types.mjs"), "file"), path.join(stage, "types")], { cwd: root, stdio: "inherit" });
		if (types.error || types.status !== 0) throw Error(`Authoring API declaration emission failed: ${types.error ?? types.status}`);
		const reference = spawnSync(process.execPath, [sourcePath(root, path.join(root, "scripts", "build-plugin-api-reference.mjs"), "file"), path.join(stage, "types"), path.join(stage, "docs", "plugin-api")], { cwd: root, stdio: "inherit" });
		if (reference.error || reference.status !== 0) throw Error(`Authoring API reference generation failed: ${reference.error ?? reference.status}`);
		const sdk = JSON.parse(fs.readFileSync(sourcePath(stage, path.join(stage, "types", "package.json"), "file"), "utf8"));
		const metadata = { appVersion: app.version, pluginApiVersion: 1, sdkVersion: sdk.version };
		fs.writeFileSync(path.join(stage, "bundle.json"), JSON.stringify(metadata, null, "\t") + "\n");
		const entries = files(stage).map(entry => ({ ...entry, name: "learnharness-plugins/" + entry.name }));
		const archive = createAuthoringZip(entries);
		fs.rmSync(directory, { recursive: true, force: true }); fs.mkdirSync(directory, { recursive: true });
		fs.cpSync(stage, directory, { recursive: true });
		fs.mkdirSync(publicDirectory, { recursive: true });
		const output = path.join(publicDirectory, AUTHORING_ZIP);
		if (fs.lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error(`Refusing symlinked authoring ZIP: ${output}`);
		fs.writeFileSync(output, archive);
		console.log("[plugin-authoring] complete skill ready:", output);
		return { directory, archive: output, metadata, entries: entries.length };
	} finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	if (process.argv.slice(2).some(argument => !["--standalone", "--force"].includes(argument))) throw Error("Usage: node scripts/build-plugin-authoring.mjs [--standalone] [--force]");
	buildPluginAuthoring({ standalone: process.argv.includes("--standalone"), force: process.argv.includes("--force") });
}
