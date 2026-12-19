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

export function compareSemver(actual: string, required: string): number {
	const a = actual.split(".").map(Number);
	const b = required.split(".").map(Number);
	for (let i = 0; i < 3; i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff;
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
			return fetch(parsed.toString(), { ...init, signal: combinedSignal });
		},
	};
}

function assertVaultRoot(vaultRoot: string): void {
	if (typeof vaultRoot !== "string" || !vaultRoot.trim() || !path.isAbsolute(vaultRoot)) {
		throw new Error("vaultRoot must be an absolute directory path");
	}
}

function resolveInsideVault(vaultRoot: string, relativePath: string): string {
	assertVaultRoot(vaultRoot);
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ vaultRoot);
	const normalizedRel = relativePath.replace(/\\/g, "/");
	if (normalizedRel.includes("\0") || path.isAbsolute(normalizedRel)) {
		throw new Error(`Invalid vault relative path: ${relativePath}`);
	}
	const candidate = path.resolve(realRoot, normalizedRel);
	if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
		throw new Error(`Vault path escapes root: ${relativePath}`);
	}
	return candidate;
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
			assertVaultRoot(vaultRoot);
			await fs.promises.mkdir(/* turbopackIgnore: true */ vaultRoot, { recursive: true });
			const target = resolveInsideVault(vaultRoot, relativePath);
			await fs.promises.mkdir(path.dirname(target), { recursive: true });
			await fs.promises.writeFile(/* turbopackIgnore: true */ target, content, "utf8");
		},
		async deleteFile(vaultRoot: string, relativePath: string): Promise<boolean> {
			enforcer.assert("fs:vault");
			const target = resolveInsideVault(vaultRoot, relativePath);
			try {
				await fs.promises.unlink(/* turbopackIgnore: true */ target);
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
