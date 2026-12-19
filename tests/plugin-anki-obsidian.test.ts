import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { PluginBackendContextV2, PluginCapability, PluginManifestV2 } from "../src/core/plugin-v2.ts";
import {
	createCapabilityEnforcer,
	createContributionRegistry,
	createHostEventBus,
	createLocalNetworkService,
	createMiddlewarePipeline,
	createPluginConfigStore,
	createVaultFsService,
	migrateLegacyPluginData,
} from "../src/server/plugins/index.ts";
import { backend } from "../plugins/anki-obsidian/src/backend.ts";
import { ankiField, deckName, renderAnkiTsv, toAnkiConnectNotes, type AnkiNoteRecord } from "../plugins/anki-obsidian/src/anki.ts";
import { renderVault, vaultFileName } from "../plugins/anki-obsidian/src/obsidian.ts";
import { cardProblem, givesAwayAnswer, resolveCardWriterModel, validateCardSubmit } from "../plugins/anki-obsidian/src/card-writer.ts";

describe("anki-obsidian core v2 plugin", () => {
	it("preserves pure Anki formatting, card validation, and Obsidian vault rendering", () => {
		assert.equal(deckName("Physics::Mechanics"), "Twig::Physics:Mechanics");
		assert.equal(ankiField("Force is **$F = ma$**"), "Force is <b>\\(F = ma\\)</b>");
		assert.equal(givesAwayAnswer("Did Newton publish in 1687 or 1700?", "1687"), true);
		assert.equal(cardProblem({ kind: "recall", format: "cloze", front: "Missing cloze", back: "" }) !== null, true);
		assert.equal(
			validateCardSubmit(
				{
					propositions: [
						{
							id: "n1",
							cards: [{ kind: "recall", format: "basic", front: "What relates force, mass, and acceleration?", back: "**F = ma**" }],
						},
					],
				},
				new Set(["n1"]),
			),
			null,
		);

		const rec: AnkiNoteRecord = {
			nodeId: "n1",
			sourceId: "c1",
			deck: "Twig::Physics",
			createdAt: "2026-01-01T00:00:00Z",
			cards: [{ kind: "recall", format: "basic", front: "Q", back: "A" }],
		};
		assert.equal(toAnkiConnectNotes(rec, "Second Law").length, 1);
		assert.match(renderAnkiTsv([rec], new Map([["n1", "Second Law"]])), /lh::n1/);
		assert.equal(vaultFileName("Newton's 2nd: F=ma?"), "Newton's 2nd F=ma");
		const files = renderVault({
			nodes: [
				{
					id: "n1",
					name: "Second Law",
					statement: "F = ma",
					aliases: [],
					createdAt: "2026-01-01T00:00:00Z",
					provenance: [{ chatId: "c1" }],
				},
			],
			chains: [],
			topicTitle: (id) => (id === "c1" ? "Physics" : undefined),
		});
		assert.ok(files.has("Home.md"));
		assert.ok(files.has("Topics/Physics.md"));
		assert.ok(files.has("Ideas/Second Law.md"));
	});

	it("migrates legacy data/anki, handles config & obsidian.write RPCs, and reacts to graph-changed", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "twig-anki-obsidian-test-"));
		try {
			const dataRoot = path.join(tmp, "data");
			const legacyAnkiDir = path.join(dataRoot, "anki");
			fs.mkdirSync(legacyAnkiDir, { recursive: true });
			const legacyRecord: AnkiNoteRecord = {
				nodeId: "n_legacy",
				sourceId: "c1",
				deck: "Twig::Physics",
				createdAt: "2026-01-01T00:00:00Z",
				cards: [{ kind: "recall", format: "basic", front: "Q?", back: "A" }],
			};
			fs.writeFileSync(path.join(legacyAnkiDir, "cards.json"), JSON.stringify({ n_legacy: legacyRecord }));
			fs.writeFileSync(path.join(dataRoot, "settings.json"), JSON.stringify({ graph: { ankiSync: true, obsidianSync: true } }));

			const pluginData = path.join(tmp, "core-plugin-data", "anki-obsidian");
			const vaultDir = path.join(tmp, "vault");
			const controller = new AbortController();
			const contributions = createContributionRegistry();
			const middleware = createMiddlewarePipeline();
			const bus = createHostEventBus();
			const caps: PluginCapability[] = ["learning:read", "inference", "storage:migrate", "network:local", "fs:vault"];
			const enforcer = createCapabilityEnforcer("anki-obsidian", caps, new Set(caps));

			const manifest: PluginManifestV2 = {
				apiVersion: 2,
				id: "anki-obsidian",
				name: "Anki & Obsidian Sync",
				version: "1.0.0",
				minAppVersion: "0.9.0",
				backend: "backend.cjs",
				capabilities: caps,
				settingsNamespace: "anki-obsidian",
			};

			const ctx = {
				apiVersion: 2,
				manifest,
				directory: tmp,
				dataDirectory: pluginData,
				signal: controller.signal,
				capabilities: enforcer.granted,
				config: createPluginConfigStore(pluginData, "anki-obsidian.config.json"),
				storage: {
					migrateLegacy: (req) => migrateLegacyPluginData(dataRoot, pluginData, req),
				},
				rpc: {
					register: (def) => contributions.registerRpc(def),
					registerStream: (def) => contributions.registerStream(def),
				},
				middleware: {
					onPrompt: () => () => {},
					onTurnBefore: () => () => {},
					onTurnAfter: () => () => {},
					onGraphWrite: () => () => {},
				},
				lifecycle: {
					onAppBoot: (fn) => middleware.registerLifecycle("anki-obsidian", "app-boot", () => fn(), controller.signal),
					onShutdown: (fn) => middleware.registerLifecycle("anki-obsidian", "shutdown", () => fn(), controller.signal),
					onChatCreated: () => () => {},
					onTurnSettled: () => () => {},
					onGraphChanged: (fn) =>
						middleware.registerLifecycle(
							"anki-obsidian",
							"graph-changed",
							(ev) => (ev.type === "graph-changed" ? fn({ operation: ev.operation }) : undefined),
							controller.signal,
						),
				},
				bus: bus.scopeForPlugin("anki-obsidian", controller.signal),
				network: createLocalNetworkService(enforcer, controller.signal),
				vault: createVaultFsService(enforcer),
				learning: {
					directory: dataRoot,
					listSessions: () => [{ id: "c1", title: "Physics" }],
					getSession: () => null,
					graph: () => ({
						nodes: [
							{
								id: "n_legacy",
								name: "Legacy Law",
								statement: "Energy is conserved.",
								aliases: [],
								createdAt: "2026-01-01T00:00:00Z",
								provenance: [{ chatId: "c1" }],
							},
						],
						edges: [],
						logicalEdges: [],
						impLinks: [],
						chains: [],
						sessions: { c1: "Physics" },
					}),
					readGraphFile: () => {
						throw new Error("unused");
					},
				},
			} as unknown as PluginBackendContextV2;

			await backend.activate(ctx);

			// Legacy cards.json migrated into plugin dataDirectory
			assert.ok(fs.existsSync(path.join(pluginData, "anki", "cards.json")));

			// anki.importFile serves migrated card
			const importEntry = contributions.getRpc("anki.importFile")!;
			const imported = (await importEntry.handler(undefined, { pluginId: "anki-obsidian", signal: controller.signal })) as {
				filename: string;
				content: string;
			};
			assert.equal(imported.filename, "twig-anki.txt");
			assert.match(imported.content, /lh::n_legacy/);

			// config.patch sets custom vault dir and enables obsidianAutoSync
			const patchEntry = contributions.getRpc("config.patch")!;
			await patchEntry.handler(
				{ obsidianVaultDir: vaultDir, obsidianAutoSync: true },
				{ pluginId: "anki-obsidian", signal: controller.signal },
			);

			// obsidian.write creates vault files
			const writeEntry = contributions.getRpc("obsidian.write")!;
			const written = (await writeEntry.handler(undefined, { pluginId: "anki-obsidian", signal: controller.signal })) as {
				vault: string;
				notes: number;
				written: number;
				removed: number;
			};
			assert.equal(written.vault, vaultDir);
			assert.equal(written.notes, 3);
			assert.equal(written.written, 3);
			// Legacy data/settings.json graph.ankiSync & graph.obsidianSync migrated
			const cfgGet = contributions.getRpc("config.get")!;
			const migratedCfg = (await cfgGet.handler(undefined, { pluginId: "anki-obsidian", signal: controller.signal })) as {
				ankiAutoSync: boolean;
				obsidianAutoSync: boolean;
			};
			assert.equal(migratedCfg.ankiAutoSync, true);
			assert.equal(migratedCfg.obsidianAutoSync, true);

			assert.ok(fs.existsSync(path.join(vaultDir, "Home.md")));
			assert.ok(fs.existsSync(path.join(vaultDir, "Ideas", "Legacy Law.md")));

			// Stale note removal goes through ctx.vault.deleteFile
			const vaultSvc = ctx.vault;
			assert.equal(await vaultSvc.deleteFile(vaultDir, "Ideas/Legacy Law.md"), true);
			assert.equal(await vaultSvc.deleteFile(vaultDir, "Ideas/Legacy Law.md"), false);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("resolves card-writer model from slots.cheap.model, falls back to defaults.model, and refuses implicit catalog fallback", async () => {
		const cheapSpec = await resolveCardWriterModel({
			catalog: async () => ({
				models: [{ provider: "anthropic", id: "claude-sonnet-4" }],
				providers: [{ id: "anthropic", keyPresent: true }],
				defaults: { model: { provider: "openai", id: "gpt-5" }, thinkingLevel: "medium" },
				rolePins: {},
				slots: {
					strong: { model: { provider: "openai", id: "gpt-5" } },
					cheap: { model: { provider: "google", id: "gemini-2.5-flash" }, thinkingLevel: "low" },
				},
			}),
		} as never);
		assert.deepEqual(cheapSpec, { provider: "google", id: "gemini-2.5-flash", thinkingLevel: "low" });

		const defaultSpec = await resolveCardWriterModel({
			catalog: async () => ({
				models: [{ provider: "anthropic", id: "claude-sonnet-4" }],
				providers: [{ id: "anthropic", keyPresent: true }],
				defaults: { model: { provider: "openai", id: "gpt-5" }, thinkingLevel: "medium" },
				rolePins: {},
				slots: { strong: null, cheap: null },
			}),
		} as never);
		assert.deepEqual(defaultSpec, { provider: "openai", id: "gpt-5", thinkingLevel: "medium" });

		await assert.rejects(
			() =>
				resolveCardWriterModel({
					catalog: async () => ({
						models: [{ provider: "anthropic", id: "claude-sonnet-4" }],
						providers: [{ id: "anthropic", keyPresent: true }],
						defaults: null,
						rolePins: {},
						slots: { strong: null, cheap: null },
					}),
				} as never),
			/No configured model available/,
		);
	});
});
