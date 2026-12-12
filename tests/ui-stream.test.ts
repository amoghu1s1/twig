/**
 * SSE BROADCAST SERIALIZATION (Part 4.5): a frame is JSON-serialized ONCE
 * per broadcast and the same bytes fan out to every subscriber — never
 * `JSON.stringify(event)` per subscriber. Proven with a `toJSON` counter
 * on the payload (stringify calls it exactly once per serialization),
 * byte-identical streams across subscribers, the coalesced-update flush
 * serializing its batch once, and late-subscriber replay staying
 * byte-identical (unicast: one serialization per replayed event).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Agent } from "@earendil-works/pi-agent-core";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A gate-controlled fake agent: the test emits wire events synchronously
 *  into every live listener, then releases `continue()` to end the loop. */
function fakeAgent() {
	const listeners: Array<(event: never) => unknown> = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const agent = {
		state: { messages: [] },
		subscribe(listener: (event: never) => unknown) {
			listeners.push(listener);
			return () => {};
		},
		async continue() {
			await gate;
		},
		abort() {},
	} as unknown as Agent;
	const emit = (event: unknown) => {
		for (const listener of listeners) listener(event as never);
	};
	return { agent, emit, release: () => release() };
}

/** A payload whose serialization is countable: `toJSON` runs once per
 *  JSON.stringify pass over it and returns the plain wire shape. */
function countingPayload(text: string) {
	let count = 0;
	const payload = {
		toJSON() {
			count++;
			return { text };
		},
	};
	return { payload, count: () => count };
}

describe("ui-stream broadcast serialization (Part 4.5)", () => {
	it("a boundary broadcast serializes once for three subscribers, byte-identical", async () => {
		const { agent, emit, release } = fakeAgent();
		const handle = runPiTurn({ agent, onFinish() {} });
		const texts = [handle.subscribe(), handle.subscribe(), handle.subscribe()].map((s) => new Response(s).text());
		const { payload, count } = countingPayload("hello");
		emit({ type: "turn_end", message: payload });
		emit({ type: "agent_end", messages: [] });
		release();

		const bodies = await Promise.all(texts);
		assert.equal(count(), 1, "JSON.stringify ran once for the whole broadcast, not once per subscriber");
		assert.equal(bodies[0], bodies[1]);
		assert.equal(bodies[1], bodies[2]);
		assert.ok(bodies[0]!.includes('data: {"type":"turn_end","message":{"text":"hello"}}\n\n'));
		assert.ok(bodies[0]!.endsWith("data: [DONE]\n\n"));
	});

	it("the coalesced update flush serializes the surviving snapshot once; the superseded one never serializes", async () => {
		const { agent, emit, release } = fakeAgent();
		const handle = runPiTurn({ agent, onFinish() {}, updateFlushMs: 5 });
		const texts = [handle.subscribe(), handle.subscribe()].map((s) => new Response(s).text());
		const stale = countingPayload("stale");
		const latest = countingPayload("latest");
		emit({ type: "message_update", message: stale.payload });
		emit({ type: "message_update", message: latest.payload });
		await sleep(30); // the flush window fires before agent_end
		emit({ type: "agent_end", messages: [] });
		release();

		const bodies = await Promise.all(texts);
		assert.equal(stale.count(), 0, "the superseded snapshot was coalesced away before any serialization");
		assert.equal(latest.count(), 1, "the flushed snapshot serialized once for both subscribers");
		assert.equal(bodies[0], bodies[1]);
		assert.ok(bodies[0]!.includes('{"type":"message_update","message":{"text":"latest"}}'));
		assert.ok(!bodies[0]!.includes("stale"));
	});

	it("a late subscriber replays the compacted log byte-identically (plus [DONE])", async () => {
		const { agent, emit, release } = fakeAgent();
		const handle = runPiTurn({ agent, onFinish() {} });
		const first = countingPayload("replay-me");
		const liveTextPromise = new Response(handle.subscribe()).text();
		emit({ type: "turn_end", message: first.payload });
		emit({ type: "agent_end", messages: [] });
		release();
		const liveText = await liveTextPromise;
		assert.equal(first.count(), 1, "one serialization served the live subscriber");

		const replayText = await new Response(handle.subscribe()).text();
		assert.equal(replayText, liveText, "replay bytes equal the live broadcast bytes");
		assert.equal(first.count(), 2, "replay is unicast: exactly one serialization for the replaying view");
	});
});
