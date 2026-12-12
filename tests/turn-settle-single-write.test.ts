/**
 * PART 2.1 SETTLE: one write carries messages + usage.
 *
 * persistTurn must land the stamped messages and the turn-usage entry in a
 * SINGLE store write (saveMessagesWithUsage) — no separate saveMessages,
 * no separate appendTurnUsage rewrite. Also pins the store half of
 * Part 3.1-costs (listChatCostInputs from the summary cache) and the
 * Part 4.4 listChats version-cache array isolation.
 *
 * Isolated LH_DATA_DIR set before any config-loading import (the store
 * tests' seam discipline).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { CallUsage, ExtractionRunUsage, TurnUsage } from "../src/core/contracts.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-settle-single-write-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { PATHS } = await import("../config.ts");
const { chatStore, listChatCostInputs } = await import("../src/store/chats.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const step = (over: Partial<CallUsage> = {}): CallUsage => ({
	inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, ...over,
});

const runEntry = (startedAt: number): ExtractionRunUsage => ({
	startedAt, at: "2026-12-12T00:00:00.000Z", durationMs: 42,
	stages: {
		extractor: { model: "openrouter:z-ai/glm-5.3-flash", steps: [step()] },
		auditor: { model: "openrouter:z-ai/glm-5.3-flash", steps: [step({ inputTokens: 50 })] },
	},
});

const userMsg = { id: "u1", role: "user", content: "teach me", timestamp: 1 } as never;
const assistantWithId = {
	id: "a1", role: "assistant", content: [{ type: "text", text: "lesson" }], timestamp: 2,
} as unknown as AgentMessage;
const assistantNoId = {
	role: "assistant", content: [{ type: "text", text: "lesson two" }], timestamp: 3,
} as unknown as AgentMessage;

describe("turn settle: single write for messages + usage (Part 2.1)", () => {
	it("persistTurn with a ready-made usage performs ONE saveMessagesWithUsage and no other writes", () => {
		const chat = chatStore.createChat("settle fixture");
		chatStore.saveMessages(chat.id, [userMsg]);

		const counts = { withUsage: 0, saveMessages: 0, appendTurnUsage: 0 };
		const orig = {
			withUsage: chatStore.saveMessagesWithUsage,
			saveMessages: chatStore.saveMessages,
			appendTurnUsage: chatStore.appendTurnUsage,
		};
		chatStore.saveMessagesWithUsage = (id, messages, usage) => { counts.withUsage++; return orig.withUsage(id, messages, usage); };
		chatStore.saveMessages = (id, messages) => { counts.saveMessages++; return orig.saveMessages(id, messages); };
		chatStore.appendTurnUsage = (id, entry) => { counts.appendTurnUsage++; return orig.appendTurnUsage(id, entry); };
		let stamped: ReturnType<typeof persistTurn>;
		try {
			const usage: TurnUsage = { id: "turn_1", messageId: "a1", at: "2026-12-12T00:00:00.000Z", model: "openai:gpt-5", steps: [step()] };
			stamped = persistTurn(chatStore, chat.id, 1, [userMsg as unknown as AgentMessage, assistantWithId], false, usage);
		} finally {
			chatStore.saveMessagesWithUsage = orig.withUsage;
			chatStore.saveMessages = orig.saveMessages;
			chatStore.appendTurnUsage = orig.appendTurnUsage;
		}

		assert.deepEqual(counts, { withUsage: 1, saveMessages: 0, appendTurnUsage: 0 }, "settle is exactly one write");
		assert.equal(stamped!.length, 1);
		assert.equal(stamped![0]!.id, "a1");
		const record = chatStore.getChat(chat.id)!;
		assert.equal(record.messages.length, 2, "user + stamped assistant persisted");
		assert.equal(record.turns?.length, 1, "usage landed in the same write");
		assert.equal(record.turns![0]!.id, "turn_1");
		assert.equal(record.turns![0]!.messageId, "a1");
		assert.equal(record.turns![0]!.steps[0]!.inputTokens, 100);
	});

	it("persistTurn usage resolver builds provenance from the STAMPED (newly minted) id", () => {
		const chat = chatStore.createChat("settle resolver fixture");
		chatStore.saveMessages(chat.id, [userMsg]);

		const stamped = persistTurn(chatStore, chat.id, 1, [userMsg as unknown as AgentMessage, assistantNoId], false, (settled) => {
			const response = settled.find((m) => (m as { role?: string }).role === "assistant");
			return response
				? { id: "turn_2", messageId: response.id, at: "2026-12-12T00:00:00.000Z", model: "openai:gpt-5", steps: [step()] }
				: undefined;
		});

		assert.ok(stamped[0]!.id, "persistTurn minted the missing id");
		const record = chatStore.getChat(chat.id)!;
		assert.equal(record.turns?.length, 1);
		assert.equal(record.turns![0]!.messageId, stamped[0]!.id, "usage provenance is the stamped id, not a pre-stamp guess");
	});

	it("usage resolver returning undefined saves messages with no usage entry", () => {
		const chat = chatStore.createChat("settle no-usage fixture");
		const stamped = persistTurn(chatStore, chat.id, 0, [assistantNoId], false, () => undefined);
		assert.equal(stamped.length, 1);
		const record = chatStore.getChat(chat.id)!;
		assert.equal(record.messages.length, 1);
		assert.equal(record.turns, undefined);
	});

	it("saveMessagesWithUsage is idempotent per turn id (replayed settle appends once)", () => {
		const chat = chatStore.createChat("settle idempotent fixture");
		const usage: TurnUsage = { id: "turn_dup", messageId: "a1", at: "2026-12-12T00:00:00.000Z", model: "openai:gpt-5", steps: [step()] };
		chatStore.saveMessagesWithUsage(chat.id, [userMsg], usage);
		chatStore.saveMessagesWithUsage(chat.id, [userMsg], usage);
		chatStore.saveMessagesWithUsage(chat.id, [userMsg], { ...usage, id: "turn_next" });
		const record = chatStore.getChat(chat.id)!;
		assert.deepEqual(record.turns?.map((t) => t.id), ["turn_dup", "turn_next"]);
	});
});

describe("listChatCostInputs (store half of Part 3.1-costs)", () => {
	it("returns only chats with non-empty extractions, titled, from the summary cache", () => {
		const withRuns = chatStore.createChat("costly chat");
		const withoutRuns = chatStore.createChat("free chat");
		chatStore.appendExtractionUsage(withRuns.id, runEntry(1));

		const inputs = listChatCostInputs();
		const mine = inputs.find((i) => i.title === "costly chat");
		assert.ok(mine, "chat with extractions is present");
		assert.equal(mine.extractions.length, 1);
		assert.equal(mine.extractions[0]!.startedAt, 1);
		assert.ok(!inputs.some((i) => i.title === "free chat"), "chat without extractions is skipped");

		// A second extraction append (the resummarize-skipping write) must
		// refresh the retained entry without any listChats in between.
		chatStore.appendExtractionUsage(withRuns.id, runEntry(2));
		const refreshed = listChatCostInputs().find((i) => i.title === "costly chat");
		assert.equal(refreshed!.extractions.length, 2, "retained entry tracks appendExtractionUsage");

		// Title fallback (graphCosts parity: record.title ?? id) on a cold
		// scan: an externally-added record with extractions and no title.
		const extId = "chat_costfallback1";
		fs.mkdirSync(PATHS.chats, { recursive: true });
		fs.writeFileSync(
			path.join(PATHS.chats, `${extId}.json`),
			JSON.stringify({
				id: extId,
				createdAt: "2026-12-12T00:00:00.000Z",
				updatedAt: "2026-12-12T00:00:00.000Z",
				messages: [],
				extractions: [runEntry(7)],
			}),
			"utf-8",
		);
		const fallback = listChatCostInputs().find((i) => i.extractions.some((r) => r.startedAt === 7));
		assert.ok(fallback, "externally-added record is picked up by the cold scan");
		assert.equal(fallback.title, extId, "missing title falls back to the id");
	});
});

describe("listChats version cache (Part 4.4)", () => {
	it("returns a fresh array per call — mutating the result cannot corrupt the cache", () => {
		const chat = chatStore.createChat("list cache fixture");
		const first = chatStore.listChats();
		assert.ok(first.some((s) => s.id === chat.id));
		first.length = 0;
		const second = chatStore.listChats();
		assert.ok(second.some((s) => s.id === chat.id), "cached list survives caller mutation of the returned array");
		assert.notEqual(first, second);
	});
});
