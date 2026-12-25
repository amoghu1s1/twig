import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	DomainValidationError, parseLearningPath, parsePluginConfig, parsePathFolder, parsePathTag,
	type LearningPath,
} from "../src/core/schema.ts";
import { openLearningPathStore, StoreError } from "../src/core/store.ts";
import { completeDraft, normalizeDraftArguments, buildSystemBrief } from "../src/core/framework.ts";
import { exportLearningPath } from "../src/core/export.ts";

function makePath(overrides: Partial<LearningPath> = {}): LearningPath {
	const now = "2026-12-25T10:00:00.000Z";
	return parseLearningPath({
		id: "path-systems-1",
		title: "Operating Systems Foundations",
		goal: "Master virtualization and concurrency from first principles.",
		createdAt: now,
		updatedAt: now,
		sourceSpine: {
			mode: "canonical",
			references: [{ title: "OSTEP", author: "Arpaci-Dusseau", kind: "textbook" }],
		},
		modules: [{
			id: "mod-1",
			title: "Virtualization",
			nodes: [
				{
					id: "n-1", type: "holistic", title: "OS Map", goal: "See how CPU and memory virtualization fit together.",
					sourceAnchor: { reference: "OSTEP", chapter: "Ch. 2" },
					interleavesNodeIds: [], progression: "consolidated",
					childSessions: [], errors: [], pivotSuggestions: [],
				},
				{
					id: "n-2", type: "concept", title: "Limited Direct Execution", goal: "Explain trap tables and kernel mode switches.",
					sourceAnchor: { reference: "OSTEP", chapter: "Ch. 6", readingId: "read-ostep-6" },
					readingId: "read-ostep-6",
					graphConceptLinks: [{ nodeId: "g-trap", label: "Trap table" }],
					interleavesNodeIds: ["n-1"], progression: "in_progress",
					childSessions: [{ chatId: "chat-1", kind: "teaching", createdAt: now, label: "LDE teaching" }],
					errors: [{
						id: "err-1", category: "misconception", summary: "Confused syscall trap with hardware interrupt.",
						resolved: false, createdAt: now,
					}],
					pivotSuggestions: [{
						id: "piv-1", status: "pending", proposalType: "contrast",
						title: "Syscalls vs Hardware Interrupts", rationale: "Persistent boundary confusion.",
						createdAt: now,
					}],
				},
			],
		}],
		tags: ["systems", "exam:os"],
		folder: "cs/systems",
		...overrides,
	});
}

test("schema strips unknown keys and validates folder/tag bounds", () => {
	const parsed = parseLearningPath({ ...makePath(), rogueKey: 123 } as unknown);
	assert.equal("rogueKey" in parsed, false);
	assert.equal(parsePathTag("systems", "tag"), "systems");
	assert.equal(parsePathFolder("cs/systems/os", "folder"), "cs/systems/os");
	assert.throws(() => parsePathFolder("cs//os", "folder"), DomainValidationError);
	assert.throws(() => parsePathTag("  padded ", "tag"), DomainValidationError);
	const cfg = parsePluginConfig({ artifactDefaults: { concept: "derivation_trace" }, graphContextEnabled: true });
	assert.equal(cfg.artifactDefaults.concept, "derivation_trace");
	assert.equal(cfg.graphContextEnabled, true);
});

test("store atomic writes, source sha256 dedupe, workspace verbatim notes, and traversal refusal", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-store-"));
	try {
		const store = openLearningPathStore(dir);
		const saved = store.savePath(makePath());
		assert.equal(store.paths().length, 1);
		assert.equal(store.path(saved.id)?.title, saved.title);

		const s1 = store.saveSource({ name: "ostep.md", markdown: "# Chapter 1\nVirtualization\n" });
		const s2 = store.saveSource({ name: "ostep-copy.md", markdown: "# Chapter 1\nVirtualization\n" });
		assert.equal(s1.deduplicated, false);
		assert.equal(s2.deduplicated, true);
		assert.equal(s1.reference.sourceId, s2.reference.sourceId);
		assert.equal(store.readSource(s1.reference.sourceId), "# Chapter 1\nVirtualization\n");

		const verbatim = "Line 1\n\n  * keep spaces  \n```ts\nconst x = 1;\n```\n";
		const note = store.saveWorkspaceItem(saved.id, {
			kind: "note", title: "My LDE Notes", addedBy: "learner",
			links: [{ to: "n-1", rel: "informs" }, { to: "n-2", rel: "informs" }],
		}, verbatim);
		assert.equal(store.readWorkspaceItemContent(saved.id, note.id), verbatim);
		// Rejects unknown node links on write
		assert.throws(() => store.saveWorkspaceItem(saved.id, {
			kind: "note", title: "Bad link", addedBy: "learner",
			links: [{ to: "deleted-node", rel: "informs" }],
		}, "body"), DomainValidationError);
		// Prunes dead links when a node is removed from the path
		store.savePath({
			...saved,
			modules: [{ ...saved.modules[0]!, nodes: [{ ...saved.modules[0]!.nodes[1]!, interleavesNodeIds: [] }] }],
		});
		const manifest = store.workspace(saved.id);
		assert.equal(manifest?.items[0]?.links.length, 1);
		assert.equal(manifest?.items[0]?.links[0]?.to, "n-2");

		// Traversal refusal
		assert.equal(store.path("../evil"), null);
		assert.throws(() => store.readSource("../../etc/passwd"), StoreError);

		// Deterministic export preserves verbatim workspace note
		const md = exportLearningPath(saved, "markdown", undefined, [{ item: note, content: verbatim }]);
		assert.ok(md.content.includes("My LDE Notes"));
		assert.ok(md.content.includes("const x = 1;"));
		const js = exportLearningPath(saved, "json");
		assert.equal(JSON.parse(js.content).id, saved.id);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("completeDraft heals stringified nested args and preserves all learner state on refinement", () => {
	const existing = makePath();
	const stringified = normalizeDraftArguments({
		path: JSON.stringify({
			id: existing.id,
			title: "Operating Systems Foundations (Refined)",
			goal: existing.goal,
			sourceSpine: existing.sourceSpine,
			modules: [{
				id: "mod-1",
				title: "Virtualization",
				nodes: [
					{ id: "n-1", type: "holistic", title: "OS Map", goal: "Updated goal", sourceAnchor: { reference: "OSTEP", chapter: "Ch. 2" } },
					{ id: "n-2", type: "concept", title: "Limited Direct Execution", goal: "Updated LDE goal", sourceAnchor: { reference: "OSTEP", chapter: "Ch. 6" } },
					{ type: "skill", title: "Reading Strace", goal: "Trace real syscalls.", sourceAnchor: { reference: "OSTEP", chapter: "Ch. 6" } },
				],
			}],
		}),
	});
	const completed = parseLearningPath(completeDraft(stringified, existing, "arch-chat-1"));
	const n2 = completed.modules[0]!.nodes[1]!;
	const n3 = completed.modules[0]!.nodes[2]!;
	assert.equal(n2.progression, "in_progress");
	assert.equal(n2.childSessions.length, 1);
	assert.equal(n2.errors.length, 1);
	assert.equal(n2.pivotSuggestions.length, 1);
	assert.equal(n2.readingId, "read-ostep-6");
	assert.deepEqual(n2.graphConceptLinks, [{ nodeId: "g-trap", label: "Trap table" }]);
	assert.equal(completed.folder, "cs/systems");
	assert.deepEqual(completed.tags, ["systems", "exam:os"]);
	assert.equal(n3.progression, "unstarted");
	assert.ok(n3.interleavesNodeIds.includes("n-2"));
});

test("buildSystemBrief includes watchpoints, linked reading, workspace titles-only, and private graph recall", () => {
	const p = makePath();
	const res = buildSystemBrief({
		path: p,
		nodeId: "n-2",
		kind: "teaching",
		config: { artifactDefaults: {}, graphContextEnabled: true },
		linkedReading: { id: "read-ostep-6", title: "OSTEP Ch. 6 Reading" },
		workspace: {
			schemaVersion: 1, pathId: p.id, updatedAt: p.updatedAt,
			items: [{
				id: "11111111-1111-4111-8111-111111111111", kind: "note", title: "Trap Table Sketch",
				addedAt: p.updatedAt, addedBy: "learner", links: [{ to: "n-2", rel: "informs" }],
			}],
		},
		graphPropositions: [{
			id: "g-trap", statement: "The OS initializes the trap table at boot time in kernel mode.",
			source: "chat-other", aliases: ["IDT"],
		} as never],
		currentChatId: "chat-current",
	});
	assert.ok(res.text.includes("OSTEP Ch. 6 Reading"));
	assert.ok(res.text.includes("Trap Table Sketch"));
	assert.ok(res.text.includes("Confused syscall trap"));
	assert.ok(res.text.includes("trap table at boot time"));
});

test("completeDraft hydrates uploaded sourceSpine variants and heals real LLM node synonyms", () => {
	const knownSources = [{
		sourceId: "08c115c5-eb31-47ac-9f41-1f85335460ae",
		name: "Modern C23.pdf",
		uploadedAt: "2026-12-25T14:37:48.768Z",
		byteSize: 1088384,
	}];

	// Variant 1: sources with fileName/title (no name/uploadedAt) + description + artifactConfig.prompt
	const p1 = completeDraft({
		title: "Modern C23 Mastery",
		goal: "Become comfortable understanding and writing C.",
		sourceSpine: {
			mode: "uploaded",
			sources: [{ sourceId: "08c115c5-eb31-47ac-9f41-1f85335460ae", fileName: "Modern C23.pdf", title: "Modern C" }],
		},
		modules: [{
			title: "Level 0: Encounter",
			nodes: [{
				type: "holistic",
				title: "How a C Program Becomes Execution",
				description: "Map how a C program compiles and runs.",
				sourceAnchor: { reference: "Modern C", chapter: "Ch. 1" },
				artifactConfig: { type: "relational_map", prompt: "Draw a map." },
			}],
		}],
	}, null, "arch-1", "2026-12-25T14:40:00.000Z", { knownSources });
	assert.equal(p1.sourceSpine.mode, "uploaded");
	assert.equal(p1.sourceSpine.sources[0]?.name, "Modern C23.pdf");
	assert.equal(p1.sourceSpine.sources[0]?.uploadedAt, "2026-12-25T14:37:48.768Z");
	assert.equal(p1.modules[0]?.nodes[0]?.goal, "Map how a C program compiles and runs.");
	assert.equal(p1.modules[0]?.nodes[0]?.artifactConfig?.instructions, "Draw a map.");

	// Variant 2: sourceIds array + summary + string sourceAnchor
	const p2 = completeDraft({
		title: "Modern C23 Mastery 2",
		goal: "Learn C memory model.",
		sourceSpine: { mode: "uploaded", sourceIds: ["08c115c5-eb31-47ac-9f41-1f85335460ae"] },
		modules: [{
			title: "Level 0",
			nodes: [{
				type: "holistic",
				title: "Anatomy of C",
				summary: "See how C grammar and compilation connect.",
				sourceAnchor: "Modern C, Level 0: Ch. 1",
			}],
		}],
	}, null, "arch-2", "2026-12-25T14:40:00.000Z", { knownSources });
	assert.equal(p2.sourceSpine.mode, "uploaded");
	assert.equal(p2.sourceSpine.sources[0]?.name, "Modern C23.pdf");
	assert.equal(p2.modules[0]?.nodes[0]?.sourceAnchor.reference, "Modern C, Level 0: Ch. 1");
});
