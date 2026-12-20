/**
 * Anki & Obsidian Sync — Twig v2 Core Plugin Backend.
 *
 * Uses v2 capabilities:
 *   - learning:read   (graph snapshots & session titles)
 *   - inference       (flashcard generation)
 *   - storage:migrate (one-time idempotent migration from legacy data/anki/)
 *   - network:local   (loopback AnkiConnect v6 client)
 *   - fs:vault        (scoped Obsidian vault Markdown writer)
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { PluginBackendContextV2, PluginBackendModuleV2, PluginCallPurpose } from "learnharness-plugin-api";
type RpcInputSchema = NonNullable<Parameters<PluginBackendContextV2["rpc"]["register"]>[0]["inputSchema"]>;
import {
	DEFAULT_ANKICONNECT_URL,
	ankiFindTagQuery,
	ankiModelDefinitions,
	birthSource,
	deckName,
	nodeTag,
	nodesNeedingCards,
	pendingRecords,
	renderAnkiTsv,
	toAnkiConnectNotes,
	type AnkiNoteRecord,
	type PropositionLike,
} from "./anki.ts";
import { CARD_WRITER_BATCH, writeCardsWithInference } from "./card-writer.ts";
import { renderVault } from "./obsidian.ts";
import { createAnkiCardStore } from "./store.ts";

export interface AnkiObsidianConfig extends Record<string, unknown> {
	ankiAutoSync?: boolean;
	obsidianAutoSync?: boolean;
	ankiUrl?: string;
	obsidianVaultDir?: string;
}

export interface AnkiSyncScope {
	nodeIds?: readonly string[];
	sourceIds?: readonly string[];
}

export interface AnkiSyncResult {
	carded: number;
	added: number;
	alreadyInAnki: number;
	waiting: number;
	ankiReachable: boolean;
	ankiError?: string;
}

export interface AnkiStatus {
	ankiReachable: boolean;
	ankiError?: string;
	carded: number;
	waiting: number;
	uncarded: number;
}

export interface VaultWriteResult {
	vault: string;
	notes: number;
	written: number;
	removed: number;
}

export class AnkiConnectError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AnkiConnectError";
	}
}

const OBSIDIAN_MANIFEST = path.join(".learnharness", "manifest.json");

export function defaultVaultDir(
	override: string | undefined = process.env.LH_OBSIDIAN_VAULT,
	home = os.homedir(),
	exists = fs.existsSync,
): string {
	if (override && override.trim()) return path.resolve(override.trim());
	const icloud = path.join(home, "Library", "Mobile Documents", "iCloud~md~obsidian", "Documents");
	if (exists(icloud)) return path.join(icloud, "Twig");
	return path.join(home, "Documents", "Twig Vault");
}



const configPatchSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		ankiAutoSync: { type: "boolean" },
		obsidianAutoSync: { type: "boolean" },
		ankiUrl: { type: "string" },
		obsidianVaultDir: { type: "string" },
	},
} as unknown as RpcInputSchema;

const ankiSyncSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		sourceIds: { type: "array", items: { type: "string" } },
		nodeIds: { type: "array", items: { type: "string" } },
		rebuild: { type: "boolean" },
	},
} as unknown as RpcInputSchema;

const ankiRetireSchema = {
	type: "object",
	required: ["nodeIds"],
	additionalProperties: false,
	properties: {
		nodeIds: { type: "array", items: { type: "string" } },
	},
} as unknown as RpcInputSchema;

function sha256Hex(content: string): string {
	return createHash("sha256").update(content, "utf8").digest("hex");
}

function validateAnkiUrl(value: string): string {
	const trimmed = value.trim();
	if (trimmed === "") return "";
	let parsed: URL;
	try { parsed = new URL(trimmed); } catch { throw new Error("ankiUrl must be a valid loopback http(s) URL"); }
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error("ankiUrl must use http:// or https://");
	}
	const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
		throw new Error("ankiUrl must point to a loopback address (127.0.0.1, localhost, or ::1)");
	}
	return trimmed;
}

function validateObsidianVaultDir(value: string): string {
	const trimmed = value.trim();
	if (trimmed === "") return "";
	if (trimmed.includes("\0")) throw new Error("obsidianVaultDir must not contain NUL bytes");
	if (trimmed.split(/[\\/]+/).includes("..")) throw new Error("obsidianVaultDir must not contain path traversal segments (..)");
	return trimmed;
}

async function readObsidianManifestMap(ctx: PluginBackendContextV2, vault: string): Promise<Map<string, string | null>> {
	const map = new Map<string, string | null>();
	try {
		const parsed: unknown = JSON.parse(await ctx.vault.readFile(vault, OBSIDIAN_MANIFEST));
		if (Array.isArray(parsed)) {
			for (const entry of parsed) if (typeof entry === "string") map.set(entry, null);
		} else if (parsed && typeof parsed === "object") {
			for (const [entry, hash] of Object.entries(parsed)) {
				if (typeof hash === "string" || hash === null) map.set(entry, hash);
			}
		}
	} catch {
		// Absent or corrupt manifest
	}
	return map;
}

export const backend: PluginBackendModuleV2 = {
	async activate(ctx: PluginBackendContextV2) {
		// One-time idempotent migration from legacy data/anki/ -> plugin dataDirectory/anki/
		await ctx.storage.migrateLegacy({
			legacyRelativePath: "anki",
			targetSubdir: "anki",
			markerName: "legacy-anki-v1",
		});

		// One-time idempotent migration of legacy data/settings.json graph.ankiSync / graph.obsidianSync
		const settingsMarker = path.join(ctx.dataDirectory, ".migrated-legacy-settings-v1");
		if (!fs.existsSync(settingsMarker)) {
			try {
				const legacySettingsPath = path.join(ctx.learning.directory, "settings.json");
				if (fs.existsSync(legacySettingsPath)) {
					const raw = JSON.parse(fs.readFileSync(legacySettingsPath, "utf8")) as {
						graph?: { ankiSync?: unknown; obsidianSync?: unknown };
					};
					const existing = ctx.config.get<AnkiObsidianConfig>();
					const patch: Partial<AnkiObsidianConfig> = {};
					if (typeof raw?.graph?.ankiSync === "boolean" && existing.ankiAutoSync === undefined) {
						patch.ankiAutoSync = raw.graph.ankiSync;
					}
					if (typeof raw?.graph?.obsidianSync === "boolean" && existing.obsidianAutoSync === undefined) {
						patch.obsidianAutoSync = raw.graph.obsidianSync;
					}
					if (Object.keys(patch).length > 0) ctx.config.patch<AnkiObsidianConfig>(patch);
				}
			} catch {
				// Ignore malformed or absent legacy settings.json
			}
			fs.mkdirSync(ctx.dataDirectory, { recursive: true });
			const tmpMarker = `${settingsMarker}.${process.pid}.${Date.now()}.tmp`;
			const fd = fs.openSync(tmpMarker, "w");
			try {
				fs.writeFileSync(fd, JSON.stringify({ migratedAt: new Date().toISOString() }), "utf8");
				fs.fsyncSync(fd);
			} finally {
				fs.closeSync(fd);
			}
			fs.renameSync(tmpMarker, settingsMarker);
		}

		const cardsFile = path.join(ctx.dataDirectory, "anki", "cards.json");
		const store = createAnkiCardStore(cardsFile);
		const now = () => new Date().toISOString();

		let ankiTail: Promise<unknown> = Promise.resolve();
		let obsidianTail: Promise<unknown> = Promise.resolve();

		const getConfig = (): AnkiObsidianConfig => ctx.config.get<AnkiObsidianConfig>();
		const resolveAnkiUrl = (): string => {
			const configured = getConfig().ankiUrl?.trim();
			return configured || process.env.LH_ANKICONNECT_URL || DEFAULT_ANKICONNECT_URL;
		};
		const resolveVaultPath = (): string => {
			const configured = getConfig().obsidianVaultDir?.trim();
			return defaultVaultDir(configured || process.env.LH_OBSIDIAN_VAULT);
		};

		async function invokeAnki<T>(action: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
			const url = resolveAnkiUrl();
			let response: Response;
			try {
				response = await ctx.network.fetchLocal(url, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action, version: 6, params }),
					signal: AbortSignal.timeout(timeoutMs),
				});
			} catch (err) {
				throw new AnkiConnectError(
					`Anki is not reachable at ${url} (is Anki open with AnkiConnect installed?): ${err instanceof Error ? err.message : String(err)}`,
				);
			}
			if (!response.ok) throw new AnkiConnectError(`AnkiConnect answered HTTP ${response.status}`);
			const body = (await response.json()) as { result?: T; error?: string | null };
			if (body.error) throw new AnkiConnectError(`AnkiConnect ${action}: ${body.error}`);
			return body.result as T;
		}

		function readGraphPropositions() {
			const snapshot = ctx.learning.graph();
			// Canvas nodes include derived multi-premise implication nodes; keep stored propositions only.
			const propositions: PropositionLike[] = snapshot.nodes.filter(
				(n) => (n as { kind?: string }).kind !== "implication",
			);
			const titles = new Map<string, string>(Object.entries(snapshot.sessions ?? {}));
			for (const s of ctx.learning.listSessions()) {
				if (!titles.has(s.id) && s.title) titles.set(s.id, s.title);
			}
			return {
				nodes: propositions,
				chains: snapshot.chains,
				titleOf: (sourceId: string): string | undefined => titles.get(sourceId),
			};
		}

		function inScope(nodes: PropositionLike[], scope?: AnkiSyncScope): PropositionLike[] {
			let filtered = nodes;
			if (scope?.nodeIds) {
				const ids = new Set(scope.nodeIds);
				filtered = filtered.filter((n) => ids.has(n.id));
			}
			if (scope?.sourceIds) {
				const sources = new Set(scope.sourceIds);
				filtered = filtered.filter((n) => sources.has(birthSource(n) ?? ""));
			}
			return filtered.filter((n) => birthSource(n) !== undefined);
		}

		async function ensureModels(): Promise<void> {
			const existing = new Set(await invokeAnki<string[]>("modelNames"));
			for (const model of ankiModelDefinitions()) {
				if (!existing.has(model.modelName)) {
					await invokeAnki("createModel", { ...model });
					continue;
				}
				await invokeAnki("updateModelStyling", { model: { name: model.modelName, css: model.css } });
				await invokeAnki("updateModelTemplates", {
					model: {
						name: model.modelName,
						templates: Object.fromEntries(model.cardTemplates.map((t) => [t.Name, { Front: t.Front, Back: t.Back }])),
					},
				});
			}
		}

		async function removeRetired(): Promise<number> {
			const retired = [...store.readRecords().values()].filter((r) => r.retiredAt);
			if (retired.length === 0) return 0;
			const noteIds = new Set<number>();
			for (const record of retired) {
				for (const id of record.noteIds ?? []) noteIds.add(id);
				for (const id of await invokeAnki<number[]>("findNotes", { query: ankiFindTagQuery(record.nodeId) })) {
					noteIds.add(id);
				}
			}
			if (noteIds.size > 0) await invokeAnki("deleteNotes", { notes: [...noteIds] });
			store.deleteRecords(retired.map((r) => r.nodeId));
			return noteIds.size;
		}

		async function deliver(
			byId: Map<string, PropositionLike>,
		): Promise<Pick<AnkiSyncResult, "added" | "alreadyInAnki" | "waiting" | "ankiReachable" | "ankiError">> {
			const pending = pendingRecords(store.readRecords()).filter((r) => byId.has(r.nodeId));
			try {
				await invokeAnki<number>("version");
			} catch (err) {
				return {
					added: 0,
					alreadyInAnki: 0,
					waiting: pending.length,
					ankiReachable: false,
					ankiError: err instanceof Error ? err.message : String(err),
				};
			}
			await removeRetired();
			if (pending.length > 0) await ensureModels();
			let added = 0;
			let alreadyInAnki = 0;
			for (const deck of new Set(pending.map((r) => r.deck))) await invokeAnki("createDeck", { deck });
			for (const record of pending) {
				const existing = await invokeAnki<number[]>("findNotes", { query: ankiFindTagQuery(record.nodeId) });
				let noteIds = existing;
				if (existing.length > 0) {
					alreadyInAnki++;
				} else {
					const notes = toAnkiConnectNotes(record, byId.get(record.nodeId)?.name ?? "");
					const ids = await invokeAnki<Array<number | null>>("addNotes", { notes });
					noteIds = ids.filter((id): id is number => typeof id === "number");
					added += noteIds.length;
				}
				if (noteIds.length > 0) {
					store.upsertRecords([{ ...record, deliveredAt: now(), noteIds }]);
				}
			}
			return { added, alreadyInAnki, waiting: 0, ankiReachable: true };
		}

		async function runSync(
			scope?: AnkiSyncScope,
			signal?: AbortSignal,
			purpose: PluginCallPurpose = "background",
		): Promise<AnkiSyncResult> {
			const { nodes, chains, titleOf } = readGraphPropositions();
			const byId = new Map(nodes.map((n) => [n.id, n]));
			const need = nodesNeedingCards(inScope(nodes, scope), store.readRecords());
			let carded = 0;
			for (let i = 0; i < need.length; i += CARD_WRITER_BATCH) {
				const batch = need.slice(i, i + CARD_WRITER_BATCH);
				const cards = await writeCardsWithInference({
					inference: ctx.inference,
					nodes: batch,
					chains,
					byId,
					purpose,
					signal: signal ?? ctx.signal,
				});
				const records: AnkiNoteRecord[] = batch.flatMap((node) => {
					const nodeCards = cards.get(node.id);
					const sourceId = birthSource(node);
					if (!nodeCards || nodeCards.length === 0 || !sourceId) return [];
					return [{ nodeId: node.id, sourceId, deck: deckName(titleOf(sourceId)), cards: nodeCards, createdAt: now() }];
				});
				store.upsertRecords(records);
				carded += records.length;
			}
			const delivery = await deliver(byId);
			return { carded, ...delivery };
		}

		async function runRebuild(
			scope?: AnkiSyncScope,
			signal?: AbortSignal,
			purpose: PluginCallPurpose = "user",
		): Promise<AnkiSyncResult & { removed: number }> {
			const { nodes } = readGraphPropositions();
			const inScopeIds = new Set(inScope(nodes, scope).map((n) => n.id));
			const records = [...store.readRecords().values()].filter((r) => inScopeIds.has(r.nodeId));
			await invokeAnki<number>("version");
			const noteIds = new Set<number>();
			for (const record of records) {
				for (const id of record.noteIds ?? []) noteIds.add(id);
				for (const id of await invokeAnki<number[]>("findNotes", { query: ankiFindTagQuery(record.nodeId) })) {
					noteIds.add(id);
				}
			}
			if (noteIds.size > 0) await invokeAnki("deleteNotes", { notes: [...noteIds] });
			store.deleteRecords(records.map((r) => r.nodeId));
			return { removed: noteIds.size, ...(await runSync(scope, signal, purpose)) };
		}

		function queueAnki<T>(fn: () => Promise<T>): Promise<T> {
			const run = ankiTail.catch(() => {}).then(fn);
			ankiTail = run;
			return run;
		}

		async function writeObsidianNow(): Promise<VaultWriteResult> {
			const vault = resolveVaultPath();
			const { nodes, chains, titleOf } = readGraphPropositions();
			const files = renderVault({ nodes, chains, topicTitle: titleOf });
			const previousManifest = await readObsidianManifestMap(ctx, vault);
			const nextManifest: Record<string, string | null> = {};
			let written = 0;
			for (const [relative, content] of files) {
				const contentHash = sha256Hex(content);
				let current: string | null = null;
				try {
					current = await ctx.vault.readFile(vault, relative);
				} catch {
					// New note
				}
				if (current === content) {
					nextManifest[relative] = contentHash;
					continue;
				}
				const lastHash = previousManifest.get(relative);
				if (current !== null && typeof lastHash === "string" && sha256Hex(current) !== lastHash) {
					// Local edit detected: preserve the user's file and recorded hash.
					nextManifest[relative] = lastHash;
					continue;
				}
				await ctx.vault.writeFile(vault, relative, content);
				nextManifest[relative] = contentHash;
				written++;
			}
			let removed = 0;
			for (const [relative, lastHash] of previousManifest) {
				if (files.has(relative)) continue;
				if (typeof lastHash === "string") {
					try {
						const current = await ctx.vault.readFile(vault, relative);
						if (sha256Hex(current) !== lastHash) {
							nextManifest[relative] = lastHash;
							continue;
						}
					} catch {
						continue;
					}
				}
				try {
					if (await ctx.vault.deleteFile(vault, relative)) removed++;
				} catch {
					// Outside vault or already gone
				}
			}
			await ctx.vault.writeFile(vault, OBSIDIAN_MANIFEST, JSON.stringify(nextManifest, null, "\t"));
			return { vault, notes: files.size, written, removed };
		}

		function queueObsidian(): Promise<VaultWriteResult> {
			const run = obsidianTail.catch(() => {}).then(writeObsidianNow);
			obsidianTail = run;
			return run;
		}

		// ─── Typed v2 RPC handlers ──────────────────────────────────────────

		ctx.rpc.register({
			name: "config.get",
			handler() {
				const cfg = getConfig();
				return {
					ankiAutoSync: cfg.ankiAutoSync === true,
					obsidianAutoSync: cfg.obsidianAutoSync === true,
					ankiUrl: cfg.ankiUrl ?? "",
					obsidianVaultDir: cfg.obsidianVaultDir ?? "",
					resolvedAnkiUrl: resolveAnkiUrl(),
					resolvedVaultPath: resolveVaultPath(),
				};
			},
		});

		ctx.rpc.register({
			name: "config.patch",
			inputSchema: configPatchSchema,
			handler(input) {
				const patch = { ...(input as Partial<AnkiObsidianConfig>) };
				if (typeof patch.ankiUrl === "string") patch.ankiUrl = validateAnkiUrl(patch.ankiUrl);
				if (typeof patch.obsidianVaultDir === "string") patch.obsidianVaultDir = validateObsidianVaultDir(patch.obsidianVaultDir);
				const next = ctx.config.patch<AnkiObsidianConfig>(patch);
				return {
					ankiAutoSync: next.ankiAutoSync === true,
					obsidianAutoSync: next.obsidianAutoSync === true,
					ankiUrl: next.ankiUrl ?? "",
					obsidianVaultDir: next.obsidianVaultDir ?? "",
					resolvedAnkiUrl: resolveAnkiUrl(),
					resolvedVaultPath: resolveVaultPath(),
				};
			},
		});

		ctx.rpc.register({
			name: "anki.status",
			async handler(): Promise<AnkiStatus> {
				const { nodes } = readGraphPropositions();
				const records = store.readRecords();
				const liveIds = new Set(nodes.map((n) => n.id));
				const live = [...records.values()].filter((r) => liveIds.has(r.nodeId));
				const base = {
					carded: live.length,
					waiting: live.filter((r) => !r.deliveredAt && !r.retiredAt).length,
					uncarded: nodesNeedingCards(inScope(nodes), records).length,
				};
				try {
					await invokeAnki<number>("version");
					return { ankiReachable: true, ...base };
				} catch (err) {
					return {
						ankiReachable: false,
						ankiError: err instanceof Error ? err.message : String(err),
						...base,
					};
				}
			},
		});

		ctx.rpc.register({
			name: "anki.sync",
			inputSchema: ankiSyncSchema,
			async handler(input, callCtx) {
				const { sourceIds, nodeIds, rebuild } = (input ?? {}) as {
					sourceIds?: string[];
					nodeIds?: string[];
					rebuild?: boolean;
				};
				const scope: AnkiSyncScope = { sourceIds, nodeIds };
				return queueAnki(() => (rebuild === true ? runRebuild(scope, callCtx.signal, "user") : runSync(scope, callCtx.signal, "user")));
			},
		});

		ctx.rpc.register({
			name: "anki.importFile",
			handler() {
				const { nodes } = readGraphPropositions();
				const names = new Map(nodes.map((n) => [n.id, n.name]));
				const records = [...store.readRecords().values()].filter((r) => names.has(r.nodeId));
				return {
					filename: "twig-anki.txt",
					content: renderAnkiTsv(records, names),
				};
			},
		});

		ctx.rpc.register({
			name: "anki.retire",
			inputSchema: ankiRetireSchema,
			async handler(input) {
				const { nodeIds } = input as { nodeIds: string[] };
				return queueAnki(async () => {
					const records = store.readRecords();
					const marked = nodeIds.flatMap((id) => {
						const record = records.get(id);
						return record && !record.retiredAt ? [{ ...record, retiredAt: now() }] : [];
					});
					store.upsertRecords(marked);
					try {
						await invokeAnki<number>("version");
						await removeRetired();
					} catch {
						// Anki closed: next reachable sync removes them
					}
					return { retired: marked.length };
				});
			},
		});

		ctx.rpc.register({
			name: "obsidian.status",
			handler() {
				return { vault: resolveVaultPath() };
			},
		});

		ctx.rpc.register({
			name: "obsidian.write",
			async handler() {
				return queueObsidian();
			},
		});

		// ─── Lifecycle & Event Bus Hooks ────────────────────────────────────

		ctx.lifecycle.onGraphChanged(() => {
			const cfg = getConfig();
			if (cfg.ankiAutoSync) {
				void queueAnki(() => runSync(undefined, undefined, "background")).catch((err) => {
					console.error("[anki-obsidian] auto-sync Anki failed:", err);
				});
			}
			if (cfg.obsidianAutoSync) {
				void queueObsidian().catch((err) => {
					console.error("[anki-obsidian] auto-write Obsidian failed:", err);
				});
			}
		});

		ctx.bus.subscribe("graph:nodes-removed", (event) => {
			const payload = event.data as { nodeIds?: unknown } | undefined;
			if (!payload || !Array.isArray(payload.nodeIds)) return;
			const nodeIds = payload.nodeIds.filter((id): id is string => typeof id === "string");
			if (nodeIds.length === 0) return;
			void queueAnki(async () => {
				const records = store.readRecords();
				const marked = nodeIds.flatMap((id) => {
					const record = records.get(id);
					return record && !record.retiredAt ? [{ ...record, retiredAt: now() }] : [];
				});
				store.upsertRecords(marked);
				try {
					await invokeAnki<number>("version");
					await removeRetired();
				} catch {
					// Deferred until Anki is reachable
				}
			}).catch((err) => {
				console.error("[anki-obsidian] retire failed:", err);
			});
		});
	},
};

export const activate = backend.activate;
export default backend;
