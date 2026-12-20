export type LiveProcess = { readonly owner: symbol; readonly sessionId: string | undefined; toolCallIds: string[]; kill(): void };
export type FailureTombstone = {
	readonly kind: "tombstone";
	readonly owner: symbol;
	readonly sessionId: string;
	readonly toolCallIds: string[];
	readonly pendingError: string;
};

// Tools usually call back within seconds, but a question tool holds its call until the learner
// answers. Past this, the process is killed and the answer starts a fresh one with a full replay.
// It stays under MCP_TOOL_TIMEOUT so the process is killed before the CLI gives up on its own.
export const LIVE_PROCESS_IDLE_TIMEOUT_MS = 10 * 60_000;
export const FAILURE_TOMBSTONE_TTL_MS = 60_000;
const MAX_FAILURE_TOMBSTONES = 128;

/** Test seam (runner.ts's pdfModelOverride idiom). */
export const liveProcessIdleTimeoutMs = { current: LIVE_PROCESS_IDLE_TIMEOUT_MS };

// Each live process mapped to the timer that kills it if pi never calls back.
const liveProcesses = new Map<LiveProcess, NodeJS.Timeout>();
const failureTombstones = new Map<FailureTombstone, NodeJS.Timeout>();

export function addLiveProcess(process: LiveProcess): void {
	removeLiveProcess(process);
	const timer = setTimeout(() => {
		removeLiveProcess(process);
		process.kill();
	}, liveProcessIdleTimeoutMs.current);

	timer.unref();

	liveProcesses.set(process, timer);
}

export function addFailureTombstone(owner: symbol, sessionId: string, toolCallIds: string[], pendingError: string): void {
	if (failureTombstones.size >= MAX_FAILURE_TOMBSTONES) {
		const oldest = failureTombstones.keys().next().value;
		if (oldest) removeFailureTombstone(oldest);
	}
	const tombstone: FailureTombstone = { kind: "tombstone", owner, sessionId, toolCallIds: [...toolCallIds], pendingError };
	const timer = setTimeout(() => removeFailureTombstone(tombstone), FAILURE_TOMBSTONE_TTL_MS);
	timer.unref();
	failureTombstones.set(tombstone, timer);
}

export function removeFailureTombstone(tombstone: FailureTombstone): void {
	clearTimeout(failureTombstones.get(tombstone));
	failureTombstones.delete(tombstone);
}

export function consumeFailureTombstone(toolCallIds: string[], owner: symbol, sessionId: string | undefined): string | null {
	if (!sessionId || toolCallIds.length === 0) return null;
	for (const tombstone of failureTombstones.keys()) {
		if (tombstone.owner === owner && tombstone.sessionId === sessionId && hasSameIds(tombstone.toolCallIds, toolCallIds)) {
			removeFailureTombstone(tombstone);
			return tombstone.pendingError;
		}
	}
	return null;
}

function hasSameIds(ids: string[], otherIds: string[]): boolean {
	return ids.length === otherIds.length && new Set(otherIds).size === otherIds.length && ids.every((id) => otherIds.includes(id));
}

export function getLiveProcess(toolCallIds: string[], owner: symbol, sessionId: string | undefined): LiveProcess | null {
	if (!sessionId || toolCallIds.length === 0) return null;

	for (const process of liveProcesses.keys()) {
		if (process.owner === owner && process.sessionId === sessionId && hasSameIds(process.toolCallIds, toolCallIds)) return process;
	}

	return null;
}

export function removeLiveProcess(process: LiveProcess): void {
	clearTimeout(liveProcesses.get(process));
	liveProcesses.delete(process);
}
