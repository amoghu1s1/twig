/** Learning Paths v2 — Frozen RPC & SSE Stream Contract for concurrent backend & UI builds. */
import { Type, type Static } from "typebox";
import type { PluginAgentSnapshot } from "learnharness-plugin-api";
import {
	ArchitectModelSchema, ArchitectPreferencesSchema, ArtifactConfigSchema, ArtifactDefaultsSchema,
	ArtifactTypeSchema, ChildSessionKindSchema, ErrorCategorySchema, GraphConceptLinkSchema,
	MAX_PATH_FOLDER_SEGMENTS, MAX_PATH_FOLDER_SEGMENT_LENGTH, MAX_PATH_TAGS, MAX_PATH_TAG_LENGTH,
	MAX_WORKSPACE_ITEM_TITLE_LENGTH, ProgressionStateSchema, SourceAnchorSchema, ThinkingLevelSchema,
	WorkspaceItemLinkSchema, type ArchitectModelConfig, type ArtifactType, type ChildSessionKind,
	type ChildSessionLink, type LearningPath, type NodeType, type PathNode, type PluginConfig,
	type UploadedSourceReference, type WorkspaceItem, type WorkspaceManifest,
} from "./schema.ts";
import type { ArchitectProgress } from "./topics.ts";
import type { ExportFormat, ExportedLearningPath } from "./export.ts";

const S = (max: number, min = 1) => Type.String({ minLength: min, maxLength: max });
const Opt = Type.Optional;
const NullOr = <T extends ReturnType<typeof Type.String> | typeof ArtifactTypeSchema | typeof ArtifactConfigSchema>(t: T) => Type.Union([t, Type.Null()]);
const Id = S(128);
const Uuid = S(36, 36);
const Empty = Type.Object({});

export const ExportFormatSchema = Type.Union([Type.Literal("json"), Type.Literal("markdown")]);

export const RpcInputSchemas = {
	"paths.list": Empty,
	"paths.get": Type.Object({ pathId: Id }),
	"paths.updateMeta": Type.Object({
		pathId: Id, title: Opt(S(300)), goal: Opt(S(4000)), artifactDefault: Opt(NullOr(ArtifactTypeSchema)),
		tags: Opt(Type.Array(S(MAX_PATH_TAG_LENGTH), { maxItems: MAX_PATH_TAGS })),
		folder: Opt(NullOr(S(MAX_PATH_FOLDER_SEGMENTS * (MAX_PATH_FOLDER_SEGMENT_LENGTH + 1)))),
	}),
	"paths.updateNode": Type.Object({
		pathId: Id, nodeId: Id, progression: Opt(ProgressionStateSchema),
		artifactConfig: Opt(NullOr(ArtifactConfigSchema)), artifactNote: Opt(NullOr(S(2000))),
		readingId: Opt(NullOr(Id)), graphConceptLinks: Opt(Type.Array(GraphConceptLinkSchema)),
		lightPreReading: Opt(NullOr(S(1000))), sourceAnchor: Opt(SourceAnchorSchema),
	}),
	"paths.delete": Type.Object({ pathId: Id }),
	"paths.export": Type.Object({ pathId: Id, format: ExportFormatSchema }),

	"errors.update": Type.Object({
		pathId: Id, nodeId: Id, action: Type.Union([Type.Literal("add"), Type.Literal("update"), Type.Literal("delete")]),
		errorId: Opt(Id), category: Opt(ErrorCategorySchema), summary: Opt(S(2000)),
		resolved: Opt(Type.Boolean()), notes: Opt(NullOr(S(2000))), sessionChatId: Opt(Id),
	}),
	"pivots.decide": Type.Object({
		pathId: Id, nodeId: Id, pivotId: Id,
		decision: Type.Union([Type.Literal("accept"), Type.Literal("dismiss")]),
		insertAfterNodeId: Opt(Id),
	}),

	"workspace.list": Type.Object({ pathId: Id, sync: Opt(Type.Boolean()) }),
	"workspace.saveNote": Type.Object({
		pathId: Id, itemId: Opt(Uuid),
		kind: Opt(Type.Union([Type.Literal("note"), Type.Literal("session_artifact"), Type.Literal("code")])),
		title: S(MAX_WORKSPACE_ITEM_TITLE_LENGTH), content: Type.String({ minLength: 1 }),
		caption: Opt(S(2000)), links: Opt(Type.Array(WorkspaceItemLinkSchema)), addedBy: Opt(S(137)),
	}),
	"workspace.saveSource": Type.Object({
		pathId: Id, sourceId: Uuid, title: Opt(S(MAX_WORKSPACE_ITEM_TITLE_LENGTH)),
		caption: Opt(S(2000)), links: Opt(Type.Array(WorkspaceItemLinkSchema)), addedBy: Opt(S(137)),
	}),
	"workspace.setLinks": Type.Object({
		pathId: Id, itemId: Uuid, title: Opt(S(MAX_WORKSPACE_ITEM_TITLE_LENGTH)),
		caption: Opt(NullOr(S(2000))), links: Opt(Type.Array(WorkspaceItemLinkSchema)),
	}),
	"workspace.readItem": Type.Object({ pathId: Id, itemId: Uuid }),
	"workspace.deleteItem": Type.Object({ pathId: Id, itemId: Uuid }),
	"workspace.openExternal": Type.Object({ pathId: Id, itemId: Opt(Uuid) }),

	"sessions.prepare": Type.Object({ pathId: Id, nodeId: Id, kind: ChildSessionKindSchema }),
	"sessions.link": Type.Object({ pathId: Id, nodeId: Id, chatId: Id, kind: ChildSessionKindSchema, label: Opt(S(200)) }),
	"sessions.unlink": Type.Object({ pathId: Id, nodeId: Id, chatId: Id }),
	"sessions.forChat": Type.Object({ chatId: Id }),
	"sessions.available": Type.Object({ pathId: Opt(Id) }),

	"bridge.listReadings": Empty,
	"bridge.nodeMistakes": Type.Object({ pathId: Id, nodeId: Id }),
	"bridge.graphConcepts": Type.Object({ pathId: Opt(Id), nodeId: Opt(Id), query: Opt(Type.String({ maxLength: 400 })), ids: Opt(Type.Array(Id, { maxItems: 200 })) }),

	"architect.get": Type.Object({ chatId: Opt(Id), pathId: Opt(Id) }),
	"architect.create": Type.Object({ pathId: Opt(Id) }),
	"architect.send": Type.Object({ chatId: Id, text: S(40_000), requestId: S(128), pathId: Opt(Id) }),
	"architect.abort": Type.Object({ chatId: Id }),
	"architect.setModel": Type.Object({ followHostSlot: Type.Boolean(), model: Opt(ArchitectModelSchema), thinkingLevel: Opt(ThinkingLevelSchema) }),

	"settings.get": Empty,
	"settings.update": Type.Object({
		artifactDefaults: Opt(ArtifactDefaultsSchema), architect: Opt(ArchitectPreferencesSchema),
		graphContextEnabled: Opt(Type.Boolean()), mapRevisitEnabled: Opt(Type.Boolean()),
	}),
	"sources.upload": Type.Object({ name: S(300), markdown: Type.String({ minLength: 1 }) }),
	"sources.list": Empty,
} as const;

export type RpcName = keyof typeof RpcInputSchemas;

export interface ChatPathLink {
	readonly pathId: string; readonly pathTitle: string; readonly nodeId: string;
	readonly nodeTitle: string; readonly nodeType: NodeType; readonly kind: ChildSessionKind; readonly artifactType: ArtifactType;
}
export interface AvailableSessionSummary {
	readonly chatId: string; readonly title: string; readonly kind: ChildSessionKind; readonly updatedAt: string;
	readonly linkedTo?: { readonly pathId: string; readonly nodeId: string; readonly nodeTitle: string };
}
export interface BridgeReadingSummary { readonly id: string; readonly title: string; readonly updatedAt?: string; readonly sourceLabel?: string; }
export interface BridgeMistakeSummary { readonly id: string; readonly chatId?: string; readonly topic?: string; readonly summary: string; readonly status?: "pending" | "ready" | "failed"; readonly createdAt?: string; }
export interface BridgeGraphConcept { readonly id: string; readonly statement: string; readonly aliases?: readonly string[]; }

export interface RpcOutputs {
	"paths.list": { paths: readonly LearningPath[] };
	"paths.get": { path: LearningPath; workspace: WorkspaceManifest | null };
	"paths.updateMeta": { path: LearningPath };
	"paths.updateNode": { path: LearningPath; node: PathNode };
	"paths.delete": { deleted: boolean };
	"paths.export": ExportedLearningPath;
	"errors.update": { path: LearningPath; node: PathNode };
	"pivots.decide": { path: LearningPath; node: PathNode; insertedNode?: PathNode };
	"workspace.list": { manifest: WorkspaceManifest | null };
	"workspace.saveNote": { item: WorkspaceItem; manifest: WorkspaceManifest };
	"workspace.saveSource": { item: WorkspaceItem; manifest: WorkspaceManifest };
	"workspace.setLinks": { item: WorkspaceItem; manifest: WorkspaceManifest };
	"workspace.readItem": { item: WorkspaceItem; content: string | null };
	"workspace.deleteItem": { deleted: boolean; manifest: WorkspaceManifest | null };
	"workspace.openExternal": { opened: boolean; error?: string; label?: string };
	"sessions.prepare": { title: string; kind: ChildSessionKind; openingPrompt: string };
	"sessions.link": { path: LearningPath; node: PathNode; link: ChildSessionLink };
	"sessions.unlink": { path: LearningPath; node: PathNode };
	"sessions.forChat": { match: ChatPathLink | null };
	"sessions.available": { sessions: readonly AvailableSessionSummary[] };
	"bridge.listReadings": { readings: readonly BridgeReadingSummary[] };
	"bridge.nodeMistakes": { mistakes: readonly BridgeMistakeSummary[] };
	"bridge.graphConcepts": { concepts: readonly BridgeGraphConcept[] };
	"architect.get": { snapshot: PluginAgentSnapshot | null; activeChatId: string | null; model: ArchitectModelConfig | null };
	"architect.create": { snapshot: PluginAgentSnapshot };
	"architect.send": { snapshot: PluginAgentSnapshot };
	"architect.abort": { aborted: boolean };
	"architect.setModel": { config: PluginConfig; activeModel: ArchitectModelConfig | null };
	"settings.get": { config: PluginConfig };
	"settings.update": { config: PluginConfig };
	"sources.upload": { reference: UploadedSourceReference; deduplicated: boolean };
	"sources.list": { sources: readonly UploadedSourceReference[] };
}

export type RpcInput<K extends RpcName> = Static<(typeof RpcInputSchemas)[K]>;
export type RpcOutput<K extends RpcName> = RpcOutputs[K];

export const STREAM_RPC_NAME = "events.stream";
export const StreamEventsInputSchema = Type.Object({ architectChatId: Opt(Id), pathId: Opt(Id) });
export type StreamEventsInput = Static<typeof StreamEventsInputSchema>;

export type LearningPathStreamEvent =
	| { event: "ready"; data: { ts: string } }
	| { event: "architect.progress"; data: ArchitectProgress }
	| { event: "paths.changed"; data: { pathId?: string; reason?: string } }
	| { event: "workspace.changed"; data: { pathId: string; itemId?: string } }
	| { event: "sources.changed"; data: { sourceId?: string } }
	| { event: "settings.changed"; data: Record<string, never> }
	| { event: "bridge.changed"; data: { source: "graph" | "mistakes" | "readings" } };

export type { ExportFormat, ExportedLearningPath };
