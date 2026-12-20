import type {
	GraphWriteMiddlewareContext,
	GraphWriteMiddlewareFn,
	GraphWriteMiddlewareResult,
	PluginLifecycleEvent,
	PluginMiddlewareOptions,
	PluginMiddlewareWarning,
	PromptMiddlewareContext,
	PromptMiddlewareFn,
	PromptMiddlewareResult,
	TurnAfterMiddlewareContext,
	TurnAfterMiddlewareFn,
	TurnBeforeMiddlewareContext,
	TurnBeforeMiddlewareFn,
	TurnBeforeMiddlewareResult,
	WarrantHookContext,
	WarrantHookFn,
	WarrantHookResult,
} from "../../core/plugin-v2.ts";

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_WARNINGS = 200;

interface RegisteredEntry<Fn> {
	pluginId: string;
	id: string;
	priority: number;
	timeoutMs: number;
	fn: Fn;
	signal: AbortSignal;
}

interface LifecycleEntry {
	pluginId: string;
	eventType: PluginLifecycleEvent["type"];
	fn: (event: PluginLifecycleEvent) => void | Promise<void>;
	signal: AbortSignal;
}

function compareEntries<Fn>(a: RegisteredEntry<Fn>, b: RegisteredEntry<Fn>): number {
	if (a.priority !== b.priority) return a.priority - b.priority;
	const byPlugin = a.pluginId.localeCompare(b.pluginId);
	if (byPlugin !== 0) return byPlugin;
	return a.id.localeCompare(b.id);
}

function validateOptions(options: PluginMiddlewareOptions): { id: string; priority: number; timeoutMs: number } {
	if (!options || typeof options.id !== "string" || !options.id.trim()) {
		throw new Error("Middleware options require a nonempty id");
	}
	const priority = options.priority ?? 0;
	if (typeof priority !== "number" || !Number.isFinite(priority)) {
		throw new Error("Middleware priority must be a finite number");
	}
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		throw new Error("Middleware timeoutMs must be a positive finite number");
	}
	return { id: options.id.trim(), priority, timeoutMs };
}

class TimeoutError extends Error {
	constructor(ms: number) {
		super(`Timed out after ${ms}ms`);
		this.name = "TimeoutError";
	}
}

async function runWithTimeout<T>(
	fn: (signal: AbortSignal) => T | Promise<T>,
	parentSignal: AbortSignal,
	timeoutMs: number,
): Promise<T> {
	const controller = new AbortController();
	const onParentAbort = () => controller.abort(parentSignal.reason);
	if (parentSignal.aborted) {
		controller.abort(parentSignal.reason);
	} else {
		parentSignal.addEventListener("abort", onParentAbort, { once: true });
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			Promise.resolve().then(() => fn(controller.signal)),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					controller.abort(new TimeoutError(timeoutMs));
					reject(new TimeoutError(timeoutMs));
				}, timeoutMs);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		parentSignal.removeEventListener("abort", onParentAbort);
	}
}

export interface MiddlewarePipelineOptions {
	onWarning?: (warning: PluginMiddlewareWarning) => void;
}

/** Deterministic, fail-open middleware & lifecycle hook pipeline.
 *  Ordering: ascending `priority`, tie-break by `pluginId`, then middleware `id`.
 *  Failure mode: per-hook timeout & error isolation; logs warning and continues
 *  with the last valid state so a buggy plugin never bricks core turns/graph. */
export function createMiddlewarePipeline(opts: MiddlewarePipelineOptions = {}) {
	const promptHooks: RegisteredEntry<PromptMiddlewareFn>[] = [];
	const turnBeforeHooks: RegisteredEntry<TurnBeforeMiddlewareFn>[] = [];
	const turnAfterHooks: RegisteredEntry<TurnAfterMiddlewareFn>[] = [];
	const graphWriteHooks: RegisteredEntry<GraphWriteMiddlewareFn>[] = [];
	const warrantHooks: RegisteredEntry<WarrantHookFn>[] = [];
	const lifecycleHooks: LifecycleEntry[] = [];
	const warningLog: PluginMiddlewareWarning[] = [];

	function recordWarning(
		pluginId: string,
		hook: PluginMiddlewareWarning["hook"],
		middlewareId: string,
		reason: PluginMiddlewareWarning["reason"],
		error: unknown,
	): void {
		const message = error instanceof Error ? error.message : String(error);
		const warning: PluginMiddlewareWarning = {
			pluginId,
			hook,
			middlewareId,
			reason,
			message,
			timestamp: new Date().toISOString(),
		};
		warningLog.push(warning);
		if (warningLog.length > MAX_WARNINGS) warningLog.splice(0, warningLog.length - MAX_WARNINGS);
		try {
			opts.onWarning?.(warning);
		} catch {
			// Isolate warning observers.
		}
	}

	function add<Fn>(
		list: RegisteredEntry<Fn>[],
		pluginId: string,
		options: PluginMiddlewareOptions,
		fn: Fn,
		signal: AbortSignal,
	): () => void {
		if (typeof fn !== "function") throw new Error("Middleware handler must be a function");
		const { id, priority, timeoutMs } = validateOptions(options);
		if (list.some((entry) => entry.pluginId === pluginId && entry.id === id)) {
			throw new Error(`Duplicate middleware id "${id}" for plugin "${pluginId}"`);
		}
		const entry: RegisteredEntry<Fn> = { pluginId, id, priority, timeoutMs, fn, signal };
		list.push(entry);
		list.sort(compareEntries);
		return () => {
			const idx = list.indexOf(entry);
			if (idx !== -1) list.splice(idx, 1);
		};
	}

	return {
		registerPrompt(pluginId: string, options: PluginMiddlewareOptions, fn: PromptMiddlewareFn, signal: AbortSignal): () => void {
			return add(promptHooks, pluginId, options, fn, signal);
		},
		registerTurnBefore(pluginId: string, options: PluginMiddlewareOptions, fn: TurnBeforeMiddlewareFn, signal: AbortSignal): () => void {
			return add(turnBeforeHooks, pluginId, options, fn, signal);
		},
		registerTurnAfter(pluginId: string, options: PluginMiddlewareOptions, fn: TurnAfterMiddlewareFn, signal: AbortSignal): () => void {
			return add(turnAfterHooks, pluginId, options, fn, signal);
		},
		registerGraphWrite(pluginId: string, options: PluginMiddlewareOptions, fn: GraphWriteMiddlewareFn, signal: AbortSignal): () => void {
			return add(graphWriteHooks, pluginId, options, fn, signal);
		},
		registerWarrant(pluginId: string, options: PluginMiddlewareOptions, fn: WarrantHookFn, signal: AbortSignal): () => void {
			return add(warrantHooks, pluginId, options, fn, signal);
		},
		registerLifecycle(
			pluginId: string,
			eventType: PluginLifecycleEvent["type"],
			fn: (event: PluginLifecycleEvent) => void | Promise<void>,
			signal: AbortSignal,
		): () => void {
			if (typeof fn !== "function") throw new Error("Lifecycle listener must be a function");
			const entry: LifecycleEntry = { pluginId, eventType, fn, signal };
			lifecycleHooks.push(entry);
			return () => {
				const idx = lifecycleHooks.indexOf(entry);
				if (idx !== -1) lifecycleHooks.splice(idx, 1);
			};
		},

		unregisterPlugin(pluginId: string): void {
			for (const list of [promptHooks, turnBeforeHooks, turnAfterHooks, graphWriteHooks, warrantHooks] as RegisteredEntry<unknown>[][]) {
				for (let i = list.length - 1; i >= 0; i--) {
					if (list[i]!.pluginId === pluginId) list.splice(i, 1);
				}
			}
			for (let i = lifecycleHooks.length - 1; i >= 0; i--) {
				if (lifecycleHooks[i]!.pluginId === pluginId) lifecycleHooks.splice(i, 1);
			}
		},

		hasPromptHooks(): boolean {
			return promptHooks.length > 0;
		},
		hasTurnBeforeHooks(): boolean {
			return turnBeforeHooks.length > 0;
		},
		hasGraphWriteHooks(): boolean {
			return graphWriteHooks.length > 0;
		},
		hasWarrantHooks(): boolean {
			return warrantHooks.length > 0;
		},

		async runPrompt(initial: PromptMiddlewareContext): Promise<PromptMiddlewareContext> {
			let current: PromptMiddlewareContext = {
				...initial,
				...(initial.metadata ? { metadata: { ...initial.metadata } } : {}),
			};
			for (const entry of [...promptHooks]) {
				if (entry.signal.aborted) continue;
				const snapshot: PromptMiddlewareContext = structuredClone(current);
				try {
					const result = (await runWithTimeout(
						(sig) => entry.fn(snapshot, sig),
						entry.signal,
						entry.timeoutMs,
					)) as PromptMiddlewareResult | void;
					if (result === undefined || result === null) continue;
					if (typeof result !== "object" || Array.isArray(result)) {
						recordWarning(entry.pluginId, "prompt", entry.id, "invalid-result", "Middleware returned non-object result");
						continue;
					}
					if (result.systemPrompt !== undefined && typeof result.systemPrompt !== "string") {
						recordWarning(entry.pluginId, "prompt", entry.id, "invalid-result", "systemPrompt must be a string");
						continue;
					}
					if (result.append !== undefined && typeof result.append !== "string") {
						recordWarning(entry.pluginId, "prompt", entry.id, "invalid-result", "append must be a string");
						continue;
					}
					let nextPrompt = result.systemPrompt !== undefined ? result.systemPrompt : current.systemPrompt;
					if (result.append !== undefined && result.append.trim()) {
						nextPrompt = `${nextPrompt}\n\n${result.append}`;
					}
					current = { ...current, systemPrompt: nextPrompt };
				} catch (err) {
					recordWarning(
						entry.pluginId,
						"prompt",
						entry.id,
						err instanceof TimeoutError ? "timeout" : "error",
						err,
					);
				}
			}
			return current;
		},

		async runTurnBefore(initial: TurnBeforeMiddlewareContext): Promise<TurnBeforeMiddlewareContext> {
			let current: TurnBeforeMiddlewareContext = {
				...initial,
				...(initial.metadata ? { metadata: { ...initial.metadata } } : {}),
			};
			for (const entry of [...turnBeforeHooks]) {
				if (entry.signal.aborted) continue;
				const snapshot: TurnBeforeMiddlewareContext = structuredClone(current);
				try {
					const result = (await runWithTimeout(
						(sig) => entry.fn(snapshot, sig),
						entry.signal,
						entry.timeoutMs,
					)) as TurnBeforeMiddlewareResult | void;
					if (result === undefined || result === null) continue;
					if (typeof result !== "object" || Array.isArray(result)) {
						recordWarning(entry.pluginId, "turn-before", entry.id, "invalid-result", "Middleware returned non-object result");
						continue;
					}
					if (result.userInput !== undefined && typeof result.userInput !== "string") {
						recordWarning(entry.pluginId, "turn-before", entry.id, "invalid-result", "userInput must be a string");
						continue;
					}
					if (result.metadata !== undefined && (!result.metadata || typeof result.metadata !== "object" || Array.isArray(result.metadata))) {
						recordWarning(entry.pluginId, "turn-before", entry.id, "invalid-result", "metadata must be an object");
						continue;
					}
					current = {
						...current,
						...(result.userInput !== undefined ? { userInput: result.userInput } : {}),
						...(result.metadata !== undefined ? { metadata: structuredClone({ ...current.metadata, ...result.metadata }) } : {}),
					};
				} catch (err) {
					recordWarning(
						entry.pluginId,
						"turn-before",
						entry.id,
						err instanceof TimeoutError ? "timeout" : "error",
						err,
					);
				}
			}
			return current;
		},

		async runTurnAfter(context: TurnAfterMiddlewareContext): Promise<void> {
			for (const entry of [...turnAfterHooks]) {
				if (entry.signal.aborted) continue;
				try {
					const snapshot = structuredClone(context);
					await runWithTimeout((sig) => entry.fn(snapshot, sig), entry.signal, entry.timeoutMs);
				} catch (err) {
					recordWarning(
						entry.pluginId,
						"turn-after",
						entry.id,
						err instanceof TimeoutError ? "timeout" : "error",
						err,
					);
				}
			}
		},

		async runGraphWrite(initial: GraphWriteMiddlewareContext): Promise<{ payload: unknown; skip: boolean }> {
			let payload = initial.payload;
			let skip = false;
			for (const entry of [...graphWriteHooks]) {
				if (entry.signal.aborted) continue;
				try {
					const snapshot = { operation: initial.operation, payload: structuredClone(payload) };
					const result = (await runWithTimeout(
						(sig) => entry.fn(snapshot, sig),
						entry.signal,
						entry.timeoutMs,
					)) as GraphWriteMiddlewareResult | void;
					if (result === undefined || result === null) continue;
					if (typeof result !== "object" || Array.isArray(result)) {
						recordWarning(entry.pluginId, "graph-write", entry.id, "invalid-result", "Middleware returned non-object result");
						continue;
					}
					if (result.payload !== undefined) payload = structuredClone(result.payload);
					if (result.skip === true) {
						skip = true;
						break;
					}
				} catch (err) {
					recordWarning(
						entry.pluginId,
						"graph-write",
						entry.id,
						err instanceof TimeoutError ? "timeout" : "error",
						err,
					);
				}
			}
			return { payload, skip };
		},

		async runWarrantCheck(context: WarrantHookContext): Promise<{ warranted: boolean; reasons: string[] }> {
			let warranted = false;
			const reasons: string[] = [];
			for (const entry of [...warrantHooks]) {
				if (entry.signal.aborted) continue;
				try {
					const snapshot = structuredClone(context);
					const result = (await runWithTimeout(
						(sig) => entry.fn(snapshot, sig),
						entry.signal,
						entry.timeoutMs,
					)) as WarrantHookResult | void;
					if (result === undefined || result === null) continue;
					if (typeof result !== "object" || Array.isArray(result)) {
						recordWarning(entry.pluginId, "warrant", entry.id, "invalid-result", "Warrant hook returned non-object result");
						continue;
					}
					if (result.warranted === true) warranted = true;
					if (typeof result.reason === "string" && result.reason.trim()) reasons.push(result.reason.trim());
				} catch (err) {
					recordWarning(
						entry.pluginId,
						"warrant",
						entry.id,
						err instanceof TimeoutError ? "timeout" : "error",
						err,
					);
				}
			}
			return { warranted, reasons };
		},

		async emitLifecycle(event: PluginLifecycleEvent): Promise<void> {
			const matching = lifecycleHooks.filter((h) => h.eventType === event.type && !h.signal.aborted);
			for (const entry of matching) {
				try {
					await runWithTimeout(() => entry.fn(event), entry.signal, DEFAULT_TIMEOUT_MS);
				} catch (err) {
					recordWarning(
						entry.pluginId,
						"lifecycle",
						event.type,
						err instanceof TimeoutError ? "timeout" : "error",
						err,
					);
				}
			}
		},

		warnings(): PluginMiddlewareWarning[] {
			return warningLog.map((w) => ({ ...w }));
		},

		clearWarnings(): void {
			warningLog.length = 0;
		},
	};
}

export type MiddlewarePipeline = ReturnType<typeof createMiddlewarePipeline>;
