/** Plugin API v2 contracts (browser-safe, type-only + pure manifest validation).
 *  Extends v1 without breaking existing apiVersion: 1 plugins. */
import type { TSchema } from "typebox";
import type { ChatKind } from "./contracts/chat.ts";
import type { CoverageEntry, GraphChain, GraphNode, Position, SessionCheckpoint } from "./contracts.ts";
import type {
	PluginAgentKind,
	PluginBackendContext,
	PluginCleanup,
	PluginFrontendContext,
	PluginManifestV1,
} from "./plugins.ts";

export const PLUGIN_API_VERSION_V2 = 2 as const;
export const SUPPORTED_PLUGIN_API_VERSIONS = [1, 2] as const;

export const PLUGIN_CAPABILITIES = [
	"inference",
	"learning:read",
	"graph:write",
	"middleware:turn",
	"middleware:prompt",
	"middleware:graph",
	"storage:migrate",
	"network:local",
	"fs:vault",
	"rpc:stream",
	"warrant:hook",
] as const;

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

/** Capabilities that require explicit user consent for community plugins.
 *  Core / built-in plugins are auto-granted their declared capabilities. */
export const PRIVILEGED_PLUGIN_CAPABILITIES: ReadonlySet<PluginCapability> = new Set<PluginCapability>([
	"graph:write",
	"middleware:turn",
	"middleware:prompt",
	"middleware:graph",
	"storage:migrate",
	"network:local",
	"fs:vault",
	"warrant:hook",
]);

export function isPluginCapability(value: unknown): value is PluginCapability {
	return typeof value === "string" && (PLUGIN_CAPABILITIES as readonly string[]).includes(value);
}

export interface PluginCapabilityGrant {
	/** Declared capabilities currently active for this plugin. */
	granted: PluginCapability[];
	/** Declared privileged capabilities awaiting user consent (community plugins). */
	pending: PluginCapability[];
	/** Declared privileged capabilities explicitly denied by the user. */
	denied: PluginCapability[];
}

export interface PluginManifestV2 {
	apiVersion: 2;
	id: string;
	name: string;
	version: string;
	minAppVersion: string;
	description?: string;
	author?: string;
	/** Bundled browser ES module. Entry paths must not address plugin data. */
	main?: string;
	/** Bundled Node CommonJS module. Node builtins are available. */
	backend?: string;
	styles?: string;
	/** Declared runtime capabilities enforced by the host. */
	capabilities?: PluginCapability[];
	/** Optional plugin dependency map (pluginId -> minimum x.y.z version). */
	dependencies?: Record<string, string>;
	/** Optional settings namespace (defaults to manifest.id). */
	settingsNamespace?: string;
}

export type AnyPluginManifest = PluginManifestV1 | PluginManifestV2;

// ─── Middleware Pipeline & Lifecycle Hooks ───────────────────────────────────

export interface PluginMiddlewareOptions {
	/** Unique middleware ID within this plugin. */
	id: string;
	/** Lower numbers execute earlier; defaults to 0. Ties break by pluginId, then id. */
	priority?: number;
	/** Per-invocation timeout in milliseconds; defaults to 5000ms (fail-open on timeout). */
	timeoutMs?: number;
}

export interface PromptMiddlewareContext {
	readonly chatId: string;
	readonly agent: PluginAgentKind;
	systemPrompt: string;
	metadata?: Record<string, unknown>;
}

export interface PromptMiddlewareResult {
	systemPrompt?: string;
	append?: string;
}

export type PromptMiddlewareFn = (
	ctx: PromptMiddlewareContext,
	signal: AbortSignal,
) => void | PromptMiddlewareResult | Promise<void | PromptMiddlewareResult>;

export interface TurnBeforeMiddlewareContext {
	readonly chatId: string;
	readonly kind: ChatKind;
	userInput: string;
	metadata?: Record<string, unknown>;
}

export interface TurnBeforeMiddlewareResult {
	userInput?: string;
	metadata?: Record<string, unknown>;
}

export type TurnBeforeMiddlewareFn = (
	ctx: TurnBeforeMiddlewareContext,
	signal: AbortSignal,
) => void | TurnBeforeMiddlewareResult | Promise<void | TurnBeforeMiddlewareResult>;

export interface TurnAfterMiddlewareContext {
	readonly chatId: string;
	readonly kind: ChatKind;
	readonly settled: boolean;
	readonly messageCount: number;
	readonly metadata?: Record<string, unknown>;
}

export type TurnAfterMiddlewareFn = (
	ctx: TurnAfterMiddlewareContext,
	signal: AbortSignal,
) => void | Promise<void>;

export type GraphWriteOperation =
	| "appendNode"
	| "appendChain"
	| "appendCheckpoint"
	| "appendCoverage"
	| "writePositions"
	| "deleteSources";

export interface GraphWriteMiddlewareContext {
	readonly operation: GraphWriteOperation;
	payload: unknown;
}

export interface GraphWriteMiddlewareResult {
	payload?: unknown;
	/** When true, host skips committing this write. */
	skip?: boolean;
}

export type GraphWriteMiddlewareFn = (
	ctx: GraphWriteMiddlewareContext,
	signal: AbortSignal,
) => void | GraphWriteMiddlewareResult | Promise<void | GraphWriteMiddlewareResult>;

export type PluginLifecycleEvent =
	| { type: "app-boot" }
	| { type: "shutdown" }
	| { type: "chat-created"; chatId: string; kind: ChatKind }
	| { type: "turn-settled"; chatId: string; kind: ChatKind; messageCount: number }
	| { type: "graph-changed"; operation?: GraphWriteOperation };

export interface WarrantHookContext {
	readonly chatId: string;
	readonly toolName: string;
	readonly payload: unknown;
}

export interface WarrantHookResult {
	/** Whether this plugin attests epistemic warrant for the evaluated event. */
	warranted?: boolean;
	reason?: string;
}

export type WarrantHookFn = (
	ctx: WarrantHookContext,
	signal: AbortSignal,
) => void | WarrantHookResult | Promise<void | WarrantHookResult>;

export interface PluginMiddlewareWarning {
	pluginId: string;
	hook: "prompt" | "turn-before" | "turn-after" | "graph-write" | "warrant" | "lifecycle";
	middlewareId: string;
	reason: "error" | "timeout" | "invalid-result";
	message: string;
	timestamp: string;
}

// ─── Typed RPC & Streaming Transport ─────────────────────────────────────────

export interface PluginRpcCallContext {
	readonly pluginId: string;
	readonly signal: AbortSignal;
}

export interface PluginRpcDefinition<I extends TSchema = TSchema, O = unknown> {
	name: string;
	/** Optional TypeBox schema validated by the host before invoking handler. */
	inputSchema?: I;
	handler(input: unknown, ctx: PluginRpcCallContext): O | Promise<O>;
}

export interface PluginStreamChunk {
	/** Optional SSE event name (defaults to "chunk"). */
	event?: string;
	data: unknown;
	id?: string;
}

export interface PluginStreamRpcDefinition<I extends TSchema = TSchema> {
	name: string;
	/** Optional TypeBox schema validated by the host before opening stream. */
	inputSchema?: I;
	stream(input: unknown, ctx: PluginRpcCallContext): AsyncIterable<PluginStreamChunk>;
}

// ─── Namespaced Config, Legacy Storage Migration & Event Bus ─────────────────

export interface PluginConfigStore {
	get<T extends Record<string, unknown> = Record<string, unknown>>(): T;
	set<T extends Record<string, unknown> = Record<string, unknown>>(next: T): void;
	patch<T extends Record<string, unknown> = Record<string, unknown>>(partial: Partial<T>): T;
}

export interface PluginLegacyMigrationRequest {
	/** Relative path under the app's data directory (e.g. "anki", "mistakes", "readings"). */
	legacyRelativePath: string;
	/** Target subdirectory inside this plugin's dataDirectory (defaults to "legacy"). */
	targetSubdir?: string;
	/** Stable marker name ensuring one-time idempotency (defaults to legacyRelativePath). */
	markerName?: string;
}

export interface PluginLegacyMigrationResult {
	status: "migrated" | "already-migrated" | "missing-legacy";
	sourcePath: string;
	targetPath: string;
	filesCopied: number;
}

export interface PluginEventBus {
	publish(topic: string, data?: unknown): void;
	subscribe(topic: string, listener: (payload: { pluginId: string; topic: string; data?: unknown }) => void | Promise<void>): () => void;
}

/** Capability-gated graph write service (requires "graph:write"). */
export interface PluginGraphWriteService {
	appendNode(node: GraphNode): Promise<boolean>;
	appendChain(chain: GraphChain): Promise<boolean>;
	appendCheckpoint(checkpoint: SessionCheckpoint): Promise<boolean>;
	appendCoverage(entry: CoverageEntry): Promise<boolean>;
	writePositions(positions: Record<string, Position>): Promise<boolean>;
	deleteSources(ids: readonly string[]): Promise<number>;
}

/** Loopback-only HTTP client (requires "network:local"). */
export interface PluginLocalNetworkService {
	fetchLocal(url: string, init?: RequestInit): Promise<Response>;
}

/** Scoped external vault filesystem access (requires "fs:vault"). */
export interface PluginVaultFsService {
	readFile(vaultRoot: string, relativePath: string): Promise<string>;
	writeFile(vaultRoot: string, relativePath: string, content: string): Promise<void>;
	deleteFile(vaultRoot: string, relativePath: string): Promise<boolean>;
	listDir(vaultRoot: string, relativeDir?: string): Promise<string[]>;
}

/** Warrant-gate hook registration (requires "warrant:hook"). */
export interface PluginWarrantService {
	registerHook(options: PluginMiddlewareOptions, fn: WarrantHookFn): () => void;
}

// ─── v2 Backend & Frontend Contexts ──────────────────────────────────────────

export interface PluginBackendContextV2 extends Omit<PluginBackendContext, "manifest"> {
	readonly apiVersion: 2;
	readonly manifest: PluginManifestV2;
	/** Runtime capabilities currently granted to this activation. */
	readonly capabilities: ReadonlySet<PluginCapability>;
	/** Namespaced JSON config stored inside this plugin's dataDirectory. */
	readonly config: PluginConfigStore;
	/** Host-managed storage helpers (migration requires "storage:migrate"). */
	readonly storage: {
		migrateLegacy(request: PluginLegacyMigrationRequest): Promise<PluginLegacyMigrationResult>;
	};
	/** Typed RPC & streaming registrations over /api/plugins/[id]/call and /stream. */
	readonly rpc: {
		register<I extends TSchema = TSchema, O = unknown>(definition: PluginRpcDefinition<I, O>): () => void;
		registerStream<I extends TSchema = TSchema>(definition: PluginStreamRpcDefinition<I>): () => void;
	};
	/** Full middleware pipeline (requires corresponding middleware:* capability). */
	readonly middleware: {
		onPrompt(options: PluginMiddlewareOptions, fn: PromptMiddlewareFn): () => void;
		onTurnBefore(options: PluginMiddlewareOptions, fn: TurnBeforeMiddlewareFn): () => void;
		onTurnAfter(options: PluginMiddlewareOptions, fn: TurnAfterMiddlewareFn): () => void;
		onGraphWrite(options: PluginMiddlewareOptions, fn: GraphWriteMiddlewareFn): () => void;
	};
	/** Core lifecycle hooks. */
	readonly lifecycle: {
		onAppBoot(listener: () => void | Promise<void>): () => void;
		onShutdown(listener: () => void | Promise<void>): () => void;
		onChatCreated(listener: (event: { chatId: string; kind: ChatKind }) => void | Promise<void>): () => void;
		onTurnSettled(listener: (event: { chatId: string; kind: ChatKind; messageCount: number }) => void | Promise<void>): () => void;
		onGraphChanged(listener: (event: { operation?: GraphWriteOperation }) => void | Promise<void>): () => void;
	};
	/** Scoped cross-plugin / host typed event bus. */
	readonly bus: PluginEventBus;
	/** Capability-gated graph write service (requires "graph:write"). */
	readonly graph: PluginGraphWriteService;
	/** Loopback-only HTTP client (requires "network:local"). */
	readonly network: PluginLocalNetworkService;
	/** Scoped external vault filesystem access (requires "fs:vault"). */
	readonly vault: PluginVaultFsService;
	/** Warrant-gate hook registration (requires "warrant:hook"). */
	readonly warrant: PluginWarrantService;
}

export interface PluginBackendModuleV2 {
	activate(context: PluginBackendContextV2): void | PluginCleanup | Promise<void | PluginCleanup>;
}

export interface PluginFrontendContextV2 extends Omit<PluginFrontendContext, "manifest"> {
	readonly apiVersion: 2;
	readonly manifest: PluginManifestV2;
	/** Invoke a streaming backend operation over /api/plugins/[id]/stream (SSE). */
	stream(operation: string, input?: unknown, options?: { signal?: AbortSignal }): AsyncIterable<PluginStreamChunk>;
}
