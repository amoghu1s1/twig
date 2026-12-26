/** Learning Paths v2 — Persistent Path Architect agent definition & tools. */
import { Type } from "typebox";
import type {
	PluginAgentDefinition,
	PluginAgentTool,
	PluginBackendContextV2,
	PluginModelSpec,
	ReadingRecord,
} from "learnharness-plugin-api";
import {
	ARTIFACT_TYPES,
	DomainValidationError,
	NODE_TYPES,
	parseLearningPath,
	type ArchitectModelConfig,
	type LearningPath,
	type PluginConfig,
} from "../core/schema.ts";
import {
	DraftError,
	buildArchitectSystemPrompt,
	completeDraft,
	normalizeDraftArguments,
} from "../core/framework.ts";
import { StoreError, type LearningPathStore } from "../core/store.ts";

export const ARCHITECT_DEFINITION_ID = "learning-path-architect";
const ARCHITECT_MAX_TURNS = 16;
const DEFAULT_CHUNK_CHARS = 12_000;
const MAX_CHUNK_CHARS = 24_000;

export interface ArchitectOptions {
	readonly store: LearningPathStore;
	readonly getConfig: () => PluginConfig;
	readonly fallbackChatId?: () => string | null;
	readonly existingPath?: LearningPath | null;
	readonly onPathSaved?: (path: LearningPath, created: boolean) => void;
}

type ToolExecContext = { readonly sessionId?: string; readonly definitionId?: string };

function hasToolCallId(msg: unknown, toolCallId: string): boolean {
	if (!msg || typeof msg !== "object") return false;
	const content = (msg as { content?: unknown }).content;
	if (!Array.isArray(content)) return false;
	return content.some((part) => part && typeof part === "object" && (part as { type?: string; id?: string }).type === "toolCall" && (part as { id?: string }).id === toolCallId);
}

function resolveArchitectChatId(
	ctx: PluginBackendContextV2,
	opts: ArchitectOptions,
	toolCallId: string,
	execCtx?: ToolExecContext,
): string | null {
	if (typeof execCtx?.sessionId === "string" && execCtx.sessionId.trim()) {
		return execCtx.sessionId;
	}
	try {
		const sessions = ctx.agents.list().filter((s) => s.definitionId === ARCHITECT_DEFINITION_ID);
		for (const s of sessions) {
			if (hasToolCallId(s.partial, toolCallId) || s.messages.some((m) => hasToolCallId(m, toolCallId))) {
				return s.id;
			}
		}
		const running = sessions.filter((s) => s.status === "running");
		if (running.length === 1) return running[0]!.id;
	} catch { /* ignore in minimal mocks */ }
	return opts.fallbackChatId?.() ?? null;
}

const okResult = <T>(details: T, text: string) => ({ content: [{ type: "text" as const, text }], details });
const errResult = (message: string) => ({ content: [{ type: "text" as const, text: message }], details: { error: message } });

function assertLive(ctx: PluginBackendContextV2, signal?: AbortSignal): void {
	if (ctx.signal.aborted || signal?.aborted) throw new Error("Operation cancelled.");
}

function toModelSpec(model: ArchitectModelConfig): PluginModelSpec {
	return {
		provider: model.provider,
		id: model.id,
		...(model.thinkingLevel ? { thinkingLevel: model.thinkingLevel } : {}),
	};
}

function readingToMarkdown(r: ReadingRecord): string {
	const parts: string[] = [`# ${r.title}`];
	if (r.body) parts.push(r.body);
	if (r.sections?.length) {
		for (const s of r.sections) parts.push(`## ${s.heading}\n\n${s.body}`);
	}
	if (r.terms?.length) {
		parts.push("## Glossary\n" + r.terms.map((t) => `- **${t.term}**: ${t.definition}`).join("\n"));
	}
	return parts.join("\n\n");
}

function pathOutline(p: LearningPath, store: LearningPathStore) {
	const ws = store.workspace(p.id);
	const itemsByNode = new Map<string, Array<{ kind: string; title: string; sourceId?: string }>>();
	for (const item of ws?.items ?? []) {
		for (const link of item.links) {
			const list = itemsByNode.get(link.to) ?? [];
			list.push({ kind: item.kind, title: item.title, ...(item.sourceId ? { sourceId: item.sourceId } : {}) });
			itemsByNode.set(link.to, list);
		}
	}
	return {
		id: p.id,
		title: p.title,
		goal: p.goal,
		...(p.artifactDefault ? { artifactDefault: p.artifactDefault } : {}),
		sourceSpine: p.sourceSpine,
		modules: p.modules.map((m) => ({
			id: m.id,
			title: m.title,
			...(m.goal ? { goal: m.goal } : {}),
			nodes: m.nodes.map((n) => ({
				id: n.id,
				type: n.type,
				title: n.title,
				goal: n.goal,
				sourceAnchor: {
					...n.sourceAnchor,
					...(n.readingId && !n.sourceAnchor.readingId ? { readingId: n.readingId } : {}),
				},
				...(n.lightPreReading ? { lightPreReading: n.lightPreReading } : {}),
				...(n.interleavesNodeIds.length ? { interleavesNodeIds: n.interleavesNodeIds } : {}),
				...(n.artifactConfig ? { artifactConfig: n.artifactConfig } : {}),
				progression: n.progression,
				...(itemsByNode.has(n.id) ? { workspaceItems: itemsByNode.get(n.id) } : {}),
			})),
		})),
	};
}

function makeTools(ctx: PluginBackendContextV2, opts: ArchitectOptions): PluginAgentTool[] {
	const listUploadedSources: PluginAgentTool = {
		name: "list_uploaded_sources",
		description: "List learner-uploaded Markdown/PDF sources stored in the path source library.",
		parameters: Type.Object({}),
		execute: async (_id, _params, signal) => {
			assertLive(ctx, signal);
			const sources = opts.store.sources().map((s) => ({
				sourceId: s.sourceId,
				name: s.name,
				uploadedAt: s.uploadedAt,
				byteSize: s.byteSize,
			}));
			return okResult({ sources }, JSON.stringify({ sources }));
		},
	};

	const readUploadedChunk: PluginAgentTool = {
		name: "read_uploaded_source_chunk",
		description: `Read a bounded UTF-16 chunk (max ${MAX_CHUNK_CHARS} chars) from an uploaded source by sourceId.`,
		parameters: Type.Object({
			sourceId: Type.String({ minLength: 1 }),
			offset: Type.Optional(Type.Integer({ minimum: 0 })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_CHUNK_CHARS })),
		}),
		execute: async (_id, raw, signal) => {
			assertLive(ctx, signal);
			const p = (raw ?? {}) as { sourceId?: string; offset?: number; limit?: number };
			try {
				const text = opts.store.readSource(String(p.sourceId ?? ""));
				if (text === null) return errResult(`Unknown uploaded source "${p.sourceId}". Call list_uploaded_sources first.`);
				const start = Math.min(Math.max(0, p.offset ?? 0), text.length);
				const end = Math.min(start + Math.min(p.limit ?? DEFAULT_CHUNK_CHARS, MAX_CHUNK_CHARS), text.length);
				const out = { sourceId: p.sourceId, chunkStart: start, chunkEnd: end, totalCharacters: text.length, nextOffset: end < text.length ? end : null, text: text.slice(start, end) };
				return okResult(out, JSON.stringify(out));
			} catch (e) {
				return errResult(e instanceof Error ? e.message : String(e));
			}
		},
	};

	const listTwigReadings: PluginAgentTool = {
		name: "list_twig_readings",
		description: "List existing Twig Readings the learner can anchor a learning path or node to.",
		parameters: Type.Object({}),
		execute: async (_id, _params, signal) => {
			assertLive(ctx, signal);
			const readings = ctx.learning.listReadings().map((r) => ({
				readingId: r.id,
				title: r.title,
				kind: r.kind,
				status: r.status,
				updatedAt: r.updatedAt,
			}));
			return okResult({ readings }, JSON.stringify({ readings }));
		},
	};

	const readTwigReadingChunk: PluginAgentTool = {
		name: "read_twig_reading_chunk",
		description: `Read a bounded chunk (max ${MAX_CHUNK_CHARS} chars) of a Twig Reading by readingId.`,
		parameters: Type.Object({
			readingId: Type.String({ minLength: 1 }),
			offset: Type.Optional(Type.Integer({ minimum: 0 })),
			limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_CHUNK_CHARS })),
		}),
		execute: async (_id, raw, signal) => {
			assertLive(ctx, signal);
			const p = (raw ?? {}) as { readingId?: string; offset?: number; limit?: number };
			try {
				const reading = ctx.learning.getReading(String(p.readingId ?? ""));
				if (!reading) return errResult(`Unknown Twig reading "${p.readingId}". Call list_twig_readings first.`);
				const md = readingToMarkdown(reading);
				const start = Math.min(Math.max(0, p.offset ?? 0), md.length);
				const end = Math.min(start + Math.min(p.limit ?? DEFAULT_CHUNK_CHARS, MAX_CHUNK_CHARS), md.length);
				const out = { readingId: reading.id, title: reading.title, chunkStart: start, chunkEnd: end, totalCharacters: md.length, nextOffset: end < md.length ? end : null, text: md.slice(start, end) };
				return okResult(out, JSON.stringify(out));
			} catch (e) {
				return errResult(e instanceof Error ? e.message : String(e));
			}
		},
	};

	const getLearningPath: PluginAgentTool = {
		name: "get_learning_path",
		description: "Read the current id-bearing outline of a learning path before refining it. Omit id to fetch this conversation's latest path or list paths.",
		parameters: Type.Object({ id: Type.Optional(Type.String()) }),
		execute: async (toolCallId, raw, signal, _onUpdate, execCtx?: ToolExecContext) => {
			assertLive(ctx, signal);
			const p = (raw ?? {}) as { id?: string };
			const chatId = resolveArchitectChatId(ctx, opts, toolCallId, execCtx);
			let found: LearningPath | null = null;
			if (typeof p.id === "string" && p.id.trim()) found = opts.store.path(p.id.trim());
			else if (chatId) {
				found = opts.store.paths().filter((c) => c.architectChatId === chatId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
			}
			if (!found) {
				const known = opts.store.paths().map((c) => ({ id: c.id, title: c.title }));
				if (p.id) return errResult(`Unknown learning path "${p.id}". Known: ${JSON.stringify(known)}`);
				return okResult({ paths: known }, JSON.stringify({ paths: known }));
			}
			const outline = pathOutline(found, opts.store);
			return okResult({ path: outline }, JSON.stringify(outline));
		},
	};

	const saveDraft = async (toolCallId: string, raw: unknown, jsonInput: boolean, signal?: AbortSignal, execCtx?: ToolExecContext) => {
		assertLive(ctx, signal);
		const chatId = resolveArchitectChatId(ctx, opts, toolCallId, execCtx);
		if (!chatId) return errResult("No active Architect conversation. Create or open a conversation first.");
		try {
			let draft: unknown = raw;
			if (jsonInput) {
				const obj = raw as { draftJson?: unknown };
				if (typeof obj?.draftJson !== "string" || obj.draftJson.length > 200_000) {
					return errResult("draftJson must be a JSON string of at most 200,000 characters.");
				}
				try { draft = JSON.parse(obj.draftJson); } catch {
					return errResult("draftJson must contain one valid JSON object without code fences.");
				}
			}
			const normalized = normalizeDraftArguments(draft);
			const idField = normalized && typeof normalized === "object" && !Array.isArray(normalized) ? (normalized as { id?: unknown }).id : undefined;
			const trimmedId = typeof idField === "string" && idField.trim() ? idField.trim() : undefined;
			if (!trimmedId) {
				const owned = opts.store.paths().find((p) => p.architectChatId === chatId);
				if (owned) {
					return errResult(`This Architect conversation already owns path "${owned.title}" (id "${owned.id}"). Call get_learning_path and pass id "${owned.id}" to refine it instead of creating a duplicate.`);
				}
			}
			const existing = trimmedId ? opts.store.path(trimmedId) : null;
			const expectedRevision = existing ? opts.store.pathRevision(existing.id) : undefined;
			const knownReadings = (() => {
				try { return ctx.learning.listReadings().map((r) => ({ id: r.id, title: r.title })); } catch { return []; }
			})();
			const completed = completeDraft(normalized, existing, chatId, new Date().toISOString(), {
				knownSources: opts.store.sources(),
				knownReadings,
			});
			const parsed = parseLearningPath(completed);

			// Verify referenced uploaded sources exist
			const uploadedRefs = parsed.sourceSpine.mode === "uploaded" ? parsed.sourceSpine.sources : (parsed.sourceSpine.mode === "canonical" ? parsed.sourceSpine.supplements ?? [] : []);
			for (const src of uploadedRefs) {
				if (opts.store.readSource(src.sourceId) === null) {
					return errResult(`Uploaded source "${src.sourceId}" (${src.name}) is not stored. Call list_uploaded_sources.`);
				}
			}
			// Verify referenced Twig Readings exist
			const readingIdsToCheck = new Set<string>();
			if (parsed.sourceSpine.mode === "reading") {
				for (const r of parsed.sourceSpine.readings) readingIdsToCheck.add(r.readingId);
			}
			for (const m of parsed.modules) {
				for (const n of m.nodes) {
					if (n.sourceAnchor.readingId) readingIdsToCheck.add(n.sourceAnchor.readingId);
					if (n.readingId) readingIdsToCheck.add(n.readingId);
				}
			}
			for (const rid of readingIdsToCheck) {
				if (!ctx.learning.getReading(rid)) {
					return errResult(`Twig reading "${rid}" does not exist. Call list_twig_readings to get real readingIds.`);
				}
			}
			assertLive(ctx, signal);
			const created = opts.store.path(parsed.id) === null;
			const saved = opts.store.savePath(parsed, expectedRevision !== undefined ? { expectedRevision } : undefined);
			opts.onPathSaved?.(saved, created);
			const nodeCount = saved.modules.reduce((acc, m) => acc + m.nodes.length, 0);
			const summary = {
				id: saved.id,
				modules: saved.modules.map((m) => ({ id: m.id, title: m.title, nodes: m.nodes.map((n) => ({ id: n.id, title: n.title })) })),
			};
			return okResult(
				{ pathId: saved.id, title: saved.title, created, modules: saved.modules.length, nodes: nodeCount, updatedAt: saved.updatedAt },
				`${created ? "Created" : "Updated"} learning path "${saved.title}" (${saved.id}) with ${saved.modules.length} module(s) and ${nodeCount} node(s). Outline with ids: ${JSON.stringify(summary)}`,
			);
		} catch (e) {
			if (e instanceof DomainValidationError || e instanceof DraftError || e instanceof StoreError) {
				return errResult(`Learning path rejected; nothing written. ${e.message}`);
			}
			throw e;
		}
	};

	const litUnion = <T extends readonly string[]>(vals: T) =>
		Type.Union(vals.map((v) => Type.Literal(v)) as [ReturnType<typeof Type.Literal>, ...ReturnType<typeof Type.Literal>[]]);

	const nodeDraftSchema = Type.Object({
		id: Type.Optional(Type.String()),
		type: litUnion(NODE_TYPES),
		title: Type.String(),
		goal: Type.String({ description: "Concrete learning objective for this node." }),
		sourceAnchor: Type.Object({
			reference: Type.String({ description: "Title of the textbook, uploaded source, or Twig reading." }),
			chapter: Type.Optional(Type.String()),
			section: Type.Optional(Type.String()),
			pages: Type.Optional(Type.String()),
			readingId: Type.Optional(Type.String()),
		}),
		lightPreReading: Type.Optional(Type.String()),
		interleavesNodeIds: Type.Optional(Type.Array(Type.String())),
		artifactConfig: Type.Optional(Type.Object({
			type: litUnion(ARTIFACT_TYPES),
			instructions: Type.Optional(Type.String()),
		})),
	});

	const canonicalRefSchema = Type.Object({
		title: Type.String(),
		author: Type.Optional(Type.String()),
		edition: Type.Optional(Type.String()),
		kind: Type.Optional(Type.Union([Type.Literal("textbook"), Type.Literal("course"), Type.Literal("specification")])),
	});
	const uploadedRefSchema = Type.Object({
		sourceId: Type.String({ description: "Exact UUID from list_uploaded_sources." }),
		name: Type.Optional(Type.String()),
		uploadedAt: Type.Optional(Type.String()),
	});
	const sourceSpineDraftSchema = Type.Object({
		mode: Type.Union([Type.Literal("canonical"), Type.Literal("uploaded"), Type.Literal("reading")]),
		references: Type.Optional(Type.Array(canonicalRefSchema)),
		sources: Type.Optional(Type.Array(uploadedRefSchema)),
		readings: Type.Optional(Type.Array(Type.Object({
			readingId: Type.String({ description: "Exact readingId from list_twig_readings." }),
			title: Type.Optional(Type.String()),
		}))),
		supplements: Type.Optional(Type.Array(Type.Union([canonicalRefSchema, uploadedRefSchema]))),
	});

	const saveLearningPath: PluginAgentTool = {
		name: "save_learning_path",
		description: "Save a new or refined learning path draft. Supply title, goal, sourceSpine (mode 'canonical' with references[], 'uploaded' with sources:[{sourceId}], or 'reading' with readings:[{readingId}]), and modules:[{title, nodes:[{type, title, goal, sourceAnchor:{reference, chapter?, section?}, artifactConfig?:{type, instructions?}}]}]. Server adds ids, timestamps, progression, and interleaving while preserving all existing learner state.",
		parameters: Type.Object({
			id: Type.Optional(Type.String()),
			title: Type.String(),
			goal: Type.String(),
			sourceSpine: sourceSpineDraftSchema,
			modules: Type.Array(Type.Object({
				id: Type.Optional(Type.String()),
				title: Type.String(),
				goal: Type.Optional(Type.String()),
				nodes: Type.Array(nodeDraftSchema, { minItems: 1 }),
			}), { minItems: 1 }),
			artifactDefault: Type.Optional(litUnion(ARTIFACT_TYPES)),
		}),
		prepareArguments: (args: unknown) => normalizeDraftArguments(args) as never,
		execute: async (toolCallId, raw, signal, _onUpdate, execCtx?: ToolExecContext) => saveDraft(toolCallId, raw, false, signal, execCtx),
	};

	const saveLearningPathJson: PluginAgentTool = {
		name: "save_learning_path_json",
		description: "Fallback for large outlines: pass ONE valid JSON object string in draftJson.",
		parameters: Type.Object({ draftJson: Type.String({ minLength: 2 }) }),
		execute: async (toolCallId, raw, signal, _onUpdate, execCtx?: ToolExecContext) => saveDraft(toolCallId, raw, true, signal, execCtx),
	};

	return [listUploadedSources, readUploadedChunk, listTwigReadings, readTwigReadingChunk, getLearningPath, saveLearningPath, saveLearningPathJson];
}

export function buildArchitectDefinition(
	ctx: PluginBackendContextV2,
	model: ArchitectModelConfig,
	opts: ArchitectOptions,
): PluginAgentDefinition {
	return {
		id: ARCHITECT_DEFINITION_ID,
		model: toModelSpec(model),
		instructions: buildArchitectSystemPrompt({ config: opts.getConfig(), existingPath: opts.existingPath ?? null }),
		maxTurns: ARCHITECT_MAX_TURNS,
		tools: makeTools(ctx, opts),
	};
}

export function registerArchitect(
	ctx: PluginBackendContextV2,
	model: ArchitectModelConfig,
	opts: ArchitectOptions,
): { definition: PluginAgentDefinition; unregister: () => void } {
	const definition = buildArchitectDefinition(ctx, model, opts);
	const unregister = ctx.agents.register(definition);
	return { definition, unregister };
}
