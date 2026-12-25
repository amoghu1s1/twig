import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import { AssistantTextResponse } from "../components/ai-elements/message.tsx";
import {
	clampReaderStep,
	DEFAULT_READER_PREFS,
	latestReadablePassage,
	latestReadablePassageTarget,
	parseReaderPrefs,
	readerPassageKey,
	speechText,
	splitReaderUnits,
} from "../src/core/sentence-reader.ts";
import { alignReaderGroupAnchors, readerFontStyle } from "../components/sentence-reader.tsx";
import type { LhViewMessage, LhViewPart } from "../src/core/view.ts";

describe("readerFontStyle", () => {
	it("writes the prose-size token and leaves un-overridden tokens absent so global Appearance inherits", () => {
		const style = readerFontStyle(28) as Record<string, string | undefined>;
		assert.equal(style["--lh-prose-size"], "28px");
		assert.equal(style["--lh-prose-leading"], undefined);
		assert.equal(style["--lh-prose-letter-spacing"], undefined);
		assert.equal(style["--lh-prose-word-spacing"], undefined);
		assert.equal(style["--font-prose"], undefined);
	});

	it("emits local font and spacing tokens only when explicitly overridden", () => {
		const style = readerFontStyle(22, {
			fontFamily: "Atkinson Hyperlegible Next",
			lineHeight: 1.9,
			letterSpacing: 0.05,
			wordSpacing: 0.16,
		}) as Record<string, string | undefined>;
		assert.equal(style["--lh-prose-size"], "22px");
		assert.equal(
			style["--font-prose"],
			`"Atkinson Hyperlegible Next", var(--font-atkinson), var(--font-sans3), ui-sans-serif, system-ui, sans-serif`,
		);
		assert.equal(style["--lh-prose-leading"], "1.9");
		assert.equal(style["--lh-prose-letter-spacing"], "0.05em");
		assert.equal(style["--lh-prose-word-spacing"], "0.16em");

		const zeroSpacing = readerFontStyle(20, {
			fontFamily: "Source Sans 3",
			lineHeight: null,
			letterSpacing: 0,
			wordSpacing: 0,
		}) as Record<string, string | undefined>;
		assert.equal(zeroSpacing["--font-prose"], "var(--font-sans3), ui-sans-serif, system-ui, sans-serif");
		assert.equal(zeroSpacing["--lh-prose-leading"], undefined);
		assert.equal(zeroSpacing["--lh-prose-letter-spacing"], "normal");
		assert.equal(zeroSpacing["--lh-prose-word-spacing"], "normal");
	});
});

describe("splitReaderUnits", () => {
	it("splits a paragraph into inline sentence steps", () => {
		const u = splitReaderUnits("First idea. Second idea! Third?\n\nNew paragraph here.");
		assert.deepEqual(u.map((x) => x.markdown), ["First idea.", "Second idea!", "Third?", "New paragraph here."]);
		assert.deepEqual(u.map((x) => x.startsBlock), [true, false, false, true]);
		assert.ok(u.every((x) => x.inline));
	});

	it("never breaks inside inline math or code", () => {
		const u = splitReaderUnits("Let $x = 1.5. y$ hold. Use `a. b` too.");
		assert.deepEqual(u.map((x) => x.markdown), ["Let $x = 1.5. y$ hold.", "Use `a. b` too."]);
	});

	it("keeps fences and display math whole", () => {
		const u = splitReaderUnits("Before.\n\n```py\nx = 1.\n\ny = 2.\n```\n\n$$\na.\n\nb\n$$\n\nAfter.");
		assert.equal(u.length, 4);
		assert.ok(u[1]!.markdown.startsWith("```py") && !u[1]!.inline);
		assert.ok(u[2]!.markdown.startsWith("$$"));
	});

	it("makes headings and list items their own block steps", () => {
		const u = splitReaderUnits("## Title\n\n- one. two.\n- three");
		assert.deepEqual(u.map((x) => x.markdown), ["## Title", "- one. two.", "- three"]);
		assert.ok(u.every((x) => !x.inline));
	});

	it("segments Chinese sentences", () => {
		const u = splitReaderUnits("先按顺序数。再除掉重复。");
		assert.equal(u.length, 2);
	});

	it("empty input has no steps", () => {
		assert.deepEqual(splitReaderUnits("  \n\n "), []);
	});

	it("keeps callout blockquotes with display math and \\boxed LaTeX intact as one unit", () => {
		const md = [
			"Intro.",
			"",
			"> [!IMPORTANT]",
			"> **Cross product from determinants:**",
			"> $$\\boxed{\\mathbf{u} \\times \\mathbf{v} = \\begin{vmatrix} \\mathbf{i} & \\mathbf{j} & \\mathbf{k} \\\\ u_1 & u_2 & u_3 \\\\ v_1 & v_2 & v_3 \\end{vmatrix}}$$",
			"",
			"> [!NOTE]",
			"> $$",
			"> \\boxed{x = 1.5}",
			"> $$",
			"",
			"Look at \\[ \\boxed{y = 2.5} \\] too.",
		].join("\n");
		const u = splitReaderUnits(md);
		assert.equal(u.length, 4);
		assert.equal(u[0]!.markdown, "Intro.");
		assert.match(u[1]!.markdown, /^> \[!IMPORTANT\]\n> \*\*Cross product/);
		assert.equal(u[1]!.inline, false);
		assert.match(u[2]!.markdown, /^> \[!NOTE\]\n> \$\$\n> \\boxed\{x = 1\.5\}\n> \$\$$/);
		assert.equal(u[2]!.inline, false);
		assert.equal(u[3]!.markdown, "Look at \\[ \\boxed{y = 2.5} \\] too.");

		const calloutHtml = renderToStaticMarkup(React.createElement(AssistantTextResponse, null, u[1]!.markdown));
		assert.match(calloutHtml, /data-testid="md-callout"/);
		assert.match(calloutHtml, /class="[^"]*katex/);
		assert.doesNotMatch(calloutHtml, /\[!IMPORTANT\]/);
		assert.doesNotMatch(calloutHtml, /katex-error/);

		const overescapedUnit = splitReaderUnits("$$\\\\boxed{\\\\frac{a}{b}}$$")[0]!;
		const overescapedHtml = renderToStaticMarkup(React.createElement(AssistantTextResponse, null, overescapedUnit.markdown));
		assert.match(overescapedHtml, /class="[^"]*katex/);
		assert.doesNotMatch(overescapedHtml, /katex-error/);
	});

	it("preserves nested bullet/ordered list depths without turning 4-space sub-bullets into code blocks", () => {
		const md = ["- Outer", "  - Inner", "    - Deep", "1. Step one", "    - Nested under ordered"].join("\n");
		const u = splitReaderUnits(md);
		assert.deepEqual(u.map((x) => x.markdown), ["- Outer", "- Inner", "- Deep", "1. Step one", "- Nested under ordered"]);
		assert.deepEqual(u.map((x) => x.listDepth), [0, 1, 2, 0, 1]);
		assert.deepEqual(u.map((x) => Boolean(x.listContinuation)), [false, true, true, true, true]);
		for (const unit of u) {
			const html = renderToStaticMarkup(React.createElement(AssistantTextResponse, { mode: "static" } as never, unit.markdown));
			assert.doesNotMatch(html, /data-testid="md-code"/);
			assert.match(html, /data-streamdown="list-item"/);
		}
	});

	it("normalizes unicode bullets and keeps math, fences, and intro sentences intact around lists", () => {
		const unicode = "• First dot\n  ◦ Nested dot\n• Second dot";
		const uu = splitReaderUnits(unicode);
		assert.deepEqual(uu.map((x) => x.markdown), ["- First dot", "- Nested dot", "- Second dot"]);
		assert.deepEqual(uu.map((x) => x.listDepth), [0, 1, 0]);
		const unicodeAnchors = alignReaderGroupAnchors(unicode, "m1", "p1", uu.map((_, i) => [i]), uu);
		assert.equal(unicodeAnchors[0]!.blockIndex, unicodeAnchors[1]!.blockIndex);

		const nestedMath = "- Point one:\n  $$\n  x = 1\n  $$\n\n  Sub-detail here.\n\n- Point two";
		const nm = splitReaderUnits(nestedMath);
		assert.equal(nm.length, 2);
		assert.match(nm[0]!.markdown, /x = 1/);
		assert.match(nm[0]!.markdown, /Sub-detail here\./);
		assert.equal(nm[1]!.listContinuation, true);
		const nmHtml = renderToStaticMarkup(React.createElement(AssistantTextResponse, { mode: "static" } as never, nm[0]!.markdown));
		assert.match(nmHtml, /data-testid="md-math"/);
		assert.match(nmHtml, /data-streamdown="list-item"/);

		const introAndList = "First sentence. Second sentence:\n- Bullet A\n- Bullet B";
		const il = splitReaderUnits(introAndList);
		assert.deepEqual(il.map((x) => x.markdown), ["First sentence.", "Second sentence:", "- Bullet A", "- Bullet B"]);
		assert.deepEqual(il.map((x) => x.inline), [true, true, false, false]);
		assert.deepEqual(il.map((x) => x.startsBlock), [true, false, true, true]);
	});

	it("handles abbreviations, trailing numbered refs, escaped dollars, links, URLs, and multi-sentence bold", () => {
		const dots = "Dr. Smith checked Fig. 2. See eq. 2. Next is fine.";
		const du = splitReaderUnits(dots);
		assert.deepEqual(du.map((x) => x.markdown), ["Dr. Smith checked Fig. 2.", "See eq. 2.", "Next is fine."]);
		for (const unit of du) {
			const html = renderToStaticMarkup(React.createElement(AssistantTextResponse, { mode: "static" } as never, unit.markdown));
			assert.doesNotMatch(html, /data-streamdown="ordered-list"/);
		}

		const escapedDollars = splitReaderUnits("It costs \\$10.50 today. Next costs \\$20.00 tomorrow.");
		assert.deepEqual(escapedDollars.map((x) => x.markdown), ["It costs \\$10.50 today.", "Next costs \\$20.00 tomorrow."]);

		const links = splitReaderUnits("Visit https://example.com/v1.2/docs. Then read [this note. And more.](https://a.b/c). Done.");
		assert.deepEqual(links.map((x) => x.markdown), [
			"Visit https://example.com/v1.2/docs.",
			"Then read [this note. And more.](https://a.b/c).",
			"Done.",
		]);

		const bold = splitReaderUnits("**First sentence. Second sentence.** Third.");
		assert.deepEqual(bold.map((x) => x.markdown), ["**First sentence.**", "**Second sentence.**", "Third."]);

		const intervalHtml = renderToStaticMarkup(React.createElement(AssistantTextResponse, { mode: "static" } as never, "Range [0, 1) and [2, 3)."));
		assert.doesNotMatch(intervalHtml, /\[blocked\]/);
	});
});

describe("speechText", () => {
	it("strips markdown and replaces math/code", () => {
		assert.equal(speechText("## **Big** idea with $x^2$ and [a link](http://z)"), "Big idea with formula and a link");
		assert.equal(speechText("- item `code`"), "item code");
	});

	it("strips GitHub callout markers and \\[...\\] display math", () => {
		assert.equal(speechText("> [!IMPORTANT]\n> **Rule:**\n> $$x = 1$$"), "Rule: formula");
		assert.equal(speechText("Look at \\[ \\boxed{x = 1} \\] now."), "Look at formula now.");
	});

	it("strips task checkboxes, unicode bullets, and italic underscores without breaking snake_case", () => {
		assert.equal(speechText("- [ ] Check _alpha_ and snake_case_name"), "Check alpha and snake_case_name");
		assert.equal(speechText("• Bullet dot"), "Bullet dot");
	});
});

describe("parseReaderPrefs", () => {
	it("defaults on null or corrupt input", () => {
		assert.deepEqual(parseReaderPrefs(null), DEFAULT_READER_PREFS);
		assert.deepEqual(parseReaderPrefs("{nope"), DEFAULT_READER_PREFS);
	});

	it("the browser voice is the default — ElevenLabs is opt-in", () => {
		assert.equal(DEFAULT_READER_PREFS.cloud, false);
		const p = parseReaderPrefs(JSON.stringify({ cloud: true }));
		assert.equal(p.cloud, true);
		assert.equal(parseReaderPrefs(JSON.stringify({ cloud: "yes" })).cloud, DEFAULT_READER_PREFS.cloud);
	});

	it("clamps numbers and rejects unknown values per field", () => {
		const p = parseReaderPrefs(JSON.stringify({ style: "hide", fontSize: 99, rate: 0.1, autoRead: "yes" }));
		assert.equal(p.style, "hide");
		assert.equal(p.fontSize, 32);
		assert.equal(p.rate, 0.7);
		assert.equal(p.voice, DEFAULT_READER_PREFS.voice);
		assert.equal(p.autoRead, false);
		assert.equal(p.fontFamily, DEFAULT_READER_PREFS.fontFamily);
		assert.equal(p.lineHeight, DEFAULT_READER_PREFS.lineHeight);
		assert.equal(p.letterSpacing, DEFAULT_READER_PREFS.letterSpacing);
		assert.equal(p.wordSpacing, DEFAULT_READER_PREFS.wordSpacing);
		assert.equal(p.spotlight, DEFAULT_READER_PREFS.spotlight);
	});

	it("parses and clamps local typography overrides and spotlight backward-compatibly", () => {
		const valid = parseReaderPrefs(
			JSON.stringify({
				fontFamily: "Lexend",
				lineHeight: 1.9,
				letterSpacing: 0.054,
				wordSpacing: 0.16,
				spotlight: true,
			}),
		);
		assert.equal(valid.fontFamily, "Lexend");
		assert.equal(valid.lineHeight, 1.9);
		assert.equal(valid.letterSpacing, 0.05);
		assert.equal(valid.wordSpacing, 0.16);
		assert.equal(valid.spotlight, true);

		const clamped = parseReaderPrefs(
			JSON.stringify({
				fontFamily: "Comic Sans MS",
				lineHeight: 5,
				letterSpacing: -0.5,
				wordSpacing: 2,
				spotlight: "yes",
			}),
		);
		assert.equal(clamped.fontFamily, DEFAULT_READER_PREFS.fontFamily);
		assert.equal(clamped.lineHeight, 2.4);
		assert.equal(clamped.letterSpacing, 0);
		assert.equal(clamped.wordSpacing, 0.4);
		assert.equal(clamped.spotlight, DEFAULT_READER_PREFS.spotlight);

		const invalidNumbers = parseReaderPrefs(
			JSON.stringify({ lineHeight: "1.9", letterSpacing: null, wordSpacing: "bad" }),
		);
		assert.equal(invalidNumbers.lineHeight, DEFAULT_READER_PREFS.lineHeight);
		assert.equal(invalidNumbers.letterSpacing, null);
		assert.equal(invalidNumbers.wordSpacing, DEFAULT_READER_PREFS.wordSpacing);
	});
});

describe("latestReadablePassage — what the reader shortcut opens", () => {
	const text = (t: string, id?: string): LhViewPart => ({ type: "text", text: t, ...(id ? { id } : {}) });
	const tool: LhViewPart = { type: "tool-probe" };
	const teacher = (id: string, ...parts: LhViewPart[]): LhViewMessage => ({ id, role: "assistant", parts });
	const learner = (id: string, t: string): LhViewMessage => ({ id, role: "user", parts: [text(t)] });

	it("takes the last text part of the newest teacher message", () => {
		const messages = [teacher("a", text("old", "a-t0")), learner("u", "hi"), teacher("b", text("first", "b-t0"), tool, text("second", "b-t2"), tool)];
		assert.equal(latestReadablePassage(messages, false), "second");
		assert.deepEqual(latestReadablePassageTarget(messages, false), { text: "second", partId: "b-t2" });
	});

	it("looks past a newest message that only holds tool calls", () => {
		const messages = [teacher("a", text("the lesson")), learner("u", "ok"), teacher("b", tool)];
		assert.equal(latestReadablePassage(messages, false), "the lesson");
	});

	it("skips blank text and never reads the learner's own words", () => {
		const messages = [teacher("a", text("real")), teacher("b", text("  \n"), tool), learner("u", "mine")];
		assert.equal(latestReadablePassage(messages, false), "real");
	});

	it("returns null for no teacher text at all", () => {
		assert.equal(latestReadablePassage([], false), null);
		assert.equal(latestReadablePassage([learner("u", "hello"), teacher("a", tool)], false), null);
	});

	it("while streaming, the passage being written is not readable — and no older one stands in", () => {
		const messages = [teacher("a", text("old")), teacher("b", tool, text("being writ"))];
		assert.equal(latestReadablePassage(messages, true), null);
		assert.equal(latestReadablePassage(messages, false), "being writ");
	});

	it("while streaming, a finished passage before the live tail is still readable", () => {
		const messages = [teacher("a", text("done"), tool, text("")), learner("u", "x")];
		assert.equal(latestReadablePassage(messages, true), "done");
	});
});

describe("reader progress helpers and side-chat block alignment", () => {
	it("readerPassageKey prefers partId when provided and hashes text deterministically otherwise", () => {
		assert.equal(readerPassageKey("Hello.", "m1-t0"), "lh-reader-pos:m1-t0");
		const a = readerPassageKey("First passage.");
		const b = readerPassageKey("First passage.");
		const c = readerPassageKey("Second passage.");
		assert.match(a, /^lh-reader-pos:[0-9a-f]{8}$/);
		assert.equal(a, b);
		assert.notEqual(a, c);
	});

	it("clampReaderStep defaults to step 1 and clamps between 1 and total", () => {
		assert.equal(clampReaderStep(null, 5), 1);
		assert.equal(clampReaderStep(undefined, 5), 1);
		assert.equal(clampReaderStep(0, 5), 1);
		assert.equal(clampReaderStep(3, 5), 3);
		assert.equal(clampReaderStep(12, 5), 5);
		assert.equal(clampReaderStep(3, 0), 0);
	});

	it("alignReaderGroupAnchors aligns reader groups with Streamdown block indices", () => {
		const md = "Intro. Second sentence.\n\n- Item one\n- Item two\n\nOutro.";
		const units = splitReaderUnits(md);
		const groups: number[][] = [];
		units.forEach((u, i) => {
			if (u.startsBlock || groups.length === 0) groups.push([i]);
			else groups[groups.length - 1]!.push(i);
		});
		const anchors = alignReaderGroupAnchors(md, "msg_1", "msg_1-t0", groups, units);
		assert.equal(anchors.length, 4);
		assert.ok(anchors[0]!.blockIndex < anchors[1]!.blockIndex);
		assert.equal(anchors[1]!.blockIndex, anchors[2]!.blockIndex, "list items share Streamdown list block index");
		assert.ok(anchors[2]!.blockIndex < anchors[3]!.blockIndex);
	});
});
