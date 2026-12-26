/** Learning Paths v2 — Atomic tmp+rename JSON & verbatim Markdown store under `ctx.dataDirectory`.
 *  Settings live in Twig v2 `ctx.config`, never here. Host-reserved entries are never touched.
 *  Note: v1 `learning-paths.json` migration is intentionally unsupported in v2. */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	DomainValidationError, MAX_WORKSPACE_ITEMS, MAX_WORKSPACE_ITEM_TITLE_LENGTH, MAX_WORKSPACE_NOTE_BYTES,
	WORKSPACE_ITEM_KINDS, WORKSPACE_LINK_RELS, isSourceId, parseLearningPath, parseUploadedSourceReference,
	parseWorkspaceItem, parseWorkspaceManifest, validateLearningPath,
	type LearningPath, type UploadedSourceReference, type WorkspaceItem, type WorkspaceItemKind,
	type WorkspaceItemLink, type WorkspaceLinkRel, type WorkspaceManifest,
} from "./schema.ts";

export const STORE_SCHEMA_VERSION = 2;
export const MIN_SUPPORTED_SCHEMA_VERSION = 1;
export const PATHS_DIRECTORY = "paths";
export const SOURCES_DIRECTORY = "sources";
export const SOURCE_INDEX_FILE = "index.json";
export const WORKSPACES_DIRECTORY = "workspaces";
export const WORKSPACE_MANIFEST_FILE = "manifest.json";
export const WORKSPACE_FILES_DIRECTORY = "files";
export const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

export type StoreErrorCode = "corrupt" | "newer-schema" | "unsupported-schema" | "unsafe" | "conflict" | "io";
export class StoreError extends Error {
	readonly code: StoreErrorCode;
	constructor(code: StoreErrorCode, message: string, options?: { cause?: unknown }) {
		super(message, options); this.name = "StoreError"; this.code = code;
	}
}
export interface SavedSource { readonly reference: UploadedSourceReference; readonly deduplicated: boolean; }

export function assertSourceId(value: unknown): string {
	if (!isSourceId(value)) throw new StoreError("io", "Invalid source ID: expected a UUID.");
	return value.toLowerCase();
}

const PATH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const serialize = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const slugify = (title: string): string =>
	title.toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "item";
const escapeYaml = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
const yamlScalar = (raw: string): string => {
	const q = /^"([\s\S]*)"$/.exec(raw);
	return q ? q[1]!.replace(/\\(.)/g, (_m, c: string) => (c === "n" ? "\n" : c)) : raw;
};

function assertSafeDir(dir: string, label: string, create = false): void {
	const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
	if (stat?.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to follow symlinked ${label}: ${dir}.`);
	if (stat && !stat.isDirectory()) throw new StoreError("corrupt", `Learning Path ${label} is not a directory: ${dir}.`);
	if (!stat && create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function resolveContained(baseDir: string, entryName: string, id: string, label: string): string {
	if (!PATH_ID_RE.test(id) || id.includes("..")) throw new StoreError("unsafe", `Invalid Learning Path id: ${JSON.stringify(id)}.`);
	const base = path.resolve(baseDir);
	const resolved = path.resolve(base, entryName);
	if (!resolved.startsWith(`${base}${path.sep}`)) throw new StoreError("unsafe", `Refusing to resolve ${label} outside ${base}: ${resolved}.`);
	return resolved;
}

function readJsonFile(filename: string): unknown | undefined {
	const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
	if (!stat) return undefined;
	if (stat.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to follow symlinked file: ${filename}.`);
	if (!stat.isFile()) throw new StoreError("corrupt", `Learning Path entry is not a regular file: ${filename}.`);
	try { return JSON.parse(fs.readFileSync(filename, "utf8")); }
	catch { throw new StoreError("corrupt", `Learning Path data at ${filename} is corrupt: invalid JSON.`); }
}

function asRecord(value: unknown, filename: string): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new StoreError("corrupt", `Learning Path data at ${filename} is corrupt: expected a JSON object.`);
	}
	return value as Record<string, unknown>;
}

function readSchemaVersion(record: Record<string, unknown>, filename: string): number {
	const v = record.schemaVersion;
	if (!Number.isSafeInteger(v) || (v as number) < 0) throw new StoreError("corrupt", `Missing/invalid schemaVersion in ${filename}.`);
	if ((v as number) > STORE_SCHEMA_VERSION) throw new StoreError("newer-schema", `${filename} uses newer schemaVersion ${v} (max ${STORE_SCHEMA_VERSION}).`);
	if ((v as number) < MIN_SUPPORTED_SCHEMA_VERSION) throw new StoreError("unsupported-schema", `${filename} uses unsupported schemaVersion ${v}.`);
	return v as number;
}

function readRevision(record: Record<string, unknown>, filename: string): number {
	const rev = record.revision;
	if (!Number.isSafeInteger(rev) || (rev as number) < 0) throw new StoreError("corrupt", `Invalid revision in ${filename}.`);
	return rev as number;
}

function syncDir(directory: string): void {
	let fd: number | undefined;
	try { fd = fs.openSync(directory, "r"); fs.fsyncSync(fd); } catch { /* best-effort */ }
	finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
}

function atomicWrite(filename: string, content: string): void {
	if (fs.lstatSync(filename, { throwIfNoEntry: false })?.isSymbolicLink()) {
		throw new StoreError("unsafe", `Refusing to overwrite symlinked file: ${filename}.`);
	}
	const tmp = `${filename}.${randomUUID()}.tmp`;
	let fd: number | undefined;
	try {
		fd = fs.openSync(tmp, "wx", 0o600);
		fs.writeFileSync(fd, content, "utf8");
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		fs.renameSync(tmp, filename);
		syncDir(path.dirname(filename));
	} finally {
		if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
		try { fs.unlinkSync(tmp); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
	}
}

function writeWorkspaceContent(filename: string, item: WorkspaceItem, content: string): void {
	const lines = ["---", `id: ${escapeYaml(item.id)}`, `kind: ${item.kind}`, `title: ${escapeYaml(item.title)}`, `addedAt: "${item.addedAt}"`];
	if (item.links.length > 0) {
		lines.push("links:");
		for (const l of item.links) lines.push(`  - to: ${l.to}`, `    rel: ${l.rel}`);
	}
	lines.push("---", "");
	atomicWrite(filename, lines.join("\n") + content);
}

function readWorkspaceStripped(filename: string): string {
	const raw = fs.readFileSync(filename, "utf8").replace(/\r\n?/g, "\n");
	if (!raw.startsWith("---\n")) return raw;
	const end = raw.indexOf("\n---\n", 4);
	return end === -1 ? raw : raw.slice(end + 5);
}

interface WorkspaceFrontmatter {
	readonly id: string; readonly kind: WorkspaceItemKind; readonly title: string;
	readonly addedAt: string; readonly links: readonly WorkspaceItemLink[];
}

function parseFrontmatter(rawInput: string): WorkspaceFrontmatter | null {
	const raw = rawInput.replace(/\r\n?/g, "\n");
	if (!raw.startsWith("---\n")) return null;
	const end = raw.indexOf("\n---\n", 4);
	if (end === -1) return null;
	const fields: Record<string, string> = {};
	const links: WorkspaceItemLink[] = [];
	let inLinks = false;
	let pendingLink: { to?: string; rel?: WorkspaceLinkRel } | null = null;
	const flushPending = () => {
		if (pendingLink?.to) links.push({ to: pendingLink.to, rel: pendingLink.rel ?? "informs" });
		pendingLink = null;
	};
	for (const line of raw.slice(4, end).split("\n")) {
		const top = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
		if (top?.[1] !== undefined && top[2] !== undefined) {
			flushPending();
			if (top[1] === "links") { inLinks = true; continue; }
			fields[top[1]] = yamlScalar(top[2]); inLinks = false; continue;
		}
		if (!inLinks) continue;
		const dashTo = /^\s*-\s*to:\s*(.+)$/.exec(line);
		if (dashTo?.[1] !== undefined) { flushPending(); pendingLink = { to: yamlScalar(dashTo[1]) }; continue; }
		const dashRel = /^\s*-\s*rel:\s*(.+)$/.exec(line);
		if (dashRel?.[1] !== undefined) {
			flushPending();
			const rel = yamlScalar(dashRel[1]);
			pendingLink = (WORKSPACE_LINK_RELS as readonly string[]).includes(rel) ? { rel: rel as WorkspaceLinkRel } : {};
			continue;
		}
		const contTo = /^\s+to:\s*(.+)$/.exec(line);
		if (contTo?.[1] !== undefined && pendingLink) { pendingLink.to = yamlScalar(contTo[1]); continue; }
		const contRel = /^\s+rel:\s*(.+)$/.exec(line);
		if (contRel?.[1] !== undefined && pendingLink) {
			const rel = yamlScalar(contRel[1]);
			if ((WORKSPACE_LINK_RELS as readonly string[]).includes(rel)) pendingLink.rel = rel as WorkspaceLinkRel;
		}
	}
	flushPending();
	const { id, kind } = fields;
	if (!id || !isSourceId(id) || !kind || !(WORKSPACE_ITEM_KINDS as readonly string[]).includes(kind)) return null;
	return { id, kind: kind as WorkspaceItemKind, title: fields.title ?? "", addedAt: fields.addedAt ?? "", links };
}

export interface LearningPathStore {
	readonly directory: string;
	paths(): readonly LearningPath[];
	path(id: string): LearningPath | null;
	pathRevision(id: string): number;
	savePath(value: unknown, options?: { expectedRevision?: number }): LearningPath;
	deletePath(id: string): boolean;
	sources(): readonly UploadedSourceReference[];
	saveSource(value: { name: string; markdown: string } | unknown): SavedSource;
	readSource(sourceId: string): string | null;
	removeSource(sourceId: string): void;
	listSourceIds(): readonly string[];
	workspace(pathId: string): WorkspaceManifest | null;
	ensureWorkspaceDirectory(pathId: string): string;
	saveWorkspaceItem(pathId: string, value: unknown, content?: string, options?: { upsert?: boolean }): WorkspaceItem;
	updateWorkspaceItemMeta(pathId: string, itemId: string, value: unknown): WorkspaceItem;
	syncWorkspaceFromFiles(pathId: string): { manifest: WorkspaceManifest | null; changed: boolean };
	deleteWorkspaceItem(pathId: string, itemId: string): boolean;
	readWorkspaceItemContent(pathId: string, itemId: string): string | null;
	workspaceItemFile(pathId: string, itemId: string): string | null;
}

export function openLearningPathStore(dataDirectory: string): LearningPathStore {
	const directory = path.resolve(dataDirectory);
	const rootStat = fs.lstatSync(directory, { throwIfNoEntry: false });
	if (rootStat?.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to follow symlinked data directory: ${directory}`);
	if (rootStat && !rootStat.isDirectory()) throw new StoreError("io", `Learning Path data directory is not a directory: ${directory}`);
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

	const pathsDir = path.join(directory, PATHS_DIRECTORY);
	const workspacesDir = path.join(directory, WORKSPACES_DIRECTORY);
	const sourcesDir = path.join(directory, SOURCES_DIRECTORY);
	assertSafeDir(pathsDir, "paths directory");
	assertSafeDir(workspacesDir, "workspaces directory");
	assertSafeDir(sourcesDir, "sources directory");

	const pathFile = (id: string) => resolveContained(pathsDir, `${id}.json`, id, "path file");
	const workspaceDir = (id: string) => resolveContained(workspacesDir, id, id, "workspace directory");
	const manifestFile = (id: string) => path.join(workspaceDir(id), WORKSPACE_MANIFEST_FILE);
	const sourceFile = (sourceId: string) => path.join(sourcesDir, `${assertSourceId(sourceId)}.md`);
	const assertItemId = (v: unknown): string => {
		if (typeof v !== "string" || !isSourceId(v)) throw new StoreError("io", "Invalid workspace item ID: expected a UUID.");
		return v;
	};

	let pathsState: LearningPath[] = [];
	const revisions = new Map<string, number>();
	if (fs.existsSync(pathsDir)) {
		for (const entry of fs.readdirSync(pathsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name.endsWith(".tmp") || !entry.name.endsWith(".json")) continue;
			const filename = path.join(pathsDir, entry.name);
			const rec = asRecord(readJsonFile(filename), filename);
			readSchemaVersion(rec, filename);
			const rev = readRevision(rec, filename);
			const res = validateLearningPath(rec.path);
			if (!res.ok) throw new StoreError("corrupt", `Corrupt path at ${filename}: ${res.issues[0]?.path} ${res.issues[0]?.message}`);
			pathFile(res.value.id);
			if (`${res.value.id}.json` !== entry.name) throw new StoreError("corrupt", `Path id "${res.value.id}" does not match ${entry.name}.`);
			pathsState.push(res.value);
			revisions.set(res.value.id, rev);
		}
	}

	let sourceState: { sources: UploadedSourceReference[]; revision: number } = (() => {
		const filename = path.join(sourcesDir, SOURCE_INDEX_FILE);
		const raw = readJsonFile(filename);
		if (raw === undefined) return { sources: [], revision: 0 };
		const rec = asRecord(raw, filename);
		readSchemaVersion(rec, filename);
		const revision = readRevision(rec, filename);
		if (!Array.isArray(rec.sources)) throw new StoreError("corrupt", `Corrupt source index at ${filename}: sources must be an array.`);
		const seen = new Set<string>();
		const sources = rec.sources.map((e, i) => {
			try {
				const p = parseUploadedSourceReference(e);
				if (seen.has(p.sourceId)) throw new StoreError("corrupt", `Duplicate sourceId "${p.sourceId}" in ${filename}`);
				seen.add(p.sourceId);
				return p;
			} catch (err) {
				if (err instanceof DomainValidationError) throw new StoreError("corrupt", `${filename} sources[${i}]: ${err.message}`);
				throw err;
			}
		});
		return { sources, revision };
	})();

	const isStoredSource = (id: string): boolean => {
		const st = fs.lstatSync(sourceFile(id), { throwIfNoEntry: false });
		return Boolean(st?.isFile() && !st.isSymbolicLink());
	};
	const listSourceIdsImpl = (): string[] => !fs.existsSync(sourcesDir) ? []
		: fs.readdirSync(sourcesDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".md"))
			.map((e) => e.name.slice(0, -3)).filter(isSourceId).map((id) => id.toLowerCase()).sort();

	const writeSourceIndex = (sources: UploadedSourceReference[]): void => {
		assertSafeDir(sourcesDir, "sources directory", true);
		const revision = sourceState.revision + 1;
		atomicWrite(path.join(sourcesDir, SOURCE_INDEX_FILE), serialize({ schemaVersion: STORE_SCHEMA_VERSION, revision, sources }));
		sourceState = { sources, revision };
	};

	const loadManifest = (pathId: string): WorkspaceManifest | null => {
		const filename = manifestFile(pathId);
		const raw = readJsonFile(filename);
		if (raw === undefined) return null;
		const rec = asRecord(raw, filename);
		readSchemaVersion(rec, filename);
		let m: WorkspaceManifest;
		try { m = parseWorkspaceManifest(rec); }
		catch (err) { if (err instanceof DomainValidationError) throw new StoreError("corrupt", `Manifest ${filename}: ${err.message}`); throw err; }
		if (m.pathId !== pathId) throw new StoreError("corrupt", `Manifest ${filename} pathId "${m.pathId}" !== "${pathId}".`);
		return m;
	};

	const ensureWsDirs = (pathId: string): string => {
		assertSafeDir(workspacesDir, "workspaces directory", true);
		const dir = workspaceDir(pathId);
		assertSafeDir(dir, "workspace directory", true);
		assertSafeDir(path.join(dir, WORKSPACE_FILES_DIRECTORY), "workspace files directory", true);
		return dir;
	};

	const nodeIdsForPath = (pathId: string): Set<string> => {
		const lp = pathsState.find((p) => p.id === pathId);
		if (!lp) throw new StoreError("io", `Unknown learning path "${pathId}".`);
		return new Set(lp.modules.flatMap((m) => m.nodes.map((n) => n.id)));
	};

	const assertLinksResolve = (item: WorkspaceItem, nodeIds: Set<string>): void => {
		item.links.forEach((l, i) => {
			if (l.to !== "space" && !nodeIds.has(l.to)) throw new DomainValidationError([{ path: `item "${item.id}".links[${i}].to`, message: `unknown node id "${l.to}"` }]);
		});
	};

	const assertExistingWsDirsSafe = (pathId: string): { wsDir: string; filesDir: string } => {
		assertSafeDir(workspacesDir, "workspaces directory");
		const wsDir = workspaceDir(pathId);
		assertSafeDir(wsDir, "workspace directory");
		const filesDir = path.join(wsDir, WORKSPACE_FILES_DIRECTORY);
		assertSafeDir(filesDir, "workspace files directory");
		return { wsDir, filesDir };
	};

	const findContentFile = (itemId: string, filesDir: string): string | null => {
		assertSafeDir(filesDir, "workspace files directory");
		const st = fs.lstatSync(filesDir, { throwIfNoEntry: false });
		if (!st?.isDirectory()) return null;
		const entries = fs.readdirSync(filesDir, { withFileTypes: true });
		for (const e of entries) {
			if ((!e.isFile() && !e.isSymbolicLink()) || !e.name.endsWith(".md")) continue;
			const base = e.name.slice(0, -3);
			if (base === itemId || base.endsWith(`-${itemId}`)) return path.join(filesDir, e.name);
		}
		for (const e of entries) {
			if (!e.isFile() || !e.name.endsWith(".md")) continue;
			const full = path.join(filesDir, e.name);
			try { if (fs.readFileSync(full, "utf8").replace(/\r\n?/g, "\n").split("\n").slice(0, 5).some((l) => new RegExp(`^id:\\s*"?${itemId}"?$`).test(l))) return full; }
			catch { /* transient external editor race */ }
		}
		return null;
	};

	const safeContentPath = (pathId: string, itemId: string): string | null => {
		assertItemId(itemId);
		const { filesDir } = assertExistingWsDirsSafe(pathId);
		const item = loadManifest(pathId)?.items.find((i) => i.id === itemId);
		if (!item || item.kind === "source") return null;
		const file = findContentFile(itemId, filesDir);
		if (!file) return null;
		const st = fs.lstatSync(file, { throwIfNoEntry: false });
		if (!st) return null;
		if (st.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to follow symlinked workspace file: ${file}.`);
		if (!st.isFile()) throw new StoreError("corrupt", `Workspace entry is not a regular file: ${file}.`);
		return file;
	};

	return {
		directory,
		paths: () => pathsState,
		path: (id) => pathsState.find((p) => p.id === id) ?? null,
		pathRevision: (id) => revisions.get(id) ?? 0,

		savePath(value, options) {
			const parsed = parseLearningPath(value);
			const filename = pathFile(parsed.id);
			assertSafeDir(pathsDir, "paths directory", true);
			const currentRev = revisions.get(parsed.id) ?? 0;
			if (options?.expectedRevision !== undefined && options.expectedRevision !== currentRev) {
				throw new StoreError("conflict", `Learning path "${parsed.id}" changed concurrently (expected rev ${options.expectedRevision}, current ${currentRev}). Retry after reloading.`);
			}
			const diskRaw = readJsonFile(filename);
			if (diskRaw !== undefined) {
				const diskRev = readRevision(asRecord(diskRaw, filename), filename);
				if (options?.expectedRevision !== undefined && diskRev !== options.expectedRevision) {
					throw new StoreError("conflict", `Learning path "${parsed.id}" changed on disk (expected rev ${options.expectedRevision}, disk ${diskRev}). Retry after reloading.`);
				}
			}
			const nextRev = currentRev + 1;
			atomicWrite(filename, serialize({ schemaVersion: STORE_SCHEMA_VERSION, revision: nextRev, path: parsed }));
			const idx = pathsState.findIndex((p) => p.id === parsed.id);
			pathsState = idx === -1 ? [...pathsState, parsed] : pathsState.map((p, i) => (i === idx ? parsed : p));
			revisions.set(parsed.id, nextRev);
			return parsed;
		},

		deletePath(id) {
			if (!pathsState.some((p) => p.id === id)) return false;
			const filename = pathFile(id);
			if (fs.lstatSync(filename, { throwIfNoEntry: false })?.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to delete symlinked file: ${filename}.`);
			const wsDir = workspaceDir(id);
			const wsStat = fs.lstatSync(wsDir, { throwIfNoEntry: false });
			if (wsStat?.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to delete symlinked workspace: ${wsDir}.`);
			if (wsStat && !wsStat.isDirectory()) throw new StoreError("corrupt", `Workspace entry is not a directory: ${wsDir}.`);
			try { fs.unlinkSync(filename); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
			syncDir(pathsDir);
			if (wsStat) { fs.rmSync(wsDir, { recursive: true, force: true }); syncDir(workspacesDir); }
			pathsState = pathsState.filter((p) => p.id !== id);
			revisions.delete(id);
			return true;
		},

		sources() {
			const indexed = sourceState.sources.filter((s) => isStoredSource(s.sourceId));
			const known = new Set(indexed.map((s) => s.sourceId));
			const orphans = listSourceIdsImpl().filter((id) => !known.has(id)).map((sourceId) => {
				const st = fs.statSync(sourceFile(sourceId));
				return { sourceId, name: `${sourceId}.md`, uploadedAt: st.mtime.toISOString(), byteSize: st.size };
			});
			return [...indexed, ...orphans];
		},

		saveSource(value) {
			if (!value || typeof value !== "object" || Array.isArray(value)) throw new StoreError("io", "A source upload needs { name, markdown }.");
			const { name, markdown } = value as Record<string, unknown>;
			if (typeof name !== "string" || !name.trim()) throw new StoreError("io", "A source upload needs a non-blank name.");
			if (typeof markdown !== "string" || !markdown.trim()) throw new StoreError("io", "Converted source Markdown must be non-empty.");
			const byteSize = Buffer.byteLength(markdown, "utf8");
			if (byteSize > MAX_SOURCE_BYTES) throw new StoreError("io", `Source is ${byteSize} bytes; limit is ${MAX_SOURCE_BYTES}.`);
			const sha256 = createHash("sha256").update(markdown, "utf8").digest("hex");
			const trimmedName = name.trim();
			const reference = parseUploadedSourceReference({ sourceId: randomUUID(), name: trimmedName, uploadedAt: new Date().toISOString(), byteSize, sha256 });
			const dup = sourceState.sources.find((s) => s.sha256 === sha256 && s.byteSize === byteSize && isStoredSource(s.sourceId));
			if (dup) return { reference: dup, deduplicated: true };
			assertSafeDir(sourcesDir, "sources directory", true);
			atomicWrite(sourceFile(reference.sourceId), markdown);
			writeSourceIndex([...sourceState.sources, reference]);
			return { reference, deduplicated: false };
		},

		readSource(sourceId) {
			const file = sourceFile(sourceId);
			const st = fs.lstatSync(file, { throwIfNoEntry: false });
			if (!st) return null;
			if (st.isSymbolicLink()) throw new StoreError("unsafe", `Refusing to follow symlinked source: ${file}.`);
			if (!st.isFile()) throw new StoreError("corrupt", `Source entry is not a regular file: ${file}.`);
			return fs.readFileSync(file, "utf8");
		},

		removeSource(sourceId) {
			const id = assertSourceId(sourceId);
			try { fs.unlinkSync(sourceFile(id)); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
			const rem = sourceState.sources.filter((s) => s.sourceId !== id);
			if (rem.length !== sourceState.sources.length) writeSourceIndex(rem);
		},

		listSourceIds: () => listSourceIdsImpl(),
		ensureWorkspaceDirectory(pathId) { nodeIdsForPath(pathId); return ensureWsDirs(pathId); },

		workspace(pathId) {
			const manifest = loadManifest(pathId);
			if (!manifest) return null;
			const liveIds = new Set(pathsState.find((p) => p.id === pathId)?.modules.flatMap((m) => m.nodes.map((n) => n.id)) ?? []);
			return { ...manifest, items: manifest.items.map((item) => ({ ...item, links: item.links.filter((l) => l.to === "space" || liveIds.has(l.to)) })) };
		},

		saveWorkspaceItem(pathId, value, content, options) {
			const nodeIds = nodeIdsForPath(pathId);
			const manifest = loadManifest(pathId);
			if (!value || typeof value !== "object" || Array.isArray(value)) throw new StoreError("io", "Workspace item must be an object.");
			const input = value as Record<string, unknown>;
			const items = manifest?.items ?? [];
			const incomingId = typeof input.id === "string" ? input.id : undefined;
			const existingIdx = incomingId ? items.findIndex((i) => i.id === incomingId) : -1;
			if (existingIdx !== -1 && !options?.upsert) {
				throw new StoreError("io", `Workspace item "${incomingId}" already exists.`);
			}
			const existing = existingIdx !== -1 ? items[existingIdx]! : undefined;
			const parsed = parseWorkspaceItem({
				...(existing ?? {}),
				...input,
				links: input.links ?? existing?.links ?? [],
				id: incomingId ?? randomUUID(),
				addedAt: typeof input.addedAt === "string" ? input.addedAt : existing?.addedAt ?? new Date().toISOString(),
			});
			const withContent = parsed.kind !== "source";
			let item = parsed;
			if (withContent) {
				if (typeof content !== "string" || !content.length) throw new StoreError("io", `A ${parsed.kind} item needs non-empty content.`);
				const byteSize = Buffer.byteLength(content, "utf8");
				if (byteSize > MAX_WORKSPACE_NOTE_BYTES) throw new StoreError("io", `Item content is ${byteSize} bytes; limit is ${MAX_WORKSPACE_NOTE_BYTES}.`);
				item = { ...parsed, byteSize, sha256: createHash("sha256").update(content, "utf8").digest("hex") };
			} else if (content !== undefined) throw new StoreError("io", "Source workspace items carry no content file.");
			else if (!isStoredSource(item.sourceId!)) throw new StoreError("io", `Unknown source "${item.sourceId}".`);
			assertLinksResolve(item, nodeIds);
			const nextItems = existingIdx === -1 ? [...items, item] : items.map((e, i) => (i === existingIdx ? item : e));
			const nextManifest = parseWorkspaceManifest({ schemaVersion: STORE_SCHEMA_VERSION, pathId, updatedAt: new Date().toISOString(), items: nextItems });
			const dir = ensureWsDirs(pathId);
			if (withContent) {
				const filesDir = path.join(dir, WORKSPACE_FILES_DIRECTORY);
				const oldFile = existing ? findContentFile(item.id, filesDir) : null;
				const newFile = path.join(filesDir, `${slugify(item.title)}-${item.id}.md`);
				writeWorkspaceContent(newFile, item, content!);
				if (oldFile && oldFile !== newFile) {
					try { fs.unlinkSync(oldFile); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
					syncDir(filesDir);
				}
			}
			atomicWrite(manifestFile(pathId), serialize(nextManifest));
			return item;
		},

		updateWorkspaceItemMeta(pathId, itemId, value) {
			const nodeIds = nodeIdsForPath(pathId);
			assertItemId(itemId);
			const manifest = loadManifest(pathId);
			if (!manifest) throw new StoreError("io", `Path "${pathId}" has no workspace.`);
			const idx = manifest.items.findIndex((i) => i.id === itemId);
			if (idx === -1) throw new StoreError("io", `Workspace item "${itemId}" not found.`);
			if (!value || typeof value !== "object" || Array.isArray(value)) throw new StoreError("io", "Metadata patch must be an object.");
			const allowed = ["title", "caption", "links"];
			const bad = Object.keys(value).filter((k) => !allowed.includes(k));
			if (bad.length) throw new StoreError("io", `Unexpected metadata keys: ${bad.join(", ")}.`);
			const input = value as Record<string, unknown>;
			const cur = manifest.items[idx]!;
			const cand: Record<string, unknown> = { ...cur };
			for (const k of allowed) if (k in input) { if (k === "caption" && input.caption === null) delete cand.caption; else cand[k] = input[k]; }
			const updated = parseWorkspaceItem(cand);
			assertLinksResolve(updated, nodeIds);
			const nextManifest = parseWorkspaceManifest({ schemaVersion: STORE_SCHEMA_VERSION, pathId, updatedAt: new Date().toISOString(), items: manifest.items.map((e, i) => (i === idx ? updated : e)) });
			if (updated.kind !== "source") {
				const { filesDir } = assertExistingWsDirsSafe(pathId);
				const oldFile = findContentFile(itemId, filesDir);
				if (oldFile) {
					if (fs.lstatSync(oldFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new StoreError("unsafe", `Refusing symlink: ${oldFile}.`);
					const newFile = path.join(filesDir, `${slugify(updated.title)}-${updated.id}.md`);
					writeWorkspaceContent(newFile, updated, readWorkspaceStripped(oldFile));
					if (newFile !== oldFile) {
						try { fs.unlinkSync(oldFile); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
						syncDir(filesDir);
					}
				}
			}
			ensureWsDirs(pathId);
			atomicWrite(manifestFile(pathId), serialize(nextManifest));
			return updated;
		},

		syncWorkspaceFromFiles(pathId) {
			const nodeIds = nodeIdsForPath(pathId);
			const { filesDir } = assertExistingWsDirsSafe(pathId);
			const manifest = loadManifest(pathId);
			if (!fs.lstatSync(filesDir, { throwIfNoEntry: false })?.isDirectory()) return { manifest, changed: false };
			const items: WorkspaceItem[] = [...(manifest?.items ?? [])];
			const seen = new Set<string>();
			let changed = false;
			for (const e of fs.readdirSync(filesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
				if (!e.isFile() || !e.name.endsWith(".md")) continue;
				const full = path.join(filesDir, e.name);
				let raw: string; try { raw = fs.readFileSync(full, "utf8"); } catch { continue; }
				const fm = parseFrontmatter(raw);
				if (!fm || seen.has(fm.id)) continue;
				seen.add(fm.id);
				const content = readWorkspaceStripped(full);
				const byteSize = Buffer.byteLength(content, "utf8");
				if (byteSize === 0 || byteSize > MAX_WORKSPACE_NOTE_BYTES) continue;
				const links = fm.links.filter((l) => l.to === "space" || nodeIds.has(l.to));
				const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
				const idx = items.findIndex((i) => i.id === fm.id);
				if (idx === -1) {
					if (fm.kind === "source" || items.length >= MAX_WORKSPACE_ITEMS) continue;
					try { items.push(parseWorkspaceItem({ id: fm.id, kind: fm.kind, title: fm.title, addedAt: fm.addedAt, addedBy: "learner", byteSize, sha256, links })); changed = true; }
					catch { /* ignore invalid frontmatter */ }
				} else {
					const cur = items[idx]!;
					if (cur.kind !== fm.kind || cur.kind === "source") continue;
					const title = fm.title.trim() && fm.title.length <= MAX_WORKSPACE_ITEM_TITLE_LENGTH ? fm.title : cur.title;
					try {
						const upd = parseWorkspaceItem({ ...cur, title, links, byteSize, sha256 });
						if (upd.title !== cur.title || upd.byteSize !== cur.byteSize || upd.sha256 !== cur.sha256 || JSON.stringify(upd.links) !== JSON.stringify(cur.links)) {
							items[idx] = upd; changed = true;
						}
					} catch { /* skip invalid edit */ }
				}
			}
			if (!changed) return { manifest, changed: false };
			const next = parseWorkspaceManifest({ schemaVersion: STORE_SCHEMA_VERSION, pathId, updatedAt: new Date().toISOString(), items });
			ensureWsDirs(pathId);
			atomicWrite(manifestFile(pathId), serialize(next));
			return { manifest: next, changed: true };
		},

		deleteWorkspaceItem(pathId, itemId) {
			assertItemId(itemId);
			const manifest = loadManifest(pathId);
			if (!manifest) return false;
			const idx = manifest.items.findIndex((i) => i.id === itemId);
			if (idx === -1) return false;
			const item = manifest.items[idx]!;
			const { filesDir } = assertExistingWsDirsSafe(pathId);
			const file = findContentFile(itemId, filesDir);
			if (file && item.kind !== "source" && fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
				throw new StoreError("unsafe", `Refusing to delete symlinked workspace file: ${file}.`);
			}
			const next = parseWorkspaceManifest({ schemaVersion: STORE_SCHEMA_VERSION, pathId, updatedAt: new Date().toISOString(), items: manifest.items.filter((_, i) => i !== idx) });
			ensureWsDirs(pathId);
			atomicWrite(manifestFile(pathId), serialize(next));
			if (file) {
				try { fs.unlinkSync(file); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
				syncDir(path.dirname(file));
			}
			return true;
		},

		readWorkspaceItemContent(pathId, itemId) {
			const file = safeContentPath(pathId, itemId);
			return file ? readWorkspaceStripped(file) : null;
		},
		workspaceItemFile: (pathId, itemId) => safeContentPath(pathId, itemId),
	};
}
