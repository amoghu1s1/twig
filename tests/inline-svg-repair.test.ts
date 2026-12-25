import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
	cleanRepairedInlineSvg,
	extractInlineSvgContext,
	findInlineSvgInMessages,
	prepareInlineSvgForRender,
	replaceInlineSvgInMarkdown,
	replaceInlineSvgInMessages,
	type LhMessage,
} from "../src/core/index.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-repair-svg-"));
process.env.LH_DATA_DIR = TMP_DATA;

const BROKEN_SVG = '<svg viewBox="0 0 200 100"><text x="10" y="10">overlap</text></svg>';
const OTHER_SVG = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>';
const FIXED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><text x="20" y="40" fill="currentColor">clean</text></svg>';

function assistantMsg(id: string, text: string): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-6",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop",
		timestamp: Date.now(),
	} as unknown as LhMessage;
}

describe("inline-svg-repair core helpers", () => {
	it("replaces only the matching ```svg block and preserves prose and sibling SVGs", () => {
		const md = [
			"Intro paragraph.",
			"",
			"```svg",
			OTHER_SVG,
			"```",
			"",
			"Middle prose explaining the diagram.",
			"",
			"```svg",
			BROKEN_SVG,
			"```",
			"",
			"Closing paragraph.",
		].join("\n");

		const res = replaceInlineSvgInMarkdown(md, BROKEN_SVG, FIXED_SVG);
		assert.equal(res.replaced, true);
		assert.ok(res.markdown.includes(OTHER_SVG), "unrelated SVG stays intact");
		assert.ok(res.markdown.includes(FIXED_SVG), "repaired SVG is spliced in place");
		assert.ok(!res.markdown.includes(BROKEN_SVG), "broken SVG is removed");
		assert.ok(res.markdown.includes("Middle prose explaining the diagram."));
		assert.ok(res.markdown.includes("Closing paragraph."));
	});

	it("extracts surrounding prose context while replacing sibling SVGs with a placeholder", () => {
		const md = `Before text.\n\n\`\`\`svg\n${OTHER_SVG}\n\`\`\`\n\nKey concept.\n\n\`\`\`svg\n${BROKEN_SVG}\n\`\`\`\n\nAfter text.`;
		const ctx = extractInlineSvgContext(md, BROKEN_SVG);
		assert.match(ctx, /Key concept\./);
		assert.match(ctx, /After text\./);
		assert.ok(!ctx.includes(OTHER_SVG));
	});

	it("finds and patches the exact assistant message without mutating other messages", () => {
		const m1 = assistantMsg("msg_1", `First:\n\`\`\`svg\n${BROKEN_SVG}\n\`\`\``);
		const m2 = assistantMsg("msg_2", `Second:\n\`\`\`svg\n${OTHER_SVG}\n\`\`\``);
		const located = findInlineSvgInMessages([m1, m2], { messageId: "msg_1", partId: "msg_1-t0", originalSvg: BROKEN_SVG });
		assert.ok(located);
		assert.equal(located.messageId, "msg_1");

		const patched = replaceInlineSvgInMessages([m1, m2], { messageId: "msg_1", partId: "msg_1-t0", originalSvg: BROKEN_SVG, repairedSvg: FIXED_SVG });
		assert.equal(patched.replaced, true);
		assert.equal(patched.matchedMessageId, "msg_1");
		assert.equal(patched.messages[1], m2, "untouched messages keep reference identity");
		const updatedText = (patched.messages[0] as { content: { type: string; text?: string }[] }).content[0]!.text!;
		assert.ok(updatedText.includes(FIXED_SVG));
		assert.ok(!updatedText.includes(BROKEN_SVG));
	});

	it("cleans fenced SVG replies and injects render-only stage ink without mutating source", () => {
		const cleaned = cleanRepairedInlineSvg(`\`\`\`svg\n${FIXED_SVG}\n\`\`\``);
		assert.equal(cleaned, FIXED_SVG);
		assert.equal(cleanRepairedInlineSvg("<div>nope</div>"), null);
		const renderable = prepareInlineSvgForRender(BROKEN_SVG);
		assert.ok(renderable.includes('xmlns="http://www.w3.org/2000/svg"'));
		assert.ok(renderable.includes("svg{color:#1f2328;"));
	});
});

describe("repairInlineSvgInChat service", () => {
	let repairInlineSvgInChat: typeof import("../src/server/repair-svg.ts").repairInlineSvgInChat;
	let createChat: typeof import("../src/server/chats.ts").createChat;
	let getChat: typeof import("../src/server/chats.ts").getChat;
	let saveMessages: (id: string, messages: LhMessage[]) => void;

	before(async () => {
		const svc = await import("../src/server/repair-svg.ts");
		repairInlineSvgInChat = svc.repairInlineSvgInChat;
		const chats = await import("../src/server/chats.ts");
		createChat = chats.createChat;
		getChat = chats.getChat;
		const store = await import("../src/store/chats.ts");
		saveMessages = (id, messages) => store.chatStore.saveMessages(id, messages);
	});

	it("patches the inline SVG silently while preserving concurrent messages appended during repair", async () => {
		const chat = createChat("Silent SVG repair");
		const msg1 = assistantMsg("msg_a", `Look at this:\n\n\`\`\`svg\n${BROKEN_SVG}\n\`\`\`\n\nNotice the gap.`);
		saveMessages(chat.id, [msg1]);

		const outcome = await repairInlineSvgInChat(
			chat.id,
			{ source: BROKEN_SVG, messageId: "msg_a", partId: "msg_a-t0" },
			{
				resolveVisualEngine: async () => ({} as never),
				runMaker: async (input) => {
					assert.equal(input.inlineRepair?.brokenSvg, BROKEN_SVG);
					assert.match(input.inlineRepair?.surroundingContext ?? "", /Notice the gap\./);
					// Simulate a concurrent turn landing while Visual Maker is running.
					const current = getChat(chat.id)!;
					saveMessages(chat.id, [...current.messages, assistantMsg("msg_concurrent", "Concurrent reply")]);
					return { svg: FIXED_SVG, notes: "Fixed label placement." };
				},
			},
		);

		assert.equal(outcome.status, 200);
		assert.equal(outcome.body.ok, true);
		assert.equal(outcome.body.svg, FIXED_SVG);

		const saved = getChat(chat.id)!;
		assert.equal(saved.messages.length, 2, "concurrent message was preserved, and no extra user/steer messages were added");
		assert.equal(saved.messages[1]!.id, "msg_concurrent");
		const patchedText = (saved.messages[0] as { content: { type: string; text?: string }[] }).content[0]!.text!;
		assert.ok(patchedText.includes(FIXED_SVG));
		assert.ok(!patchedText.includes(BROKEN_SVG));
	});

	it("returns 404 for unknown chat and 400 when the SVG block is absent", async () => {
		const missing = await repairInlineSvgInChat("does_not_exist", { source: BROKEN_SVG });
		assert.equal(missing.status, 404);

		const chat = createChat("No SVG here");
		saveMessages(chat.id, [assistantMsg("msg_b", "Just prose.")]);
		const noMatch = await repairInlineSvgInChat(chat.id, { source: BROKEN_SVG, messageId: "msg_b" });
		assert.equal(noMatch.status, 400);
	});
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});
