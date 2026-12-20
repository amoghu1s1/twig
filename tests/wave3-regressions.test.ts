import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

import { getExifOrientation } from "../src/agent/image-processing/exif-orientation.mjs";
import { isPublicAddress } from "../src/agent/tools/safe-fetch.ts";
import { isBlockedAddress } from "../src/agent/tools/net-guard.ts";
import { runTests } from "../plugins/coding-questions/src/runner.ts";
import { createAnkiCardStore } from "../plugins/anki-obsidian/src/store.ts";
import { ankiFindTagQuery } from "../plugins/anki-obsidian/src/anki.ts";
import { renderVault } from "../plugins/anki-obsidian/src/obsidian.ts";
import { sanitizeSvg } from "../plugins/rich-code-blocks/src/svg.ts";

const require = createRequire(import.meta.url);
const scheduler = require("../plugins/flashcards/src/scheduler.cjs");
const { openStore } = require("../plugins/flashcards/src/store.cjs");

describe("Wave 3 regressions", () => {
	it("CQ-01: coding-questions runner scrubs host env secrets and restricts non-runtime programs", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "w3-cq-"));
		const prevKey = process.env.OPENAI_API_KEY;
		const prevSecret = process.env.LH_DESKTOP_API_SECRET;
		process.env.OPENAI_API_KEY = "sk-test-secret";
		process.env.LH_DESKTOP_API_SECRET = "desktop-secret";
		try {
			const res = await runTests({
				dataDirectory: root,
				questionId: "q1",
				answer: "ok",
				tests: {
					program: process.execPath,
					args: ["-e", "console.log(JSON.stringify({ key: process.env.OPENAI_API_KEY ?? null, sec: process.env.LH_DESKTOP_API_SECRET ?? null, home: process.env.HOME, cwd: process.cwd() }))"],
					code: "",
				},
			});
			assert.equal(res.status, "passed");
			const parsed = JSON.parse(res.stdout);
			assert.equal(parsed.key, null);
			assert.equal(parsed.sec, null);
			assert.equal(parsed.home, parsed.cwd);

			const blocked = await runTests({
				dataDirectory: root,
				questionId: "q2",
				answer: "ok",
				tests: { program: "/usr/bin/env", args: [], code: "" },
			});
			assert.equal(blocked.status, "error");
			assert.match(blocked.message ?? "", /not an allowed runtime/i);
		} finally {
			if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = prevKey;
			if (prevSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET;
			else process.env.LH_DESKTOP_API_SECRET = prevSecret;
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("F-02: WebP EXIF parser terminates cleanly on negative signed chunkSize (0xfffffff8)", () => {
		// RIFF <len> WEBP BAD! <0xfffffff8>
		const buf = new Uint8Array([
			0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
			0x57, 0x45, 0x42, 0x50,
			0x42, 0x41, 0x44, 0x21,
			0xf8, 0xff, 0xff, 0xff,
		]);
		const started = Date.now();
		assert.equal(getExifOrientation(buf), 1);
		assert.ok(Date.now() - started < 50);
	});

	it("F-01: safe-fetch and net-guard block hex/expanded IPv4-mapped IPv6 and metadata IPs", () => {
		for (const ip of ["169.254.169.254", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "0:0:0:0:0:ffff:127.0.0.1"]) {
			assert.equal(isPublicAddress(ip), false, `safe-fetch should reject ${ip}`);
			assert.equal(isBlockedAddress(ip), true, `net-guard should block ${ip}`);
		}
		assert.equal(isPublicAddress("::ffff:8.8.8.8"), true);
	});

	it("STOR-01: authStore.setAuthVar throws on corrupt auth.json without overwriting bytes", () => {
		const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "w3-auth-"));
		try {
			const authFile = path.join(tmpData, "auth.json");
			const corrupt = "{broken json";
			fs.writeFileSync(authFile, corrupt, "utf8");
			const script = `
				import assert from "node:assert/strict";
				import { authStore } from "./src/store/auth.ts";
				assert.throws(() => authStore.setAuthVar("OPENAI_API_KEY", "sk-new"), /corrupt/i);
			`;
			execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
				cwd: process.cwd(),
				env: { ...process.env, NODE_ENV: "test", LH_AUTH_FILE: authFile },
			});
			assert.equal(fs.readFileSync(authFile, "utf8"), corrupt);
		} finally {
			fs.rmSync(tmpData, { recursive: true, force: true });
		}
	});

	it("AO-01: anki-obsidian card store throws on corrupt JSON without wiping cards.json", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "w3-cards-"));
		try {
			const file = path.join(root, "cards.json");
			const corrupt = "{not valid json";
			fs.writeFileSync(file, corrupt, "utf8");
			const store = createAnkiCardStore(file);
			assert.throws(() => store.upsertRecords([{
				nodeId: "n1",
				sourceId: "s1",
				deck: "d",
				createdAt: "2026-01-01T00:00:00.000Z",
				cards: [{ kind: "recall", front: "q", back: "a" }],
			}]));
			assert.equal(fs.readFileSync(file, "utf8"), corrupt);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("AO-02 & AO-03: AnkiConnect query rejects injection and Obsidian YAML quotes unsafe fields", () => {
		assert.throws(() => ankiFindTagQuery('abc" OR "deck:*'));
		assert.throws(() => ankiFindTagQuery("abc\\def"));
		assert.equal(ankiFindTagQuery("node-1.a_b"), '"tag:lh::node-1.a_b"');

		const files = renderVault({
			nodes: [{
				id: "n: 1\nevil: true",
				name: "Idea",
				statement: "Body",
				aliases: [],
				provenance: [{ chatId: "c1" }],
				createdAt: "2026-01-01: bad\ninjected: 1",
			}],
			chains: [],
			topicTitle: () => "Topic",
		});
		const ideaEntry = [...files.entries()].find(([p]) => p.startsWith("Ideas/"));
		assert.ok(ideaEntry);
		assert.ok(ideaEntry[1].includes('id: "n: 1\\nevil: true"'));
		assert.ok(ideaEntry[1].includes('created: "2026-01-01: bad\\ninjected: 1"'));
	});

	it("FC-01, FC-02, FC-05: FSRS handles stability <= 0, clamps at 36500, and rejects array propositions", () => {
		const now = Date.UTC(2026, 5, 1, 12);
		const schedule = { ...scheduler.createSchedule(now), state: 2, stability: 0, difficulty: 5, last_review: now - 86_400_000 };
		const next = scheduler.rate(schedule, 3, now);
		assert.ok(Number.isFinite(next.stability) && next.stability > 0);
		assert.ok(Number.isFinite(next.due));

		const maxReview = { ...scheduler.createSchedule(now), state: 2, stability: 36500, difficulty: 1, last_review: now - 30 * 86_400_000 };
		const outcomes = scheduler.preview(maxReview, now);
		assert.deepEqual([2, 3, 4].map((r: number) => outcomes[r].scheduled_days), [36500, 36500, 36500]);

		const root = fs.mkdtempSync(path.join(os.tmpdir(), "w3-fc-"));
		try {
			fs.writeFileSync(path.join(root, "flashcards.json"), JSON.stringify({
				version: 1,
				revision: 0,
				settings: {},
				decks: [],
				propositions: [],
				reviews: [],
				batches: [],
			}));
			assert.throws(() => openStore(root), /invalid Flashcards data/i);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("RCB-01: 200-level nested <g> SVG truncates safely without RangeError", () => {
		const NS = "http://www.w3.org/2000/svg";
		class FakeNode {
			nodeType: number;
			childNodes: FakeNode[] = [];
			constructor(nodeType: number) { this.nodeType = nodeType; }
			append(child: FakeNode) { this.childNodes.push(child); }
		}
		class FakeElement extends FakeNode {
			localName: string;
			namespaceURI: string;
			attributes: Array<{ localName: string; name: string; value: string; namespaceURI: string | null }> = [];
			style = { getPropertyValue: () => "", setProperty: () => {}, removeProperty: () => "" };
			viewBox = { baseVal: { width: 10, height: 10 } };
			dataset: Record<string, string> = {};
			constructor(ns: string, tag: string) { super(1); this.namespaceURI = ns; this.localName = tag; }
			setAttribute(name: string, value: string) {
				const existing = this.attributes.find((a) => a.localName === name);
				if (existing) existing.value = value;
				else this.attributes.push({ localName: name, name, value, namespaceURI: null });
			}
			getAttribute(name: string) { return this.attributes.find((a) => a.localName === name)?.value ?? null; }
			removeAttribute(name: string) { this.attributes = this.attributes.filter((a) => a.localName !== name); }
			querySelector() { return null; }
			querySelectorAll(tag: string) {
				const out: FakeElement[] = [];
				const walk = (node: FakeNode) => {
					for (const child of node.childNodes) {
						if (child instanceof FakeElement) {
							if (child.localName === tag) out.push(child);
							walk(child);
						}
					}
				};
				walk(this);
				return out;
			}
		}
		const root = new FakeElement(NS, "svg");
		root.setAttribute("viewBox", "0 0 10 10");
		let cursor = root;
		for (let i = 0; i < 200; i++) {
			const g = new FakeElement(NS, "g");
			cursor.append(g);
			cursor = g;
		}
		cursor.append(new FakeElement(NS, "rect"));

		const prevDoc = globalThis.document;
		const prevDOMParser = globalThis.DOMParser;
		const prevNode = globalThis.Node;
		globalThis.document = {
			createElementNS: (ns: string, tag: string) => new FakeElement(ns, tag),
			createTextNode: () => new FakeNode(3),
		} as unknown as Document;
		globalThis.DOMParser = class {
			parseFromString() { return { documentElement: root, querySelector: () => null, querySelectorAll: () => [] }; }
		} as unknown as typeof DOMParser;
		globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 } as unknown as typeof Node;
		try {
			const nested = `${"<g>".repeat(200)}<rect width="1" height="1"/>${"</g>".repeat(200)}`;
			const out = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${nested}</svg>`, "test") as unknown as FakeElement;
			assert.equal(out.localName, "svg");
			assert.equal(out.querySelectorAll("g").length, 64);
		} finally {
			globalThis.document = prevDoc;
			globalThis.DOMParser = prevDOMParser;
			globalThis.Node = prevNode;
		}
	});
});
