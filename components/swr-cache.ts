"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useServerEventOptional, useServerResyncOptional } from "@/components/server-events";

/**
 * Shared stale-while-revalidate JSON cache (performance wave 3, Part 5.1),
 * modeled on components/model-catalog.ts: one module cache entry per key,
 * in-flight dedupe across every hook/imperative caller sharing the key, and
 * a generation counter that fences stale responses. Unmounting a hook never
 * cancels the shared fetch — it settles into the cache for the next reader.
 *
 * Semantics:
 *   - A mount with cached data serves it without fetching (one fetch per
 *     invalidation epoch, not one per mount); a mount with nothing cached
 *     joins or starts the single in-flight fetch.
 *   - `refetch()` and server-event revalidation force a fresh fetch (the
 *     generation bump fences any older in-flight response) but RETAIN the
 *     last-good data while loading and after a failure; the failure lands
 *     in `error` (catalog pattern).
 *   - `invalidateSwr(key)` is the strong form: generation++, cached data
 *     and in-flight cleared, subscribers notified — mounted hooks refetch
 *     once (the first starter owns the fetch, the rest join it).
 *
 * Invalidation wiring lives here, via the null-safe server-event hooks
 * (bare test fixtures mount hooks without a ServerEventsProvider):
 * key "chats" revalidates on chats-changed / turn-settled / turn-started,
 * keys starting "graph" on sources-changed / activity-changed, and every
 * key on resync (channel reconnect). One event fanning out to several
 * hooks on the same key revalidates once — same-tick calls coalesce.
 */

interface SwrSnapshot {
	data: unknown;
	error: unknown;
	loading: boolean;
}

interface SwrEntry {
	url: string | undefined;
	generation: number;
	data: unknown;
	hasData: boolean;
	error: unknown;
	loading: boolean;
	inflight: Promise<unknown> | undefined;
	listeners: Set<() => void>;
	snapshot: SwrSnapshot;
	eventInTick: boolean;
}

const entries = new Map<string, SwrEntry>();

const INITIAL_SNAPSHOT: SwrSnapshot = { data: undefined, error: undefined, loading: false };

function getEntry(key: string, url?: string): SwrEntry {
	let entry = entries.get(key);
	if (!entry) {
		entry = {
			url,
			generation: 0,
			data: undefined,
			hasData: false,
			error: undefined,
			loading: false,
			inflight: undefined,
			listeners: new Set(),
			snapshot: INITIAL_SNAPSHOT,
			eventInTick: false,
		};
		entries.set(key, entry);
	} else if (url !== undefined) {
		entry.url = url;
	}
	return entry;
}

function publish(entry: SwrEntry): void {
	entry.snapshot = { data: entry.hasData ? entry.data : undefined, error: entry.error, loading: entry.loading };
	for (const listener of [...entry.listeners]) listener();
}

function startFetch(entry: SwrEntry): Promise<unknown> {
	if (entry.inflight) return entry.inflight;
	const url = entry.url ?? "";
	const generation = entry.generation;
	entry.error = undefined;
	entry.loading = true;
	publish(entry);
	const promise = (async (): Promise<unknown> => {
		try {
			const res = await fetch(url);
			if (!res.ok) throw new Error(`swr request failed: ${res.status}`);
			const data = (await res.json()) as unknown;
			if (generation === entry.generation) {
				entry.data = data;
				entry.hasData = true;
				entry.error = undefined;
				entry.loading = false;
				publish(entry);
			}
			return data;
		} catch (err) {
			// Last-good data stays (catalog pattern); only the error lands.
			if (generation === entry.generation) {
				entry.error = err;
				entry.loading = false;
				publish(entry);
			}
			throw err;
		}
	})();
	entry.inflight = promise;
	const clearInflight = () => {
		if (entry.inflight === promise) entry.inflight = undefined;
	};
	// Also the rejection handler for hook-initiated fetches nobody awaits:
	// the shared promise never surfaces as unhandled, while imperative
	// awaiters still observe the rejection on the same promise.
	void promise.then(clearInflight, clearInflight);
	return promise;
}

/** Force a fresh fetch: bump the generation so any older in-flight response
 *  is fenced off the cache, and drop its in-flight slot. */
function startForcedFetch(entry: SwrEntry): Promise<unknown> {
	entry.generation++;
	entry.inflight = undefined;
	return startFetch(entry);
}

/** Server-event revalidation: every mounted hook on the key hears the same
 *  event, so same-tick calls coalesce into one forced fetch. */
function revalidateFromEvent(entry: SwrEntry): void {
	if (entry.eventInTick) return;
	entry.eventInTick = true;
	queueMicrotask(() => {
		entry.eventInTick = false;
	});
	void startForcedFetch(entry);
}

/** Imperative read: cached data resolves immediately, an in-flight fetch is
 *  joined (dedupe), otherwise a fetch starts. Rejects with an Error naming
 *  the HTTP status on a non-ok response. */
export function getSwrJson<T>(key: string, url: string): Promise<T> {
	const entry = getEntry(key, url);
	if (entry.inflight) return entry.inflight as Promise<T>;
	if (entry.hasData) return Promise.resolve(entry.data as T);
	return startFetch(entry) as Promise<T>;
}

/** Drop the cached data and in-flight fetch for `key` (generation++ fences
 *  any late response) and notify subscribers: mounted hooks refetch once. */
export function invalidateSwr(key: string): void {
	const entry = entries.get(key);
	if (!entry) return;
	entry.generation++;
	entry.data = undefined;
	entry.hasData = false;
	entry.error = undefined;
	entry.inflight = undefined;
	entry.loading = false;
	if (entry.listeners.size === 0) {
		publish(entry);
		return;
	}
	void startFetch(entry);
}

function getServerSnapshot(): SwrSnapshot {
	return INITIAL_SNAPSHOT;
}

export function useSwrJson<T>(
	key: string,
	url: string,
	opts?: { enabled?: boolean },
): { data: T | undefined; error: unknown; loading: boolean; refetch: () => void } {
	const enabled = opts?.enabled !== false;

	const getSnapshot = useCallback(() => getEntry(key).snapshot, [key]);
	const subscribe = useCallback(
		(onStoreChange: () => void) => {
			if (!enabled) return () => {};
			const entry = getEntry(key);
			const urlChanged = entry.url !== undefined && entry.url !== url;
			entry.url = url;
			entry.listeners.add(onStoreChange);
			if (urlChanged) void startForcedFetch(entry);
			else if (!entry.inflight && !entry.hasData) void startFetch(entry);
			return () => {
				// Unmount only detaches this reader — the shared fetch is
				// never cancelled and settles into the cache.
				entry.listeners.delete(onStoreChange);
			};
		},
		[key, url, enabled],
	);
	const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

	const refetch = useCallback(() => {
		if (!enabled) return;
		void startForcedFetch(getEntry(key, url));
	}, [enabled, key, url]);

	const onChatsEvent = () => {
		if (enabled && key === "chats") revalidateFromEvent(getEntry(key, url));
	};
	const onGraphEvent = () => {
		if (enabled && key.startsWith("graph")) revalidateFromEvent(getEntry(key, url));
	};
	useServerEventOptional("chats-changed", onChatsEvent);
	useServerEventOptional("turn-settled", onChatsEvent);
	useServerEventOptional("turn-started", onChatsEvent);
	useServerEventOptional("sources-changed", onGraphEvent);
	useServerEventOptional("activity-changed", onGraphEvent);
	useServerResyncOptional(() => {
		if (enabled) revalidateFromEvent(getEntry(key, url));
	});

	if (!enabled) return { data: undefined, error: undefined, loading: false, refetch };
	return { data: snapshot.data as T | undefined, error: snapshot.error, loading: snapshot.loading, refetch };
}
