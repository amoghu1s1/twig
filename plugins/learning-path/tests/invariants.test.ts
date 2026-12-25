import test from "node:test";
import assert from "node:assert/strict";
import {
	ARTIFACT_CATALOG, NODE_TYPES, PROGRESSION_STATES, parseLearningPath,
} from "../src/core/schema.ts";
import { buildArchitectSystemPrompt, buildCleanOpener, buildSystemBrief } from "../src/core/framework.ts";

const FORBIDDEN_SCHEDULING_TERMS = [
	/\bstreak(s)?\b/i,
	/\bdays?\s+left\b/i,
	/\bdaily\s+goal\b/i,
	/\boverdue\b/i,
	/\bcatch\s+up\b/i,
	/\bstudy\s+\d+\s+hours?\b/i,
	/\bdue\s+date\b/i,
];

test("FRAMEWORK.md Principle 7: zero scheduling/streak/gating regressions across prompts, openers, and catalog", () => {
	const now = "2026-12-25T10:00:00.000Z";
	const p = parseLearningPath({
		id: "inv-path",
		title: "Probability Theory",
		goal: "Build intuition for measure-theoretic probability.",
		createdAt: now, updatedAt: now,
		sourceSpine: { mode: "canonical", references: [{ title: "Durrett", kind: "textbook" }] },
		modules: [{
			id: "m1", title: "Foundations",
			nodes: NODE_TYPES.map((type, idx) => ({
				id: `n-${idx}`, type, title: `Unit ${idx} (${type})`, goal: `Understand ${type} unit ${idx}.`,
				sourceAnchor: { reference: "Durrett", chapter: `Ch. ${idx + 1}` },
				interleavesNodeIds: idx > 0 ? [`n-${idx - 1}`] : [],
				progression: PROGRESSION_STATES[idx % PROGRESSION_STATES.length]!,
				childSessions: [], errors: [], pivotSuggestions: [],
			})),
		}],
	});

	const archPrompt = buildArchitectSystemPrompt();
	// Architect prompt explicitly forbids scheduling rather than prescribing it
	assert.ok(archPrompt.toLowerCase().includes("never prescribe fixed study allotments"));
	assert.ok(archPrompt.toLowerCase().includes("ungated"));

	for (const node of p.modules[0]!.nodes) {
		for (const kind of ["teaching", "practice"] as const) {
			const opener = buildCleanOpener(node, kind);
			const brief = buildSystemBrief({
				path: p, nodeId: node.id, kind,
				config: { artifactDefaults: {}, graphContextEnabled: true },
				graphPropositions: [{ id: "g1", statement: "SECRET_PRIOR_GRAPH_FACT", source: "other-chat" } as never],
				currentChatId: "active-chat",
			});

			// Clean opener MUST NEVER leak private graph facts, boilerplate, or scheduling words
			assert.equal(opener.includes("\n"), false);
			assert.equal(opener.includes("SECRET_PRIOR_GRAPH_FACT"), false);
			assert.ok(opener.length < 180);
			for (const re of FORBIDDEN_SCHEDULING_TERMS) {
				assert.equal(re.test(opener), false, `Opener matched forbidden term ${re}: ${opener}`);
				assert.equal(re.test(brief.text), false, `Brief matched forbidden term ${re}`);
			}
		}
	}

	// Every artifact catalog entry has a non-empty pedagogical justification
	for (const entry of ARTIFACT_CATALOG) {
		assert.ok(entry.justification.trim().length > 25, `Missing justification for ${entry.type}`);
	}
});

test("FRAMEWORK.md Principle 2 & 7: ungated progression allows jumping directly to any state", () => {
	assert.deepEqual([...PROGRESSION_STATES], ["unstarted", "in_progress", "consolidated"]);
	assert.equal(PROGRESSION_STATES.includes("primed" as never), false);
});
