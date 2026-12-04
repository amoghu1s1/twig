import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { parsePracticeSummaryInput, repairMathForDisplay } from "@/src/core";
import { PracticeSummaryCard } from "@/components/practice-summary-card";

describe("PracticeSummaryCard & repairMathForDisplay", () => {
	it("repairs escaped/malformed math delimiters in practice summary fields", () => {
		const rawSummary = String.raw`Good work on \(\int_0^1 x\,dx\) and \\frac{1}{2}.`;
		assert.equal(repairMathForDisplay(rawSummary).includes("\\frac{1}{2}"), true);

		const parsed = parsePracticeSummaryInput({
			summary: rawSummary,
			solid: [{ area: String.raw`Volume $dV$`, note: String.raw`Evaluated \\int dV cleanly`, targets: ["n1"] }],
			needsPractice: [{ area: "Cosets", note: "Watch left vs right", targets: ["n2"] }],
			remedialTeach: [{ area: "Normality", note: "Revisit $gNg^{-1} = N$", targets: ["n3"] }],
		});
		assert.ok(parsed);
		assert.equal(parsed.solid[0]?.note.includes("\\int"), true);
		assert.equal(parsed.remedialTeach[0]?.note.includes("$gNg^{-1} = N$"), true);
	});

	it("renders PracticeSummaryCard inline without <span><div> invalid nesting and preserves KaTeX", () => {
		const html = renderToStaticMarkup(
			React.createElement(PracticeSummaryCard, {
				part: {
					type: "tool-practice_summary",
					state: "output-available",
					toolCallId: "sum_inline",
					input: {
						summary: "Recap for $dV$ and $\\int_0^1 x\\,dx$.",
						solid: [{ area: "Volume $dV$", note: "Solid on $\\int dV$", targets: ["n1"] }],
						needsPractice: [{ area: "Cosets $gH$", note: "Slow start", targets: ["n2"] }],
						remedialTeach: [{ area: "Normality", note: "Verify $gNg^{-1} = N$", targets: ["n3"] }],
					},
				},
			}),
		);

		assert.equal(/<span\b[^>]*>\s*<div\b/i.test(html), false, "no <span> wrapping <div>");
		const { document } = parseHTML(`<html><body>${html}</body></html>`);
		assert.equal(document.querySelectorAll("span div").length, 0, "no descendant <div> inside <span>");
		assert.ok(document.querySelectorAll(".katex").length >= 4, "renders KaTeX formulas");
		assert.equal(document.querySelectorAll(".katex-error").length, 0, "zero KaTeX errors");

		const items = [...document.querySelectorAll("li")];
		assert.equal(items.length, 3);
		for (const li of items) {
			const divs = [...li.querySelectorAll(":scope > div")];
			assert.equal(divs.length, 2, "area and note each render as direct div children of li");
			for (const d of divs) {
				assert.match(d.getAttribute("class") ?? "", /\binline\b/);
				assert.match(d.getAttribute("class") ?? "", /\[&_p\]:inline/);
			}
		}
	});
});
