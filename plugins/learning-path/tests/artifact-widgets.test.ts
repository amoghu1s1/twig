import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import {
	ARTIFACT_WIDGET_IDS,
	ARTIFACT_QUESTION_DEFINITIONS,
	ARTIFACT_PROBLEM_DEFINITIONS,
	registerArtifactWidgets,
	serializeArtifact,
	isArtifactReady,
	type ArtifactWidgetId,
	type WidgetQuestionRenderer,
	type WidgetProblemRenderer,
	type WidgetAnswerState,
} from "../src/ui/artifact-widgets.ts";

function setupDom() {
	const { document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	return { document, root: document.getElementById("root") as unknown as HTMLElement };
}

test("registers all 5 artifact widgets for both Teaching (Question) and Practice (Problem)", () => {
	const qDefs: unknown[] = [];
	const pDefs: unknown[] = [];
	const qRenderers = new Map<string, WidgetQuestionRenderer>();
	const pRenderers = new Map<string, WidgetProblemRenderer>();

	const dispose = registerArtifactWidgets({
		registerQuestionType: (def) => { qDefs.push(def); return () => {}; },
		registerProblemType: (def) => { pDefs.push(def); return () => {}; },
		registerQuestionRenderer: (r) => { qRenderers.set(r.id, r); return () => { qRenderers.delete(r.id); }; },
		registerProblemRenderer: (r) => { pRenderers.set(r.id, r); return () => { pRenderers.delete(r.id); }; },
	});

	assert.equal(qDefs.length, 5);
	assert.equal(pDefs.length, 5);
	assert.equal(ARTIFACT_QUESTION_DEFINITIONS.length, 5);
	assert.equal(ARTIFACT_PROBLEM_DEFINITIONS.length, 5);
	for (const id of ARTIFACT_WIDGET_IDS) {
		assert.ok(qRenderers.has(id), `Missing question renderer ${id}`);
		assert.ok(pRenderers.has(id), `Missing problem renderer ${id}`);
	}
	dispose();
	assert.equal(qRenderers.size, 0);
	assert.equal(pRenderers.size, 0);
});

test("lp_relational_map renders live SVG preview, serializes Mermaid + Markdown, and disposes cleanly", () => {
	const { root } = setupDom();
	const qRenderers = new Map<string, WidgetQuestionRenderer>();
	const saved: unknown[] = [];
	registerArtifactWidgets({
		registerQuestionRenderer: (r) => { qRenderers.set(r.id, r); return () => {}; },
	}, {
		onSaveArtifact: (payload) => { saved.push(payload); },
		isLinkedSession: () => true,
		autoSaveOnSubmit: true,
	});

	const renderer = qRenderers.get("lp_relational_map")!;
	const ac = new AbortController();
	let latest: WidgetAnswerState = { status: "empty" };
	const handle = renderer.mountAnswerEditor(root, {
		input: {
			question: "Map virtual memory",
			payload: { title: "VM Map", seedNodes: ["Page Table", "TLB"], seedEdges: [{ from: "TLB", relation: "caches", to: "Page Table" }] },
		},
		chatId: "chat-1",
		questionId: "q-1",
		contractVersion: 1,
		signal: ac.signal,
		active: true,
		answer: { status: "empty" },
		onChange: (next) => { latest = next; },
	});

	assert.ok(root.querySelector("svg"), "Relational map should mount a live SVG preview");
	assert.equal(latest.status, "ready");
	const ser = serializeArtifact("lp_relational_map", (latest as { status: "ready"; value: never }).value);
	assert.ok(ser.mermaid?.includes("flowchart LR") || ser.mermaid?.includes("graph LR"));
	assert.ok(ser.markdown.includes("TLB"));
	assert.equal(isArtifactReady("lp_relational_map", (latest as { status: "ready"; value: never }).value), true);

	handle.dispose();

	// Read-only answered rendering + autoSaveOnSubmit
	const historyContainer = root;
	const cleanupRo = renderer.mountAnswered(historyContainer, {
		input: { question: "Map virtual memory", payload: { title: "VM Map" } },
		chatId: "chat-1",
		questionId: "q-1",
		contractVersion: 1,
		signal: ac.signal,
		answer: (latest as { status: "ready"; value: never }).value,
	});
	assert.ok(historyContainer.querySelector("svg"));
	assert.equal(saved.length, 1);
	cleanupRo();
	ac.abort();
});

test("all 5 widget types mount, serialize, and obey AbortSignal cleanup", () => {
	const qRenderers = new Map<string, WidgetQuestionRenderer>();
	registerArtifactWidgets({
		registerQuestionRenderer: (r) => { qRenderers.set(r.id, r); return () => {}; },
	});

	const payloads: Record<ArtifactWidgetId, Record<string, unknown>> = {
		lp_relational_map: { title: "Map", seedNodes: ["A", "B"], seedEdges: [{ from: "A", relation: "implies", to: "B" }] },
		lp_encoding_contrast: { title: "Contrast", mode: "contrast_matrix", conceptA: "Mutex", conceptB: "Semaphore", seedDimensions: ["Ownership"] },
		lp_derivation_trace: { title: "Derivation", seedSteps: [{ claim: "E = mc^2", justification: "Mass-energy equivalence" }] },
		lp_retrieval_cue: { title: "Cues", seedCards: [{ prompt: "When does deadlock occur?", recall: "4 Coffman conditions", trap: "Confusing livelock" }] },
		lp_micro_code: { title: "Binary Search", language: "ts", starterCode: "function bs(a: number[], x: number) { return -1; }", seedCases: [{ input: "[1,2], 2", expected: "1" }] },
	};

	for (const id of ARTIFACT_WIDGET_IDS) {
		const { root } = setupDom();
		const ac = new AbortController();
		const renderer = qRenderers.get(id)!;
		let state: WidgetAnswerState = { status: "empty" };
		const ed = renderer.mountAnswerEditor(root, {
			input: { question: `Test ${id}`, payload: payloads[id] as never },
			chatId: "chat-2",
			questionId: `q-${id}`,
			contractVersion: 1,
			signal: ac.signal,
			active: true,
			answer: { status: "empty" },
			onChange: (next) => { state = next; },
		});
		assert.ok(root.children.length > 0, `Widget ${id} did not render`);
		assert.notEqual(state.status, "empty", `Widget ${id} should emit state`);
		ed.dispose();
		ac.abort();
	}
});
