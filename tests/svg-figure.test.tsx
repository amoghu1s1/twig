/**
 * Hand-drawn ```svg figures: the pure preparation (theme ink, namespace,
 * refusals), the markdown path (static and mounted), and the drawing rules
 * the side chat and the tutor are given.
 * (tsx uses the classic JSX transform, hence the React global shim.)
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { MarkdownCode } from "../components/md-blocks.tsx";
import { FIGURE_STAGE_INK, SVG_FIGURE_MAX_CHARS, figureDisplayWidth, prepareSvgFigure } from "../components/svg-figure.ts";
import { InlineSvgFigure, figureHint } from "../components/artifacts/inline-svg-figure.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { BUILTIN_THEMES } from "../src/core/index.ts";
import { chartSize, SessionMermaidContext } from "../components/session-overlay.tsx";
import { ChatActionsContext } from "../components/chat.tsx";

const TRIANGLE =
	'<svg viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg"><polygon points="20,180 280,180 280,20" fill="none" stroke="currentColor"/><text x="150" y="196">0.5</text></svg>';

describe("preparing a figure", () => {
	it("gives the root the theme's ink, so currentColor and unfilled text follow the theme", () => {
		const svg = prepareSvgFigure(TRIANGLE, "rgb(230, 230, 230)")!;
		assert.ok(svg.startsWith('<svg viewBox="0 0 300 200" xmlns="http://www.w3.org/2000/svg"><style>svg{color:rgb(230, 230, 230);'));
		// The root fills with the ink unless it sets a fill itself; a group's
		// own fill still reaches its children.
		assert.match(svg, /svg:not\(\[fill\]\):not\(\[style\*="fill"\]\)\{fill:currentColor\}/);
		assert.ok(svg.endsWith('<text x="150" y="196">0.5</text></svg>'), "the drawing itself is untouched");
	});

	it("adds the namespace an image needs, and tolerates a prolog, doctype or comments around it", () => {
		const source = '<?xml version="1.0"?>\n<!DOCTYPE svg>\n<!-- the unit circle -->\n<svg viewBox="0 0 10 10"><circle r="4"/></svg>\n<!-- end -->\n';
		const svg = prepareSvgFigure(source, "#eee")!;
		assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>'));
		assert.ok(svg.endsWith("<circle r=\"4\"/></svg>"));
	});

	it("shows a math-unit viewBox at a default width, a pixel one at its own", () => {
		assert.equal(figureDisplayWidth(2.4), 360);
		assert.equal(figureDisplayWidth(440), 440);
	});

	it("figureHint prefers the title, falls back to the first text labels, and truncates to ~60 chars", () => {
		assert.equal(figureHint('<svg><title>Phasor diagram</title><text>V</text></svg>'), "Phasor diagram");
		assert.equal(
			figureHint("<svg><text>Resonance &amp; Q</text><text><tspan>V</tspan>rms</text><text>\n  &#966; angle </text><text>ignored fourth</text></svg>"),
			"Resonance & Q, Vrms, φ angle",
		);
		assert.equal(figureHint("<svg><circle r='1'/></svg>"), null);
		const long = figureHint(`<svg><text>${"x".repeat(90)}</text></svg>`)!;
		assert.ok(long.length <= 58 && long.endsWith("…"), `truncated hint: ${long}`);
	});

	it("chartSize parses single-quoted, comma-separated viewBoxes, and decimal px dimensions", () => {
		assert.deepEqual(chartSize("<svg viewBox='0 0 420 260'></svg>"), { w: 420, h: 260 });
		assert.deepEqual(chartSize('<svg viewBox="0,0,420,260"></svg>'), { w: 420, h: 260 });
		assert.deepEqual(chartSize('<svg viewBox="0, 0, 420, 260"></svg>'), { w: 420, h: 260 });
		assert.deepEqual(chartSize('<svg viewBox = " -10 , -20 , 420 , 260 "></svg>'), { w: 420, h: 260 });
		assert.deepEqual(chartSize('<svg viewBox="0 0 420 260"></svg>'), { w: 420, h: 260 });
		assert.deepEqual(chartSize('<svg width="320.5px" height="160.25"></svg>'), { w: 320.5, h: 160.25 });
	});

	it("refuses anything that isn't one whole <svg> element, or is too large", () => {
		for (const source of ["", "<div>hi</div>", "<svg/>", '<svg viewBox="0 0 1 1"><circle r="1"/>', `<svg>${"x".repeat(SVG_FIGURE_MAX_CHARS)}</svg>`]) {
			assert.equal(prepareSvgFigure(source, "#eee"), null, source.slice(0, 40));
		}
	});

	it("never writes an ink that could break out of the style element", () => {
		const svg = prepareSvgFigure(TRIANGLE, "red}</style><script>")!;
		assert.ok(svg.includes(`svg{color:${FIGURE_STAGE_INK};`));
		assert.ok(!svg.includes("<script>"));
	});
});

describe("```svg fences in markdown", () => {
	it("render as a figure (a placeholder until mounted), never as code, source never leaked", () => {
		const html = renderToStaticMarkup(<MessageResponse mode="static">{`Here:\n\n\`\`\`svg\n${TRIANGLE}\n\`\`\``}</MessageResponse>);
		assert.ok(html.includes('data-testid="md-svg"'));
		assert.ok(!html.includes('data-streamdown="code-block"'));
		assert.ok(!html.includes("polygon"));
	});
});

describe("a mounted figure", () => {
	const dom = parseHTML("<html><body></body></html>");
	const saved = { ...globalThis } as Record<string, unknown>;
	let root: Root | undefined;

	async function mount(source: string, inButton = false, wrap?: (node: React.ReactNode) => React.ReactNode) {
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			MutationObserver: dom.window.MutationObserver,
			IS_REACT_ACT_ENVIRONMENT: true,
			getComputedStyle: () => ({ color: "rgb(1, 2, 3)" }),
		});
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		root = createRoot(host);
		const figure = <MarkdownCode data-block="" className="language-svg">{source}</MarkdownCode>;
		const inner = inButton ? <button type="button">{wrap ? wrap(figure) : figure}</button> : wrap ? wrap(figure) : figure;
		await act(async () => root!.render(inner));
		return host;
	}

	async function mountNode(node: React.ReactNode) {
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			MutationObserver: dom.window.MutationObserver,
			IS_REACT_ACT_ENVIRONMENT: true,
			getComputedStyle: () => ({ color: "rgb(1, 2, 3)" }),
		});
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => root!.render(node));
		return host;
	}

	async function click(el: Element) {
		await act(async () => {
			el.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
	}

	afterEach(async () => {
		await act(async () => root?.unmount());
		root = undefined;
		for (const key of ["window", "document", "Element", "HTMLElement", "MutationObserver", "getComputedStyle"]) {
			if (key in saved) (globalThis as Record<string, unknown>)[key] = saved[key];
			else delete (globalThis as Record<string, unknown>)[key];
		}
	});

	it("draws an image in the theme's ink at its natural width", async () => {
		const host = await mount(TRIANGLE);
		const img = host.querySelector("img")!;
		assert.ok(img, "the figure renders as an image");
		const svg = decodeURIComponent(img.getAttribute("src")!.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
		assert.ok(svg.includes("svg{color:rgb(1, 2, 3);"));
		assert.match(host.innerHTML, /max-width:\s*300px/);
	});

	it("has copy in its corner, but none inside a quiz option's button", async () => {
		assert.ok((await mount(TRIANGLE)).querySelector('[aria-label="Copy figure source"]'));
		await act(async () => root?.unmount());
		const host = await mount(TRIANGLE, true);
		assert.ok(host.querySelector("img"), "the figure still shows");
		assert.equal(host.querySelectorAll("button").length, 1, "no buttons nested in the option");
	});

	it("has invert + PNG download in its corner, and no escalation without chat actions", async () => {
		const host = await mount(TRIANGLE);
		const invert = host.querySelector('[data-testid="md-svg-invert"]')!;
		assert.ok(invert, "invert toggle renders");
		assert.equal(invert.getAttribute("aria-pressed"), "false");
		assert.ok(host.querySelector('[data-testid="md-svg-download"]'), "PNG download renders");
		assert.equal(host.querySelector('[data-testid="md-svg-fix"]'), null, "no Fix button without ChatActionsContext");
		assert.equal(host.querySelector('[data-testid="md-svg-demo"]'), null, "no Demo button without ChatActionsContext");
		await click(invert);
		assert.equal(invert.getAttribute("aria-pressed"), "true");
		const filtered = host.querySelector("img")!.parentElement!;
		assert.match(filtered.getAttribute("style") ?? "", /invert\(1\) hue-rotate\(180deg\)/, "the figure itself is filtered");
		const surface = filtered.parentElement!;
		assert.match(surface.getAttribute("class") ?? "", /bg-white/, "an explicit light surface sits BEHIND the filter, so theme ink inverts to dark-on-white");
		assert.match(surface.getAttribute("class") ?? "", /rounded-lg/);
		// Touch uniformity: every corner control shares the touch-visible classes.
		for (const testid of ["md-svg-invert", "md-svg-download"]) {
			assert.match(host.querySelector(`[data-testid="${testid}"]`)!.getAttribute("class") ?? "", /opacity-60/);
		}
		const copyBtn = host.querySelector('[aria-label="Copy figure source"]')!;
		assert.match(copyBtn.getAttribute("class") ?? "", /opacity-60/, "Copy shares the touch-visible treatment");
	});

	it("uses a dark invert backing on light themes so dark theme ink never vanishes white-on-white", async () => {
		const lightTheme = BUILTIN_THEMES.find((t) => t.mode === "light")!;
		const host = await mount(TRIANGLE, false, (node) => (
			<AppearanceProvider initialAppearance={{ mode: "light", theme: lightTheme.id }} initialTheme={lightTheme}>
				{node}
			</AppearanceProvider>
		));
		await click(host.querySelector('[data-testid="md-svg-invert"]')!);
		const surface = host.querySelector("img")!.parentElement!.parentElement!;
		assert.match(surface.getAttribute("class") ?? "", /bg-neutral-950/);
	});

	it("suppresses every corner button inside a quiz option's button, invert and download included", async () => {
		const host = await mount(TRIANGLE, true);
		assert.equal(host.querySelector('[data-testid="md-svg-invert"]'), null);
		assert.equal(host.querySelector('[data-testid="md-svg-download"]'), null);
		assert.equal(host.querySelector('[data-testid="md-svg-expand"]'), null);
		assert.equal(host.querySelectorAll("button").length, 1, "only the option button itself");
	});

	it("expands on the white stage in stage ink, carrying the invert state", async () => {
		let opened: { svg: string; inverted: boolean } | null = null;
		const host = await mount(TRIANGLE, false, (node) => (
			<SessionMermaidContext.Provider value={{ openMermaid: () => {}, openFigure: (svg, inverted) => void (opened = { svg, inverted }) }}>{node}</SessionMermaidContext.Provider>
		));
		assert.match(host.querySelector('[data-testid="md-svg-expand"]')!.getAttribute("class") ?? "", /opacity-60/, "Expand shares the touch-visible treatment");
		await click(host.querySelector('[data-testid="md-svg-invert"]')!);
		await click(host.querySelector('[data-testid="md-svg-expand"]')!);
		assert.ok(opened);
		assert.match((opened as { svg: string }).svg, new RegExp(`svg\\{color:${FIGURE_STAGE_INK};`));
		assert.equal((opened as { inverted: boolean }).inverted, true);
	});

	it("escalation buttons send the fix/demo prompts when chat actions are present", async () => {
		const sent: string[] = [];
		const host = await mount(TRIANGLE, false, (node) => (
			<ChatActionsContext.Provider value={{ chatId: "c1", syncFromServer: async () => {}, sendText: (t) => void sent.push(t), openSetup: () => {} }}>{node}</ChatActionsContext.Provider>
		));
		await click(host.querySelector('[data-testid="md-svg-fix"]')!);
		await click(host.querySelector('[data-testid="md-svg-demo"]')!);
		assert.deepEqual(sent, [
			'The inline figure above ("0.5") has a visual/geometry issue—please fix it or rebuild it with visual.',
			'Can you build an interactive demo for the inline figure above ("0.5") so I can sweep its parameters?',
		]);
	});

	it("the shared figure themes practice-style sources and expands (practice parity)", async () => {
		let opened: { svg: string; inverted: boolean } | null = null;
		const host = await mountNode(
			<SessionMermaidContext.Provider value={{ openMermaid: () => {}, openFigure: (svg, inverted) => void (opened = { svg, inverted }) }}>
				<InlineSvgFigure source={TRIANGLE} />
			</SessionMermaidContext.Provider>,
		);
		const img = host.querySelector("img")!;
		assert.ok(img, "practice figure renders as an image, not raw source");
		const svg = decodeURIComponent(img.getAttribute("src")!.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
		assert.ok(svg.includes("svg{color:rgb(1, 2, 3);"), "theme ink reaches the practice figure (dark-theme fix)");
		assert.match(host.innerHTML, /max-width:\s*300px/, "natural width cap applies");
		assert.equal(host.querySelector('[data-testid="md-svg-fix"]'), null, "no escalation in practice by default");
		await click(host.querySelector('[data-testid="md-svg-expand"]')!);
		assert.ok(opened, "practice figure opens fullscreen");
	});

	it("shows its source when the browser can't draw it", async () => {
		const host = await mount(TRIANGLE);
		await act(async () => {
			host.querySelector("img")!.dispatchEvent(new dom.window.Event("error"));
		});
		assert.ok(host.querySelector('[data-testid="md-svg-source"]'), "the source fallback replaces the image");
		assert.ok(!host.querySelector("img"));
	});

	it("shows the source of something that isn't an svg", async () => {
		const host = await mount("<div>not a figure</div>");
		assert.ok(host.querySelector('[data-testid="md-svg-source"]'));
	});
});

describe("drawing rules", () => {
	it("the tutor draws figures as svg, inside question text too, and never ASCII art", () => {
		const formatting = fs.readFileSync("src/agent/prompts/shared/40-formatting.md", "utf-8");
		assert.match(formatting, /write an ```svg fenced block\. It renders as a real picture, both in messages and inside question text/);
		assert.match(formatting, /Do not draw ASCII-art diagrams/);
		const demos = fs.readFileSync("src/agent/prompts/teacher/50-demos.md", "utf-8");
		assert.match(demos, /any figure inside a question, can be an inline ```svg block/);
	});

	it("svg prompt rules: no LaTeX inside svg text, pixel-scale viewBox, theme-safe, capped scope", () => {
		const formatting = fs.readFileSync("src/agent/prompts/shared/40-formatting.md", "utf-8");
		assert.match(formatting, /Never write LaTeX/);
		assert.match(formatting, /KaTeX does not run inside SVG images/);
		assert.match(formatting, /300–520 units wide/);
		assert.match(formatting, /Never draw a solid white background/);
		assert.match(formatting, /≤15 primitives/);
	});

	it("the visual ladder is labeled: chalkboard sketch, textbook plate, lab bench", () => {
		const demos = fs.readFileSync("src/agent/prompts/teacher/50-demos.md", "utf-8");
		assert.match(demos, /Chalkboard Sketch/);
		assert.match(demos, /Textbook Plate/);
		assert.match(demos, /Lab Bench/);
	});
});
