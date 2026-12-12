import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { getSwrJson, invalidateSwr, useSwrJson } from "../components/swr-cache.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element, Node: dom.window.Node,
	HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let fetchCalls: string[] = [];
let pending: Array<{ resolve: (res: Response) => void; promise: Promise<Response> }> = [];

type Snap = ReturnType<typeof useSwrJson<{ v: number }>>;
let snapA: Snap | undefined;
let snapB: Snap | undefined;

function deferredResponse() {
	let resolve!: (res: Response) => void;
	const promise = new Promise<Response>((done) => { resolve = done; });
	return { resolve, promise };
}

function installFetch() {
	fetchCalls = [];
	pending = [];
	globalThis.fetch = ((input: unknown) => {
		fetchCalls.push(String(input));
		const request = deferredResponse();
		pending.push(request);
		return request.promise;
	}) as typeof fetch;
}

async function render(children: React.ReactNode) {
	if (!root) { host = document.createElement("div"); document.body.append(host); root = createRoot(host); }
	await act(async () => root!.render(children));
}

async function unmountRoot() {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	host = undefined;
}

afterEach(async () => {
	await unmountRoot();
	snapA = undefined;
	snapB = undefined;
	globalThis.fetch = originalFetch;
});

function Probe({ cacheKey, url, enabled, store }: { cacheKey: string; url: string; enabled?: boolean; store: "a" | "b" }) {
	const snap = useSwrJson<{ v: number }>(cacheKey, url, { enabled });
	if (store === "a") snapA = snap; else snapB = snap;
	return null;
}

async function respond(index: number, body: unknown, status = 200) {
	await act(async () => pending[index]!.resolve(Response.json(body, { status })));
}

class FakeSource implements NotifySource {
	handlers = new Map<string, Array<(data: string) => void>>();
	openCb: (() => void) | undefined;
	close() {}
	onOpen(cb: () => void) { this.openCb = cb; }
	onEvent(name: string, cb: (data: string) => void) {
		const list = this.handlers.get(name) ?? [];
		list.push(cb);
		this.handlers.set(name, list);
	}
	dispatch(name: string) {
		for (const cb of this.handlers.get(name) ?? []) cb("{}");
	}
	open() { this.openCb?.(); }
}

test("enabled:false fetches nothing and reports idle; enabling starts the fetch", async () => {
	installFetch();
	await render(<Probe cacheKey="swr-disabled" url="/api/disabled" enabled={false} store="a" />);
	assert.equal(fetchCalls.length, 0);
	assert.deepEqual({ data: snapA!.data, error: snapA!.error, loading: snapA!.loading }, { data: undefined, error: undefined, loading: false });
	await render(<Probe cacheKey="swr-disabled" url="/api/disabled" enabled store="a" />);
	assert.deepEqual(fetchCalls, ["/api/disabled"]);
	assert.equal(snapA!.loading, true);
	await respond(0, { v: 1 });
	assert.deepEqual(snapA!.data, { v: 1 });
	assert.equal(snapA!.loading, false);
});

test("two hooks dedupe one in-flight fetch; a later mount serves the cache without fetching", async () => {
	installFetch();
	await render(<><Probe cacheKey="swr-dedupe" url="/api/dedupe" store="a" /><Probe cacheKey="swr-dedupe" url="/api/dedupe" store="b" /></>);
	assert.equal(fetchCalls.length, 1);
	assert.equal(snapA!.loading, true);
	await respond(0, { v: 1 });
	assert.deepEqual(snapA!.data, { v: 1 });
	assert.deepEqual(snapB!.data, { v: 1 });
	// Cached: remounting a fresh reader issues no new request.
	await render(<Probe cacheKey="swr-dedupe" url="/api/dedupe" store="a" />);
	assert.equal(fetchCalls.length, 1);
	assert.deepEqual(snapA!.data, { v: 1 });
	assert.deepEqual(await getSwrJson<{ v: number }>("swr-dedupe", "/api/dedupe"), { v: 1 });
	assert.equal(fetchCalls.length, 1);
});

test("getSwrJson dedupes in-flight calls and rejects on !ok with the status", async () => {
	installFetch();
	const first = getSwrJson<{ v: number }>("swr-imperative", "/api/imperative");
	const second = getSwrJson<{ v: number }>("swr-imperative", "/api/imperative");
	assert.equal(fetchCalls.length, 1);
	await act(async () => pending[0]!.resolve(new Response("no", { status: 503 })));
	await assert.rejects(first, /503/);
	await assert.rejects(second, /503/);
	// Nothing cached after the failure: the next imperative read retries.
	const retry = getSwrJson<{ v: number }>("swr-imperative", "/api/imperative");
	assert.equal(fetchCalls.length, 2);
	await act(async () => pending[1]!.resolve(Response.json({ v: 2 })));
	assert.deepEqual(await retry, { v: 2 });
});

test("a failed refetch keeps the last-good data and lands the error; the next refetch clears it", async () => {
	installFetch();
	await render(<Probe cacheKey="swr-retain" url="/api/retain" store="a" />);
	await respond(0, { v: 1 });
	await act(async () => snapA!.refetch());
	assert.equal(snapA!.loading, true);
	assert.deepEqual(snapA!.data, { v: 1 }, "last-good data rides along during revalidation");
	await respond(1, { error: "down" }, 503);
	assert.ok(snapA!.error instanceof Error);
	assert.match(String((snapA!.error as Error).message), /503/);
	assert.deepEqual(snapA!.data, { v: 1 });
	assert.equal(snapA!.loading, false);
	await act(async () => snapA!.refetch());
	assert.equal(snapA!.error, undefined);
	await respond(2, { v: 2 });
	assert.deepEqual(snapA!.data, { v: 2 });
	assert.equal(snapA!.error, undefined);
});

test("invalidateSwr refetches mounted hooks once, clears data, and fences stale responses", async () => {
	installFetch();
	await render(<Probe cacheKey="swr-invalidate" url="/api/invalidate" store="a" />);
	await respond(0, { v: 1 });
	await act(async () => invalidateSwr("swr-invalidate"));
	assert.equal(fetchCalls.length, 2);
	assert.equal(snapA!.data, undefined, "invalidate clears cached data");
	assert.equal(snapA!.loading, true);
	// A manual refetch supersedes the invalidation fetch; the stale
	// (invalidation-era) response must not overwrite the newer one.
	await act(async () => snapA!.refetch());
	assert.equal(fetchCalls.length, 3);
	await respond(2, { v: 3 });
	assert.deepEqual(snapA!.data, { v: 3 });
	await respond(1, { v: 2 });
	assert.deepEqual(snapA!.data, { v: 3 }, "stale generation is fenced");
});

test("unmount does not cancel the shared fetch; it settles into the cache", async () => {
	installFetch();
	await render(<Probe cacheKey="swr-unmount" url="/api/unmount" store="a" />);
	assert.equal(fetchCalls.length, 1);
	await unmountRoot();
	await respond(0, { v: 9 });
	assert.deepEqual(await getSwrJson<{ v: number }>("swr-unmount", "/api/unmount"), { v: 9 });
	assert.equal(fetchCalls.length, 1);
});

test("bare mounts need no ServerEventsProvider (optional hooks are null-safe)", async () => {
	installFetch();
	// No provider anywhere in this tree — every other test here also mounts
	// bare; this pins it under its own name.
	await render(<Probe cacheKey="swr-bare" url="/api/bare" store="a" />);
	await respond(0, { v: 1 });
	assert.deepEqual(snapA!.data, { v: 1 });
});

test("chats key revalidates on chats/turn events and resync, once across hooks, but not on graph events", async () => {
	installFetch();
	const source = new FakeSource();
	const connect = () => source;
	await render(<ServerEventsProvider connect={connect}><Probe cacheKey="chats" url="/api/chats" store="a" /></ServerEventsProvider>);
	await respond(0, { v: 1 });
	// A second hook on the same key joins the cache (no fetch), then one
	// event must produce exactly one fetch despite two subscribers.
	await render(<ServerEventsProvider connect={connect}><><Probe cacheKey="chats" url="/api/chats" store="a" /><Probe cacheKey="chats" url="/api/chats" store="b" /></></ServerEventsProvider>);
	assert.equal(fetchCalls.length, 1);
	await act(async () => source.dispatch("sources-changed"));
	assert.equal(fetchCalls.length, 1, "graph events do not touch the chats key");
	await act(async () => source.dispatch("chats-changed"));
	assert.equal(fetchCalls.length, 2, "one event, one refetch across hooks");
	await respond(1, { v: 2 });
	await act(async () => source.dispatch("turn-settled"));
	assert.equal(fetchCalls.length, 3);
	await respond(2, { v: 3 });
	await act(async () => source.dispatch("turn-started"));
	assert.equal(fetchCalls.length, 4);
	await respond(3, { v: 4 });
	await act(async () => source.open());
	assert.equal(fetchCalls.length, 5, "resync revalidates every key");
	await respond(4, { v: 5 });
	assert.deepEqual(snapA!.data, { v: 5 });
});

test("graph-prefixed keys revalidate on sources/activity events and resync, but not on chats events", async () => {
	installFetch();
	const source = new FakeSource();
	const connect = () => source;
	await render(<ServerEventsProvider connect={connect}><Probe cacheKey="graph:counts" url="/api/graph?fields=counts" store="a" /></ServerEventsProvider>);
	await respond(0, { v: 1 });
	await act(async () => source.dispatch("chats-changed"));
	assert.equal(fetchCalls.length, 1, "chats events do not touch graph keys");
	await act(async () => source.dispatch("sources-changed"));
	assert.equal(fetchCalls.length, 2);
	await respond(1, { v: 2 });
	await act(async () => source.dispatch("activity-changed"));
	assert.equal(fetchCalls.length, 3);
	await respond(2, { v: 3 });
	await act(async () => source.open());
	assert.equal(fetchCalls.length, 4, "resync revalidates every key");
	await respond(3, { v: 4 });
	assert.deepEqual(snapA!.data, { v: 4 });
});
