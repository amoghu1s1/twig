import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { PLUGIN_ID_PATTERN, parsePluginManifest } from "../core/plugins.ts";
import { validatePluginSchema } from "../core/plugin-validation.ts";
import { createPluginQuestionParameters, preparePluginQuestionType } from "../core/plugin-questions.ts";
import type { PluginQuestionVariant } from "../core/plugin-questions.ts";
import type { NativePluginQuestionDefinition } from "../agent/plugin-question-tools.ts";
import { preparePluginProblemType, createPluginProblemParameters, type NativePluginProblemDefinition } from "../core/plugin-problems.ts";
import type { NativePluginProblemContribution } from "../agent/plugin-problem-tools.ts";
import { isPluginCapability, type PluginAgentKind, type PluginBackendContext, type PluginBackendContextV2, type PluginBackendModule, type PluginBackendModuleV2, type PluginCapability, type PluginCleanup, type PluginFrontendContext, type PluginInfo, type PluginInference, type PluginInstructions, type PluginLearningData, type PluginManifest, type PluginMiddlewareWarning, type PluginNotification, type PluginStreamChunk, type PluginToolContext, type PluginTools } from "../core/plugins.ts";
import type { GraphStore } from "../core/ports.ts";
import { compareSemver, createCapabilityEnforcer, createContributionRegistry, createGraphWriteService, createHostEventBus, createLocalNetworkService, createMiddlewarePipeline, createPluginConfigStore, createVaultFsService, migrateLegacyPluginData, resolveCapabilityGrant, sanitizeCapabilityDecisions, validateRpcInput, type ContributionRegistry, type StoredCapabilityDecisions } from "./plugins/index.ts";
import type { PluginAgentService } from "../core/plugin-agents.ts";
import type { PluginWorkerService } from "../core/plugin-workers.ts";
import type { ServerEvent } from "../core/events.ts";
import { safePluginDataDirectory } from "../store/plugin-data-paths.ts";

/** Expected host/transport failure. Exceptions thrown by plugin handlers stay ordinary 500 errors. */
export class PluginHostError extends Error {
	constructor(public readonly status: number, message: string) {
		super(message); this.name = "PluginHostError";
		Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
	}
}
/** Works across Next module instances holding the same process-global host. */
export function isPluginHostError(error: unknown): error is { status: number; message: string } {
	if (!error || typeof error !== "object") return false;
	try {
		const value = error as Record<string | symbol, unknown>;
		return value[Symbol.for("learnharness.plugin-host-error")] === true &&
			typeof value.message === "string" && typeof value.status === "number" &&
			[400, 403, 404, 409, 413, 500, 503].includes(value.status);
	} catch { return false; }
}

export interface PluginHostDependencies {
	directory: string;
	/** App-owned flat built packages and a separate writable data root. */
	core?: { directory: string; dataDirectory: string; ids: readonly string[] };
	appVersion: string;
	createServices(info: { manifest: PluginManifest; directory: string; dataDirectory: string; signal: AbortSignal; cleanup: (fn: PluginCleanup) => void }): {
		learning: PluginLearningData; inference: PluginInference; agents: PluginAgentService; workers: PluginWorkerService;
		createBackgroundTool: PluginBackendContext["createBackgroundTool"];
	};
	/** One process-wide pure converter; no backend services are needed for uploads. */
	convertDocument?: (request: Request, signal: AbortSignal) => ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	onChange?: () => void;
	onNotification?: (notification: PluginNotification) => void;
	subscribeEvents?: (listener: (event: ServerEvent) => void) => () => void;
	/** Startup installation/recovery failures, including failures before a package directory exists. */
	installationErrors?: Record<string, string>;
	/** App data root directory for v2 one-time legacy storage migrations (defaults to parent of plugin directory). */
	dataRoot?: string;
	/** Optional graph store backing the v2 "graph:write" service. */
	graphStore?: GraphStore;
	/** Optional observer for fail-open v2 middleware warnings (errors/timeouts/invalid results). */
	onMiddlewareWarning?: (warning: PluginMiddlewareWarning) => void;
}
interface Instructions { agents: Set<PluginAgentKind>; text: string }
interface Tools { agents: Set<PluginAgentKind>; create: PluginTools["create"] }
type QuestionDefinition = NativePluginQuestionDefinition;
/** Frozen per-turn provenance, admitted atomically with ordinary package contributions. */
export interface PluginQuestionContribution {
	pluginId: string;
	definition: QuestionDefinition;
	variant: PluginQuestionVariant;
	signal: AbortSignal;
	requireActive(): void;
}
export type PluginQuestionResolution =
	| { status: "available"; definition: QuestionDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" }
	| { status: "unavailable" };
export type PluginProblemResolution =
	| { status: "available"; definition: NativePluginProblemDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" | "unavailable" };
export interface PluginAgentContributions { instructions: string[]; tools: AgentTool<any>[]; questionTypes?: PluginQuestionContribution[]; problemTypes?: NativePluginProblemContribution[] }
interface Activation {
	controller: AbortController;
	cleanups: PluginCleanup[];
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	contributions: ContributionRegistry;
	instructions: Set<Instructions>;
	tools: Set<Tools>;
	questions: Map<string, QuestionDefinition>;
	problems: Map<string, NativePluginProblemDefinition>;
	ready: boolean;
}
/** Stat-only record of one package file. Boot never reads file contents into
 *  memory (a large package is tens of MB of JS/WASM/fonts); consumers read or
 *  stream from `fullPath` on demand and re-verify size/mtimeMs first. */
interface PluginFileIndex { fullPath: string; size: number; mtimeMs: number }
interface Package {
	info: PluginInfo;
	rootDirectory: string;
	directory: string;
	files: Map<string, PluginFileIndex>;
	activation?: Activation;
	backend?: PluginBackendModule;
	restart?: string;
	blocked?: boolean;
	contributionWarning?: string;
}
interface State { version: 1; enabled: Record<string, boolean>; capabilityGrants?: Record<string, StoredCapabilityDecisions> }
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const exists = (p: string) => { try { fs.lstatSync(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; } };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const operationId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
// Common native provider subset: no punctuation, leading digit, or >64-char names.
const nativeToolName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const agentKinds: readonly PluginAgentKind[] = ["prober", "teacher", "practice"];
function targets(agents: PluginAgentKind[]): Set<PluginAgentKind> {
	if (!Array.isArray(agents) || !agents.length || !agents.every(agent => agentKinds.includes(agent))) throw new Error("Plugin contributions require explicit nonempty prober/teacher/practice targets");
	return new Set(agents);
}
const safeSegment = (p: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(p);

function readState(filename: string): State {
	if (!exists(filename)) return { version: 1, enabled: Object.create(null) };
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error("Unsafe plugins-state.json");
	const value: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ filename, "utf8"));
	if (!object(value) || value.version !== 1 || !object(value.enabled)) throw new Error("Invalid or unsupported plugins-state.json");
	const enabled: Record<string, boolean> = Object.create(null);
	for (const [id, flag] of Object.entries(value.enabled)) {
		if (!PLUGIN_ID_PATTERN.test(id) || typeof flag !== "boolean") throw new Error("Invalid plugins-state.json enabled entry");
		enabled[id] = flag;
	}
	let capabilityGrants: Record<string, StoredCapabilityDecisions> | undefined;
	if (value.capabilityGrants !== undefined) {
		if (!object(value.capabilityGrants)) throw new Error("Invalid plugins-state.json capabilityGrants");
		capabilityGrants = Object.create(null) as Record<string, StoredCapabilityDecisions>;
		for (const [id, rawDecisions] of Object.entries(value.capabilityGrants)) {
			if (!PLUGIN_ID_PATTERN.test(id)) continue;
			capabilityGrants[id] = sanitizeCapabilityDecisions(rawDecisions);
		}
	}
	return capabilityGrants ? { version: 1, enabled, capabilityGrants } : { version: 1, enabled };
}
function writeState(filename: string, state: State): void {
	const temp = `${filename}.${randomUUID()}.tmp`;
	try {
		const fd = fs.openSync(temp, "wx", 0o600);
		try { fs.writeFileSync(fd, JSON.stringify(state)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
		fs.renameSync(temp, filename);
	} finally { if (exists(temp)) fs.unlinkSync(temp); }
}
function regularFile(root: string, relative: string): string {
	const segments = relative.split("/");
	if (!segments.every(safeSegment)) throw new Error("Invalid plugin file path");
	let current = root;
	if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) throw new Error("Unsafe plugin directory");
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
	for (let i = 0; i < segments.length; i++) {
		current = path.join(current, segments[i]!);
		const stat = fs.lstatSync(current);
		if (stat.isSymbolicLink() || (i === segments.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw new Error("Symlinks and non-files are not plugin assets");
		const real = fs.realpathSync(/* turbopackIgnore: true */ current);
		if (!real.startsWith(realRoot + path.sep)) throw new Error("Plugin file escapes its package");
	}
	return current;
}
function pluginRoot(directory: string): void {
	const stat = fs.lstatSync(directory);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin directory");
}
function snapshot(rootDirectory: string, id: string, appVersion: string, origin: "core" | "community"): Package {
	pluginRoot(rootDirectory);
	const directory = origin === "core" ? rootDirectory : path.join(/* turbopackIgnore: true */ rootDirectory, "dist");
	if (!exists(directory)) throw new Error("Missing plugin build: expected dist/manifest.json. Build the plugin into dist/ or install a built package there.");
	pluginRoot(directory);
	const files = new Map<string, PluginFileIndex>();
	const manifestBytes = fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, "manifest.json"));
	const manifest = Object.freeze(parsePluginManifest(JSON.parse(manifestBytes.toString("utf8")), id, appVersion));
	function collect(relative: string): void {
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ directory, relative)).sort()) {
			if (!safeSegment(name) || (!relative && name === "data")) continue;
			const file = relative ? `${relative}/${name}` : name;
			const stat = fs.lstatSync(path.join(directory, file));
			if (stat.isSymbolicLink()) throw new Error(`Symlinks are not allowed in plugin package files: ${file}`);
			if (stat.isDirectory()) {
				if (file === "assets" || file.startsWith("assets/")) collect(file);
			} else if (stat.isFile()) {
				// Stat-only index: validate the path exactly as before (symlink /
				// escape refusal via regularFile), but keep no bytes in RAM.
				const fullPath = regularFile(directory, file);
				files.set(file, { fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
			} else throw new Error(`Invalid plugin file: ${file}`);
		}
	}
	collect("");
	for (const entry of [manifest.main, manifest.backend, manifest.styles]) if (entry && !files.has(entry)) throw new Error(`Missing plugin entry: ${entry}`);
	// Revision hashes path+size+mtimeMs only — no content reads at boot.
	// Accepted proxy: a same-size, same-mtimeMs content swap (or a copy that
	// preserves mtimes) would not change the revision; rebuilds restamp
	// mtimes. Asset reads re-verify size+mtimeMs against this index.
	const hash = createHash("sha256");
	for (const [file, entry] of files) hash.update(`${file.length}:${file}:${entry.size}:${entry.mtimeMs}:`);
	return { rootDirectory, directory, files, info: { id, origin, manifest, enabled: false, status: "disabled", revision: hash.digest("hex") } };
}
const mimeTypes: Record<string, string> = {
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

/** Injectable, trusted-local-code host. Importing this module does no IO. */
export function createPluginHost(deps: PluginHostDependencies) {
	// Installed packages/state are runtime inputs, not build-time dependencies.
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const dataRoot = path.resolve(/* turbopackIgnore: true */ deps.dataRoot ?? path.join(directory, ".."));
	const stateFile = path.resolve(/* turbopackIgnore: true */ directory, "..", "plugins-state.json");
	const middleware = createMiddlewarePipeline({ onWarning: deps.onMiddlewareWarning });
	const bus = createHostEventBus();
	const core = deps.core ? { ...deps.core, ids: Object.freeze([...deps.core.ids]) } : undefined;
	const coreIds = new Set(core?.ids ?? []);
	if (core && (coreIds.size !== core.ids.length || core.ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)))) throw new Error("Invalid core plugin catalog");
	if (core) {
		const code = path.resolve(/* turbopackIgnore: true */ core.directory);
		const data = path.resolve(/* turbopackIgnore: true */ core.dataDirectory);
		const relative = path.relative(code, data);
		if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) throw new Error("Core plugin data must be outside app-owned code");
	}
	const coreData = core ? { directory: core.dataDirectory, ids: core.ids } : undefined;
	let conflicts: { id: string; error: string }[] = [];
	const packages = new Map<string, Package>();
	const questionControllers = new WeakMap<QuestionDefinition, AbortController>();
	const problemControllers = new WeakMap<NativePluginProblemDefinition, AbortController>();
	let initialized = false, disposed = false;
	let serial: Promise<unknown> = Promise.resolve();
	let disposing: Promise<void> | undefined;
	const assertOpen = () => { if (disposed) throw new PluginHostError(503, "Plugin host is disposed"); };
	const change = () => { if (disposed) return; try { deps.onChange?.(); } catch { /* Observers do not own host lifecycle. */ } };
	const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = serial.then(fn); serial = result.catch(() => {}); return result;
	};
	const get = (id: string) => { const pkg = packages.get(id); if (!pkg) throw new PluginHostError(404, `Unknown plugin: ${id}`); return pkg; };
	const live = (pkg: Package, activation: Activation) => !disposed && pkg.activation === activation && !activation.controller.signal.aborted;

	async function deactivate(pkg: Package): Promise<string[]> {
		const activation = pkg.activation;
		if (!activation) return [];
		pkg.activation = undefined; // Invalidate callbacks BEFORE abort listeners and cleanup run.
		activation.ready = false;
		activation.handlers.clear();
		activation.contributions.clear();
		middleware.unregisterPlugin(pkg.info.id);
		bus.unregisterPlugin(pkg.info.id);
		activation.instructions.clear();
		activation.tools.clear();
		activation.questions.clear();
		activation.problems.clear();
		activation.controller.abort();
		const failures: string[] = [];
		for (const cleanup of activation.cleanups.splice(0).reverse()) {
			try { await cleanup(); } catch (e) { failures.push(errorText(e)); }
		}
		return failures;
	}
	async function activate(pkg: Package): Promise<void> {
		assertOpen();
		if (!pkg.info.manifest || pkg.blocked || pkg.restart) {
			pkg.info.status = "error";
			return;
		}
		const manifest = pkg.info.manifest;
		const activation: Activation = { controller: new AbortController(), cleanups: [], handlers: new Map(), contributions: createContributionRegistry(), instructions: new Set(), tools: new Set(), questions: new Map(), problems: new Map(), ready: false };
		pkg.activation = activation;
		const requireLive = () => { if (!live(pkg, activation)) throw new Error("Plugin activation is no longer active"); };
		const cleanup = (fn: PluginCleanup) => {
			if (typeof fn !== "function") throw new Error("Plugin cleanup must be a function");
			if (live(pkg, activation)) activation.cleanups.push(fn);
			else { try { Promise.resolve(fn()).catch(() => {}); } catch { /* Late cleanup still gets a chance to release resources. */ } }
		};
		try {
			if (manifest.backend) {
				pluginRoot(pkg.rootDirectory);
				const dataDirectory = safePluginDataDirectory(directory, manifest.id, coreData, true)!;
				const services = deps.createServices({ manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup });
				cleanup(() => services.agents.dispose());
				cleanup(() => services.workers.dispose());
				const baseLearning: PluginLearningData = manifest.apiVersion === 2 ? services.learning : (() => {
					const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(services.learning);
					delete descriptors.listReadings;
					delete descriptors.getReading;
					delete descriptors.listMistakes;
					return Object.create(Object.getPrototypeOf(services.learning), descriptors) as PluginLearningData;
				})();
				const ctx: PluginBackendContext = {
					manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup, ...services,
					learning: baseLearning,
					createBackgroundTool(context, definition) { requireLive(); return services.createBackgroundTool(context, definition); },
					registerInstructions(contribution: PluginInstructions) {
						requireLive();
						const agents = targets(contribution?.agents);
						if (typeof contribution.text !== "string" || !contribution.text.trim()) throw new Error("Plugin instructions must contain nonempty text");
						const registered = { agents, text: contribution.text };
						activation.instructions.add(registered);
						return () => { activation.instructions.delete(registered); };
					},
					registerTools(contribution: PluginTools) {
						requireLive();
						const agents = targets(contribution?.agents);
						if (typeof contribution.create !== "function") throw new Error("Plugin tools require a native tool factory");
						const registered = { agents, create: contribution.create.bind(contribution) };
						activation.tools.add(registered);
						return () => { activation.tools.delete(registered); };
					},
					registerQuestionType(definition) {
						requireLive();
						const registered = preparePluginQuestionType(definition);
						if (activation.questions.has(registered.id)) throw new Error(`Duplicate plugin question type: ${registered.id}`);
						const controller = new AbortController();
						questionControllers.set(registered, controller);
						activation.questions.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.questions.get(registered.id) !== registered) return;
							activation.questions.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					registerProblemType(definition) {
						requireLive();
						const registered = preparePluginProblemType(definition);
						if (activation.problems.has(registered.id)) throw new Error(`Duplicate plugin problem type: ${registered.id}`);
						const controller = new AbortController();
						problemControllers.set(registered, controller);
						activation.problems.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.problems.get(registered.id) !== registered) return;
							activation.problems.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					handle(name, handler) {
						requireLive();
						if (!operationId.test(name) || typeof handler !== "function") throw new Error("Invalid plugin operation id or handler");
						if (activation.handlers.has(name)) throw new Error(`Duplicate plugin operation: ${name}`);
						// Unique token prevents a stale unregister from deleting a replacement.
						const registered = (input: unknown) => handler(input);
						activation.handlers.set(name, registered);
						return () => { if (activation.handlers.get(name) === registered) activation.handlers.delete(name); };
					},
					events: {
						on(listener) {
							requireLive();
							if (typeof listener !== "function") throw new Error("Invalid plugin event listener");
							let subscribed = true;
							const unsubscribe = deps.subscribeEvents?.(event => {
								if (!subscribed || !live(pkg, activation)) return;
								try { Promise.resolve(listener(event)).catch(() => {}); } catch { /* Isolate plugin listeners. */ }
							});
							const off = () => { if (subscribed) { subscribed = false; unsubscribe?.(); } };
							cleanup(off); return off;
						},
						emit(topic, data) {
							if (!live(pkg, activation)) return;
							if (!operationId.test(topic)) throw new Error("Invalid plugin notification topic");
							try { deps.onNotification?.({ pluginId: manifest.id, topic, data }); } catch { /* Isolate observers. */ }
						},
					},
				};
				if (!pkg.backend) {
					const entry = regularFile(pkg.directory, manifest.backend);
					// This absolute runtime path is deliberately NOT an import/require in
					// Next's module graph. Ship scripts/plugin-loader.cjs alongside app.
					const sidecar = path.join(process.cwd(), "scripts", "plugin-loader.cjs");
					const nativeRequire = createRequire(sidecar);
					const loader = nativeRequire(sidecar) as { load(filename: string): PluginBackendModule };
					pkg.backend = loader.load(entry);
					if (!pkg.backend || typeof pkg.backend.activate !== "function") throw new Error("Plugin backend must export activate(context)");
				}
				if (manifest.apiVersion === 2) {
					if (manifest.dependencies) {
						for (const [depId, minVersion] of Object.entries(manifest.dependencies)) {
							const dep = packages.get(depId);
							if (!dep || !dep.info.manifest || !dep.info.enabled || dep.info.status !== "active") {
								throw new Error(`Missing or inactive plugin dependency: ${depId} (>= ${minVersion})`);
							}
							if (compareSemver(dep.info.manifest.version, minVersion) < 0) {
								throw new Error(`Plugin dependency ${depId} version ${dep.info.manifest.version} is below required ${minVersion}`);
							}
						}
					}
					const state = readState(stateFile);
					const grant = resolveCapabilityGrant(manifest, pkg.info.origin, state.capabilityGrants?.[manifest.id])!;
					pkg.info.capabilities = grant;
					const enforcer = createCapabilityEnforcer(manifest.id, manifest.capabilities ?? [], new Set(grant.granted));
					const gatedLearning: PluginLearningData = {
						get directory() { enforcer.assert("learning:read"); return services.learning.directory; },
						listSessions() { enforcer.assert("learning:read"); return services.learning.listSessions(); },
						getSession(id) { enforcer.assert("learning:read"); return services.learning.getSession(id); },
						listReadings() { enforcer.assert("learning:read"); return services.learning.listReadings(); },
						getReading(id) { enforcer.assert("learning:read"); return services.learning.getReading(id); },
						listMistakes(filter) { enforcer.assert("learning:read"); return services.learning.listMistakes(filter); },
						graph() { enforcer.assert("learning:read"); return services.learning.graph(); },
						readGraphFile(name) { enforcer.assert("learning:read"); return services.learning.readGraphFile(name); },
					};
					const gatedInference: PluginInference = {
						catalog() { enforcer.assert("inference"); return services.inference.catalog(); },
						stream(req) { enforcer.assert("inference"); return services.inference.stream(req); },
						complete(req) { enforcer.assert("inference"); return services.inference.complete(req); },
					};
					const configFilename = manifest.settingsNamespace ? `${manifest.settingsNamespace}.config.json` : "config.json";
					const config = createPluginConfigStore(dataDirectory, configFilename);
					const pluginBus = bus.scopeForPlugin(manifest.id, activation.controller.signal);
					const ctxV2: PluginBackendContextV2 = {
						...ctx,
						apiVersion: 2,
						manifest,
						learning: gatedLearning,
						inference: gatedInference,
						capabilities: enforcer.granted,
						config,
						storage: {
							async migrateLegacy(request) {
								requireLive();
								enforcer.assert("storage:migrate");
								return migrateLegacyPluginData(dataRoot, dataDirectory, request);
							},
						},
						rpc: {
							register(definition) {
								requireLive();
								return activation.contributions.registerRpc(definition);
							},
							registerStream(definition) {
								requireLive();
								enforcer.assert("rpc:stream");
								return activation.contributions.registerStream(definition);
							},
						},
						middleware: {
							onPrompt(options, fn) {
								requireLive();
								enforcer.assert("middleware:prompt");
								return middleware.registerPrompt(manifest.id, options, fn, activation.controller.signal);
							},
							onTurnBefore(options, fn) {
								requireLive();
								enforcer.assert("middleware:turn");
								return middleware.registerTurnBefore(manifest.id, options, fn, activation.controller.signal);
							},
							onTurnAfter(options, fn) {
								requireLive();
								enforcer.assert("middleware:turn");
								return middleware.registerTurnAfter(manifest.id, options, fn, activation.controller.signal);
							},
							onGraphWrite(options, fn) {
								requireLive();
								enforcer.assert("middleware:graph");
								return middleware.registerGraphWrite(manifest.id, options, fn, activation.controller.signal);
							},
						},
						lifecycle: {
							onAppBoot(listener) { requireLive(); return middleware.registerLifecycle(manifest.id, "app-boot", () => listener(), activation.controller.signal); },
							onShutdown(listener) { requireLive(); return middleware.registerLifecycle(manifest.id, "shutdown", () => listener(), activation.controller.signal); },
							onChatCreated(listener) { requireLive(); return middleware.registerLifecycle(manifest.id, "chat-created", (ev) => ev.type === "chat-created" ? listener({ chatId: ev.chatId, kind: ev.kind }) : undefined, activation.controller.signal); },
							onTurnSettled(listener) { requireLive(); return middleware.registerLifecycle(manifest.id, "turn-settled", (ev) => ev.type === "turn-settled" ? listener({ chatId: ev.chatId, kind: ev.kind, messageCount: ev.messageCount }) : undefined, activation.controller.signal); },
							onGraphChanged(listener) { requireLive(); return middleware.registerLifecycle(manifest.id, "graph-changed", (ev) => ev.type === "graph-changed" ? listener({ operation: ev.operation }) : undefined, activation.controller.signal); },
						},
						bus: pluginBus,
						graph: createGraphWriteService(enforcer, deps.graphStore, middleware),
						network: createLocalNetworkService(enforcer, activation.controller.signal),
						vault: createVaultFsService(enforcer),
						warrant: {
							registerHook(options, fn) {
								requireLive();
								enforcer.assert("warrant:hook");
								return middleware.registerWarrant(manifest.id, options, fn, activation.controller.signal);
							},
						},
					};
					const returned = await (pkg.backend as unknown as PluginBackendModuleV2).activate(ctxV2);
					if (returned !== undefined) cleanup(returned);
				} else {
					const returned = await pkg.backend.activate(ctx);
					if (returned !== undefined) cleanup(returned);
				}
			}
			if (!live(pkg, activation)) { await deactivate(pkg); pkg.info.status = "disabled"; return; }
			activation.ready = true;
			pkg.info.status = "active";
			delete pkg.contributionWarning;
			delete pkg.info.error;
		} catch (e) {
			const failures = await deactivate(pkg);
			pkg.info.status = "error";
			pkg.info.error = [errorText(e), ...failures.map(f => `Cleanup: ${f}`)].join("; ");
		}
	}

	async function discover(state: State): Promise<void> {
		const installationErrors = deps.installationErrors ?? {};
		const failed = (id: string) => Object.hasOwn(installationErrors, id);
		const communityIds = fs.readdirSync(/* turbopackIgnore: true */ directory).filter(id => {
			const stat = fs.lstatSync(path.join(/* turbopackIgnore: true */ directory, id));
			return stat.isDirectory() || stat.isSymbolicLink();
		});
		conflicts = communityIds.filter(id => coreIds.has(id)).sort().map(id => ({ id, error: `Community package ${id} was skipped: this ID is reserved for a Core plugin. Its files were not changed.` }));
		const ids = new Set([...communityIds.filter(id => !coreIds.has(id)), ...coreIds, ...Object.keys(installationErrors)]);
		for (const id of [...ids].sort()) {
			const origin = coreIds.has(id) ? "core" : "community";
			const root = path.join(/* turbopackIgnore: true */ origin === "core" ? core!.directory : directory, id);
			let candidate: Package;
			try {
				if (failed(id)) throw new Error(`Plugin startup failed: ${installationErrors[id]}`);
				if (origin === "core") pluginRoot(core!.directory);
				candidate = snapshot(root, id, deps.appVersion, origin);
			} catch (e) {
				candidate = { rootDirectory: root, directory: origin === "core" ? root : path.join(/* turbopackIgnore: true */ root, "dist"), files: new Map(), info: { id, origin, enabled: false, status: "error", error: errorText(e), revision: "" }, blocked: true };
			}
			const current = packages.get(id);
			// An unbuilt/invalid package has never admitted executable code. Its
			// first valid build is ordinary discovery, not a code reload.
			if (current && !(current.blocked && !current.info.manifest)) {
				if (failed(id)) {
					await deactivate(current); current.blocked = true; current.info.status = "error";
					current.info.error = candidate.info.error;
				} else if (candidate.info.revision !== current.info.revision || candidate.info.error !== undefined) {
					current.restart = `Restart required: plugin package changed${candidate.info.error ? ` (${candidate.info.error})` : ""}`;
					current.info.error = [current.restart, current.contributionWarning].filter(Boolean).join("; ");
				}
				continue;
			}
			candidate.info.enabled = state.enabled[id] === true;
			if (candidate.info.manifest) {
				const grant = resolveCapabilityGrant(candidate.info.manifest, candidate.info.origin, state.capabilityGrants?.[id]);
				if (grant) candidate.info.capabilities = grant;
			}
			packages.set(id, candidate);
			if (candidate.info.enabled && !candidate.blocked) await activate(candidate);
		}
		for (const [id, pkg] of packages) if (!ids.has(id)) {
			pkg.restart = "Restart required: plugin package removed";
			pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
		}
	}
	async function initializeInternal(): Promise<void> {
		assertOpen();
		if (initialized) return;
		const state = readState(stateFile); // Never hide corrupt/future state or execute code first.
		fs.mkdirSync(directory, { recursive: true });
		if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw new Error("Unsafe plugins directory");
		await discover(state);
		initialized = true;
		await middleware.emitLifecycle({ type: "app-boot" });
		change();
	}

	/** One synchronous per-turn snapshot. Failed packages contribute nothing, not even instructions. */
	function agentContributions(context: PluginToolContext, reservedToolNames: readonly string[]): PluginAgentContributions {
		assertOpen();
		if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
		if (!context || typeof context.chatId !== "string" || !context.chatId.trim() || !agentKinds.includes(context.agent)) throw new PluginHostError(400, "Invalid plugin tool context");
		const turn = Object.freeze({ chatId: context.chatId, agent: context.agent });
		const names = new Set(reservedToolNames);
		const result: PluginAgentContributions = { instructions: [], tools: [] };
		// Capture ALL registration lists before any factory can change registrations.
		const contributions = [...packages.keys()].sort().flatMap(id => {
			const pkg = packages.get(id)!, activation = pkg.activation;
			return pkg.info.enabled && activation?.ready && live(pkg, activation)
				? [{ pkg, activation, instructions: [...activation.instructions], factories: [...activation.tools], questions: [...activation.questions.values()], problems: [...activation.problems.values()] }]
				: [];
		});
		for (const { pkg, activation, instructions, factories, questions, problems } of contributions) {
			try {
				const texts = instructions.filter(item => item.agents.has(turn.agent)).map(item => item.text);
				const tools: AgentTool<any>[] = [];
				const packageNames = new Set<string>();
				for (const factory of factories.filter(item => item.agents.has(turn.agent))) {
					if (!live(pkg, activation)) break;
					const created: unknown = factory.create(turn);
					if (!Array.isArray(created)) {
						// A contract-violating async factory must not leak an unhandled rejection.
						if (created && typeof (created as { then?: unknown }).then === "function") void Promise.resolve(created).catch(() => {});
						throw new Error("Plugin tool factory must synchronously return a native tool array");
					}
					for (const tool of created as AgentTool<any>[]) {
						if (!tool || typeof tool.name !== "string" || !nativeToolName.test(tool.name)) throw new Error("Invalid native plugin tool name (letter/underscore first, letters/digits/_/-, max 64 characters)");
						if (names.has(tool.name) || packageNames.has(tool.name)) throw new Error(`Plugin tool name collision: ${tool.name}`);
						if (typeof tool.execute !== "function" || typeof tool.label !== "string" || typeof tool.description !== "string" ||
							(tool.prepareArguments !== undefined && typeof tool.prepareArguments !== "function") ||
							(tool.executionMode !== undefined && tool.executionMode !== "parallel" && tool.executionMode !== "sequential") ||
							(tool.replay !== undefined && tool.replay !== "safe" && tool.replay !== "never")) throw new Error(`Invalid native plugin tool definition: ${tool.name}`);
						try {
							validatePluginSchema(tool.parameters);
							if (tool.outputSchema !== undefined) validatePluginSchema(tool.outputSchema);
						} catch (error) { throw new Error(`Invalid native plugin tool schema (${tool.name}): ${errorText(error)}`); }
						packageNames.add(tool.name);
						const execute = tool.execute, prepare = tool.prepareArguments;
						const requireActive = () => { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); };
						tools.push({
							...tool,
							...(prepare ? { prepareArguments: args => { requireActive(); return prepare.call(tool, args); } } : {}),
							async execute(toolCallId, input, signal, onUpdate) {
								requireActive();
								const combined = signal ? AbortSignal.any([signal, activation.controller.signal]) : activation.controller.signal;
								combined.throwIfAborted();
								const output = await execute.call(tool, toolCallId, input, combined, onUpdate ? update => {
									if (live(pkg, activation) && !combined.aborted) onUpdate(update);
								} : undefined);
								combined.throwIfAborted();
								return output;
							},
						});
					}
				}
				const questionTypes: PluginQuestionContribution[] = [];
				const variant = turn.agent === "prober" ? "probe" : turn.agent === "teacher" ? "teach" : undefined;
				if (variant) for (const definition of questions) {
					const tool = definition[variant];
					if (!tool) continue;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginQuestionParameters(definition, variant));
					packageNames.add(tool.toolName);
					questionTypes.push(Object.freeze({
						pluginId: pkg.info.id, definition, variant, signal: activation.controller.signal,
						requireActive() { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); },
					}));
				}
				const problemTypes: NativePluginProblemContribution[] = [];
				if (turn.agent === "practice") for (const definition of problems) {
					const tool = definition.tool;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginProblemParameters(definition));
					packageNames.add(tool.toolName);
					problemTypes.push(Object.freeze({ pluginId: pkg.info.id, definition,
						signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
						requireActive() {
							if (!live(pkg, activation) || activation.problems.get(definition.id) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
						} }));
				}
				if (!live(pkg, activation)) continue;
				for (const name of packageNames) names.add(name);
				result.instructions.push(...texts);
				result.tools.push(...tools);
				if (questionTypes.length) (result.questionTypes ??= []).push(...questionTypes);
				if (problemTypes.length) (result.problemTypes ??= []).push(...problemTypes);
				if (pkg.contributionWarning !== undefined) {
					delete pkg.contributionWarning;
					if (pkg.restart) pkg.info.error = pkg.restart;
					else delete pkg.info.error;
					change(); // The current loadout recovered; independent package diagnostics remain.
				}
			} catch (e) {
				if (!live(pkg, activation)) continue;
				const warning = `Agent contributions (${turn.agent}): ${errorText(e)}`;
				if (pkg.contributionWarning !== warning) {
					pkg.contributionWarning = warning;
					pkg.info.error = [pkg.restart, warning].filter(Boolean).join("; ");
					change(); // Activation stays active: views, assets and operations remain usable.
				}
			}
		}
		return result;
	}

	/** All asset guards, then a stat re-verification against the boot index:
	 *  supplies the fail-closed half of the old in-RAM snapshot — a file whose
	 *  size/mtime drifted from its indexed revision is refused (restart
	 *  required, exactly like a changed backend) instead of silently serving
	 *  a different revision's bytes than the running code. */
	function resolveAsset(id: string, segments: string[]): { fullPath: string; contentType: string; size: number } {
		assertOpen();
		const pkg = get(id), manifest = pkg.info.manifest;
		if (!pkg.info.enabled || pkg.info.status !== "active" || !manifest || pkg.blocked) throw new PluginHostError(409, "Plugin assets are disabled or unavailable");
		if (!segments.length || !segments.every(safeSegment)) throw new PluginHostError(400, "Invalid plugin asset path");
		const file = segments.join("/");
		if (!(segments.length === 1 && (file === manifest.main || file === manifest.styles)) && !(segments.length > 1 && segments[0] === "assets")) throw new PluginHostError(404, "Plugin asset is not allowlisted");
		if (segments.some(s => s === "data") || file === manifest.backend) throw new PluginHostError(404, "Private plugin file");
		let fullPath: string;
		try {
			if (pkg.info.origin === "core") pluginRoot(core!.directory);
			pluginRoot(pkg.rootDirectory);
			fullPath = regularFile(pkg.directory, file);
		} catch { throw new PluginHostError(404, "Unknown or unsafe plugin asset"); }
		const entry = pkg.files.get(file);
		if (!entry) throw new PluginHostError(404, "Unknown plugin asset");
		let stat: fs.Stats;
		try { stat = fs.lstatSync(/* turbopackIgnore: true */ fullPath); } catch { throw new PluginHostError(404, "Unknown plugin asset"); }
		if (stat.size !== entry.size || stat.mtimeMs !== entry.mtimeMs) throw new PluginHostError(409, "Plugin asset changed on disk; restart required");
		return { fullPath, contentType: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream", size: entry.size };
	}

	return {
		initialize: () => enqueue(initializeInternal),
		agentContributions,
		resolveQuestionType(pluginId: string, typeId: string, contractVersion: number): PluginQuestionResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.questions.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, questionControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.questions.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		resolveProblemType(pluginId: string, typeId: string, contractVersion: number): PluginProblemResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.problems.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.problems.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		conflicts(): { id: string; error: string }[] { assertOpen(); return conflicts.map(value => ({ ...value })); },
		list(): PluginInfo[] {
			assertOpen();
			return [...packages.values()].map(({ info }) => ({ ...info, ...(info.manifest ? { manifest: { ...info.manifest } } : {}) })).sort((a, b) => a.id.localeCompare(b.id));
		},
		setEnabled(id: string, enabled: boolean): Promise<void> {
			// Let a cooperative in-flight activation finish so queued teardown cannot deadlock.
			if (!enabled) {
				const activation = packages.get(id)?.activation;
				if (activation && !activation.ready) activation.controller.abort();
			}
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (!PLUGIN_ID_PATTERN.test(id) || typeof enabled !== "boolean") throw new PluginHostError(400, "Invalid plugin enable request");
				const pkg = get(id);
				const state = readState(stateFile); // Recheck before overwriting externally changed state.
				state.enabled[id] = enabled; writeState(stateFile, state);
				if (enabled && pkg.activation?.ready) return;
				pkg.info.enabled = enabled;
				if (!enabled) {
					delete pkg.contributionWarning;
					const failures = await deactivate(pkg);
					pkg.info.status = failures.length || pkg.blocked ? "error" : "disabled";
					pkg.info.error = failures.length ? `Cleanup: ${failures.join("; ")}` : pkg.restart ?? (pkg.blocked ? pkg.info.error : undefined);
				} else {
					// Discover edits BEFORE first native evaluation or reactivation.
					await discover(state);
					await activate(pkg);
				}
				change();
			});
		},
		refresh: () => enqueue(async () => { assertOpen(); await initializeInternal(); await discover(readState(stateFile)); change(); }),
		middleware,
		bus,
		updateCapabilities(id: string, update: { grant?: PluginCapability[]; revoke?: PluginCapability[] }): Promise<void> {
			return enqueue(async () => {
				assertOpen(); await initializeInternal();
				if (!PLUGIN_ID_PATTERN.test(id)) throw new PluginHostError(400, "Invalid plugin id");
				const pkg = get(id);
				if (!pkg.info.manifest || pkg.info.manifest.apiVersion !== 2) throw new PluginHostError(400, "Capabilities apply to apiVersion 2 plugins only");
				if (pkg.info.origin === "core") throw new PluginHostError(400, "Core plugin capabilities are auto-granted");
				const grantList = (update.grant ?? []).filter(isPluginCapability);
				const revokeList = (update.revoke ?? []).filter(isPluginCapability);
				const state = readState(stateFile);
				state.capabilityGrants ??= Object.create(null) as Record<string, StoredCapabilityDecisions>;
				const existing = sanitizeCapabilityDecisions(state.capabilityGrants[id]);
				const granted = new Set<PluginCapability>(existing.granted);
				const denied = new Set<PluginCapability>(existing.denied);
				for (const cap of grantList) { granted.add(cap); denied.delete(cap); }
				for (const cap of revokeList) { granted.delete(cap); denied.add(cap); }
				state.capabilityGrants[id] = { granted: [...granted], denied: [...denied] };
				writeState(stateFile, state);
				pkg.info.capabilities = resolveCapabilityGrant(pkg.info.manifest, pkg.info.origin, state.capabilityGrants[id]);
				if (pkg.info.enabled && !pkg.blocked && !pkg.restart) {
					await deactivate(pkg);
					await activate(pkg);
				}
				change();
			});
		},
		async call(id: string, operation: string, input?: unknown): Promise<unknown> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			if (!operationId.test(operation)) throw new PluginHostError(400, "Invalid plugin operation id");
			const rpcEntry = activation.contributions.getRpc(operation);
			if (rpcEntry) {
				try { validateRpcInput(operation, rpcEntry.inputSchema, input, rpcEntry.validator); }
				catch (err) { throw new PluginHostError(400, errorText(err)); }
				return rpcEntry.handler(input, { pluginId: id, signal: activation.controller.signal });
			}
			const handler = activation.handlers.get(operation);
			if (!handler) throw new PluginHostError(404, `Unknown plugin operation: ${operation}`);
			return handler(input);
		},
		async *stream(id: string, operation: string, input?: unknown, callerSignal?: AbortSignal): AsyncIterable<PluginStreamChunk> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			if (!operationId.test(operation)) throw new PluginHostError(400, "Invalid plugin operation id");
			const streamEntry = activation.contributions.getStream(operation);
			if (!streamEntry) throw new PluginHostError(404, `Unknown plugin stream operation: ${operation}`);
			try { validateRpcInput(operation, streamEntry.inputSchema, input, streamEntry.validator); }
			catch (err) { throw new PluginHostError(400, errorText(err)); }
			const combined = callerSignal ? AbortSignal.any([activation.controller.signal, callerSignal]) : activation.controller.signal;
			for await (const chunk of streamEntry.stream(input, { pluginId: id, signal: combined })) {
				if (combined.aborted || !live(pkg, activation)) break;
				yield chunk;
			}
		},
		async convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const requireCurrent = () => {
				assertOpen();
				if (!pkg.info.enabled || !activation.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
				if (request.signal.aborted) throw new PluginHostError(409, "Document conversion was cancelled");
			};
			requireCurrent();
			if (!deps.convertDocument) throw new PluginHostError(503, "Document conversion is unavailable");
			const signal = AbortSignal.any([activation.controller.signal, request.signal]);
			try {
				const result = await deps.convertDocument(request, signal);
				requireCurrent();
				return result;
			} catch (error) { requireCurrent(); throw error; }
		},
		asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string } {
			const { fullPath, contentType } = resolveAsset(id, segments);
			// On-demand read (never boot-cached contents). Callers serving HTTP
			// should prefer assetStream; this buffered form stays for small
			// in-process consumers and tests.
			return { bytes: Uint8Array.from(fs.readFileSync(/* turbopackIgnore: true */ fullPath)), contentType };
		},
		/** Stream one allowlisted asset straight from disk; stat-verified by resolveAsset. */
		assetStream(id: string, segments: string[]): { stream: fs.ReadStream; contentType: string; size: number } {
			const { fullPath, contentType, size } = resolveAsset(id, segments);
			return { stream: fs.createReadStream(/* turbopackIgnore: true */ fullPath), contentType, size };
		},
		dispose(): Promise<void> {
			if (disposing) return disposing;
			disposed = true; // Immediately fence callers, including queued work.
			for (const pkg of packages.values()) pkg.activation?.controller.abort();
			disposing = enqueue(async () => {
				await middleware.emitLifecycle({ type: "shutdown" });
				for (const pkg of packages.values()) { await deactivate(pkg); pkg.info.status = "disabled"; }
			});
			return disposing;
		},
	};
}
