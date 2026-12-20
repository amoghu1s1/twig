import * as fs from "node:fs";
import * as path from "node:path";
import type { GraphStore } from "../../core/ports.ts";
import type {
	GraphWriteOperation,
	PluginCapability,
	PluginGraphWriteService,
	PluginLocalNetworkService,
	PluginVaultFsService,
} from "../../core/plugin-v2.ts";
import type { MiddlewarePipeline } from "./middleware.ts";

interface CapabilityAssert {
	assert(capability: PluginCapability): void;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(raw: string): { major: number; minor: number; patch: number; pre: string[] } | null {
	const m = SEMVER_RE.exec(raw.trim());
	if (!m) return null;
	return {
		major: Number(m[1]),
		minor: Number(m[2]),
		patch: Number(m[3]),
		pre: m[4] ? m[4].split(".") : [],
	};
}

/** SemVer 2.0.0 comparator. Returns -1 when unparseable so dependency gates
 *  fail closed instead of silently passing via NaN. */
export function compareSemver(actual: string, required: string): number {
	const a = parseSemver(actual);
	const b = parseSemver(required);
	if (!a || !b) return -1;
	for (const diff of [a.major - b.major, a.minor - b.minor, a.patch - b.patch]) {
		if (diff !== 0) return diff;
	}
	if (a.pre.length === 0 && b.pre.length === 0) return 0;
	if (a.pre.length === 0) return 1;
	if (b.pre.length === 0) return -1;
	const len = Math.max(a.pre.length, b.pre.length);
	for (let i = 0; i < len; i++) {
		const ai = a.pre[i];
		const bi = b.pre[i];
		if (ai === undefined) return -1;
		if (bi === undefined) return 1;
		if (ai === bi) continue;
		const aNum = /^\d+$/.test(ai);
		const bNum = /^\d+$/.test(bi);
		if (aNum && bNum) return Number(ai) - Number(bi);
		if (aNum) return -1;
		if (bNum) return 1;
		return ai < bi ? -1 : 1;
	}
	return 0;
}

/** Loopback-only HTTP fetch gated by the "network:local" capability. */
export function createLocalNetworkService(enforcer: CapabilityAssert, signal: AbortSignal): PluginLocalNetworkService {
	return {
		async fetchLocal(url: string, init?: RequestInit): Promise<Response> {
			enforcer.assert("network:local");
			let parsed: URL;
			try {
				parsed = new URL(url);
			} catch {
				throw new Error(`Invalid local network URL: ${url}`);
			}
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				throw new Error(`Unsupported protocol for local network fetch: ${parsed.protocol}`);
			}
			if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
				throw new Error(`network:local only permits loopback hosts (127.0.0.1, localhost, ::1); got "${parsed.hostname}"`);
			}
			const combinedSignal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal;
			return fetch(parsed.toString(), { ...init, redirect: "error", signal: combinedSignal });
		},
	};
}

function assertVaultRoot(vaultRoot: string): void {
	if (typeof vaultRoot !== "string" || !vaultRoot.trim() || !path.isAbsolute(vaultRoot)) {
		throw new Error("vaultRoot must be an absolute directory path");
	}
}

function assertInsideRoot(realRoot: string, resolved: string, relativePath: string): void {
	if (resolved !== realRoot && !resolved.startsWith(realRoot + path.sep)) {
		throw new Error(`Vault path escapes root: ${relativePath}`);
	}
}

function normalizeVaultCandidate(vaultRoot: string, relativePath: string): { realRoot: string; candidate: string } {
	assertVaultRoot(vaultRoot);
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ vaultRoot);
	const normalizedRel = relativePath.replace(/\\/g, "/");
	if (normalizedRel.includes("\0") || path.isAbsolute(normalizedRel)) {
		throw new Error(`Invalid vault relative path: ${relativePath}`);
	}
	const candidate = path.resolve(realRoot, normalizedRel);
	assertInsideRoot(realRoot, candidate, relativePath);
	return { realRoot, candidate };
}

function assertLexicalVaultPath(vaultRoot: string, relativePath: string): string {
	assertVaultRoot(vaultRoot);
	const normalizedRel = relativePath.replace(/\\/g, "/");
	if (normalizedRel.includes("\0") || path.isAbsolute(normalizedRel)) {
		throw new Error(`Invalid vault relative path: ${relativePath}`);
	}
	const resolvedRoot = path.resolve(vaultRoot);
	const candidate = path.resolve(resolvedRoot, normalizedRel);
	assertInsideRoot(resolvedRoot, candidate, relativePath);
	return candidate;
}

function resolveInsideVault(
	vaultRoot: string,
	relativePath: string,
	opts: { allowMissing?: boolean; rejectLeafSymlink?: boolean } = {},
): string {
	const { realRoot, candidate } = normalizeVaultCandidate(vaultRoot, relativePath);
	if (opts.rejectLeafSymlink) {
		try {
			if (fs.lstatSync(/* turbopackIgnore: true */ candidate).isSymbolicLink()) {
				throw new Error(`Vault symlink path is not permitted: ${relativePath}`);
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
		}
	}
	if (!opts.allowMissing) {
		const realTarget = fs.realpathSync(/* turbopackIgnore: true */ candidate);
		assertInsideRoot(realRoot, realTarget, relativePath);
		return realTarget;
	}
	// Walk up to the deepest existing ancestor and verify its realpath stays inside realRoot.
	let probe = candidate;
	const suffix: string[] = [];
	for (;;) {
		try {
			const realAncestor = fs.realpathSync(/* turbopackIgnore: true */ probe);
			assertInsideRoot(realRoot, realAncestor, relativePath);
			const resolved = suffix.length > 0 ? path.join(realAncestor, ...suffix.reverse()) : realAncestor;
			assertInsideRoot(realRoot, resolved, relativePath);
			return resolved;
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
			const parent = path.dirname(probe);
			if (parent === probe) throw new Error(`Vault path escapes root: ${relativePath}`);
			suffix.push(path.basename(probe));
			probe = parent;
		}
	}
}

/** External vault filesystem service gated by the "fs:vault" capability. */
export function createVaultFsService(enforcer: CapabilityAssert): PluginVaultFsService {
	return {
		async readFile(vaultRoot: string, relativePath: string): Promise<string> {
			enforcer.assert("fs:vault");
			const target = resolveInsideVault(vaultRoot, relativePath);
			return fs.promises.readFile(/* turbopackIgnore: true */ target, "utf8");
		},
		async writeFile(vaultRoot: string, relativePath: string, content: string): Promise<void> {
			enforcer.assert("fs:vault");
			assertLexicalVaultPath(vaultRoot, relativePath);
			await fs.promises.mkdir(/* turbopackIgnore: true */ vaultRoot, { recursive: true });
			const target = resolveInsideVault(vaultRoot, relativePath, { allowMissing: true, rejectLeafSymlink: true });
			await fs.promises.mkdir(path.dirname(target), { recursive: true });
			await fs.promises.writeFile(/* turbopackIgnore: true */ target, content, "utf8");
		},
		async deleteFile(vaultRoot: string, relativePath: string): Promise<boolean> {
			enforcer.assert("fs:vault");
			const { realRoot, candidate } = normalizeVaultCandidate(vaultRoot, relativePath);
			try {
				const stat = fs.lstatSync(/* turbopackIgnore: true */ candidate);
				if (stat.isSymbolicLink()) {
					throw new Error(`Vault symlink path is not permitted: ${relativePath}`);
				}
				const realTarget = fs.realpathSync(/* turbopackIgnore: true */ candidate);
				assertInsideRoot(realRoot, realTarget, relativePath);
				await fs.promises.unlink(/* turbopackIgnore: true */ realTarget);
				return true;
			} catch (err) {
				if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return false;
				throw err;
			}
		},
		async listDir(vaultRoot: string, relativeDir = ""): Promise<string[]> {
			enforcer.assert("fs:vault");
			const target = resolveInsideVault(vaultRoot, relativeDir || ".");
			const entries = await fs.promises.readdir(/* turbopackIgnore: true */ target);
			return entries.sort();
		},
	};
}

/** Runs one graph write through the v2 middleware pipeline, skipping if a
 *  middleware requests `skip: true`, otherwise committing and emitting `graph-changed`. */
export async function executeGraphWrite<T>(
	middleware: MiddlewarePipeline,
	operation: GraphWriteOperation,
	payload: T,
	commit: (finalPayload: T) => void,
): Promise<boolean> {
	const res = await middleware.runGraphWrite({ operation, payload });
	if (res.skip) return false;
	commit(res.payload as T);
	await middleware.emitLifecycle({ type: "graph-changed", operation });
	return true;
}

/** Capability-gated graph write service for v2 plugins declaring "graph:write". */
export function createGraphWriteService(
	enforcer: CapabilityAssert,
	graphStore: GraphStore | undefined,
	middleware: MiddlewarePipeline,
): PluginGraphWriteService {
	const requireStore = (): GraphStore => {
		enforcer.assert("graph:write");
		if (!graphStore) throw new Error("Graph write service is unavailable in this host configuration");
		return graphStore;
	};
	return {
		async appendNode(node) {
			const store = requireStore();
			return executeGraphWrite(middleware, "appendNode", node, (p) => store.appendNode(p));
		},
		async appendChain(chain) {
			const store = requireStore();
			return executeGraphWrite(middleware, "appendChain", chain, (p) => store.appendChain(p));
		},
		async appendCheckpoint(checkpoint) {
			const store = requireStore();
			return executeGraphWrite(middleware, "appendCheckpoint", checkpoint, (p) => store.appendCheckpoint(p));
		},
		async appendCoverage(entry) {
			const store = requireStore();
			return executeGraphWrite(middleware, "appendCoverage", entry, (p) => store.appendCoverage(p));
		},
		async writePositions(positions) {
			const store = requireStore();
			return executeGraphWrite(middleware, "writePositions", positions, (p) => store.writePositions(p));
		},
		async deleteSources(ids) {
			const store = requireStore();
			let deleted = 0;
			await executeGraphWrite(middleware, "deleteSources", [...ids], (p) => {
				deleted = store.deleteSources(new Set(p));
			});
			return deleted;
		},
	};
}
