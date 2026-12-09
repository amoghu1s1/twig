/**
 * Touch reachability of hover-reveal affordances (review fix, 2026-12-09):
 * corner/icon buttons that only appear on `group-hover` are unreachable on
 * touch viewports. The shared pattern (components/copy-corner.tsx) keeps them
 * partly visible below `sm` (`opacity-60 … sm:opacity-0 sm:group-hover/…`),
 * adapting each site's own group name/geometry. These source pins keep the
 * fixed sites from regressing to hover-only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

const read = (p: string) => fs.readFileSync(p, "utf-8");
const count = (file: string, re: RegExp) => [...read(file).matchAll(re)].length;

describe("touch-visible affordances", () => {
	it("md-blocks copy corners + mermaid expand use the touch treatment", () => {
		const md = read("components/md-blocks.tsx");
		assert.ok(count("components/md-blocks.tsx", /touchVisible/g) >= 4, "all four CopyCorner sites opt in");
		assert.match(md, /CORNER_BUTTON_TOUCH_CLASS/, "mermaid expand uses the shared touch class");
	});

	it("calculator history copy, edit-message, side-question, and lab row actions stay reachable on touch", () => {
		assert.match(read("components/calculator/calculator-panel.tsx"), /opacity-60 focus-visible:opacity-100 focus-within:opacity-100 sm:opacity-0 sm:group-hover\/row:opacity-100/);
		assert.match(read("components/edit-message.tsx"), /opacity-60 transition-opacity hover:text-foreground focus-visible:opacity-100 focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100/);
		assert.ok(count("components/sentence-reader.tsx", /sm:group-hover\/sideblock:opacity-100/g) >= 2, "both sentence-reader ask buttons");
		assert.match(read("components/side-chat.tsx"), /opacity-60 .*sm:opacity-0 sm:group-hover\/sideblock:opacity-100/);
		assert.ok(count("components/lab/workspace-files-drawer.tsx", /sm:group-hover:opacity-100/g) >= 3, "insert/rename/delete row buttons");
	});
});
