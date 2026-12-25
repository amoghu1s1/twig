import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import type { PluginFrontendContextV2, PluginToolRenderer } from "learnharness-plugin-api";
import { activate } from "../src/main.ts";
import { parseLearningPath } from "../src/core/schema.ts";

function makePath() {
	const now = "2026-12-25T10:00:00.000Z";
	return parseLearningPath({
		id: "p-1",
		title: "Distributed Systems",
		goal: "Reason cleanly about consensus and replication.",
		createdAt: now, updatedAt: now,
		sourceSpine: { mode: "canonical", references: [{ title: "DDIA", author: "Kleppmann", kind: "textbook" }] },
		folder: "cs/distributed",
		tags: ["systems"],
		modules: [{
			id: "m-1", title: "Consensus",
			nodes: [
				{
					id: "n-1", type: "holistic", title: "Fault Models", goal: "Map crash-stop vs Byzantine assumptions.",
					sourceAnchor: { reference: "DDIA", chapter: "Ch. 8" }, interleavesNodeIds: [], progression: "consolidated",
					childSessions: [], errors: [], pivotSuggestions: [],
				},
				{
					id: "n-2", type: "concept", title: "Raft Leader Election", goal: "Derive randomized election timeout safety.",
					sourceAnchor: { reference: "DDIA", chapter: "Ch. 9", readingId: "read-raft" }, readingId: "read-raft",
					interleavesNodeIds: ["n-1"], progression: "in_progress",
					childSessions: [{ chatId: "chat-raft", kind: "teaching", createdAt: now, label: "Teach: Raft" }],
					errors: [{ id: "e-1", category: "misconception", summary: "Assumed split vote needs odd nodes only.", resolved: false, createdAt: now }],
					pivotSuggestions: [{ id: "piv-1", status: "pending", proposalType: "contrast", title: "Raft vs Paxos Quorums", rationale: "Confused majority rules.", createdAt: now }],
				},
			],
		}],
	});
}

test("Path Hub mounts Library -> Path Studio -> Topology/Lanes -> Docked Inspector & openSurface collapse", async () => {
	const { document, window } = parseHTML("<!doctype html><html><body><div id='app'></div></body></html>");
	Object.defineProperty(window, "innerWidth", { value: 1440, writable: true, configurable: true });
	const container = document.getElementById("app") as unknown as HTMLElement;
	const ac = new AbortController();
	const samplePath = makePath();
	let openSurfaceCount = 0;
	let createdSessions: unknown[] = [];
	let openedSessions: string[] = [];
	const toolRenderers = new Map<string, PluginToolRenderer>();
	let mountedView: ((el: HTMLElement, sig: AbortSignal) => void | (() => void)) | null = null;

	const ctx = {
		apiVersion: 2 as const,
		manifest: { apiVersion: 2 as const, id: "learning-path", name: "Learning Paths", version: "2.0.0", minAppVersion: "0.9.0" },
		signal: ac.signal,
		cleanup: () => {},
		registerView: (v: { mount: (el: HTMLElement, sig: AbortSignal) => void | (() => void) }) => { mountedView = v.mount; return () => {}; },
		registerAction: () => () => {},
		placeAction: () => () => {},
		registerSettings: () => () => {},
		registerToolRenderer: (r: PluginToolRenderer) => { toolRenderers.set(r.toolName, r); return () => {}; },
		registerQuestionRenderer: () => () => {},
		registerProblemRenderer: () => () => {},
		onNotification: () => () => {},
		onAppEvent: () => () => {},
		onResync: () => () => {},
		async *stream() { /* no-op stream */ },
		call: async (name: string, input: Record<string, unknown>) => {
			if (name === "paths.list") return { paths: [samplePath] };
			if (name === "paths.get") return { path: samplePath, workspace: { schemaVersion: 1, pathId: "p-1", updatedAt: samplePath.updatedAt, items: [] } };
			if (name === "settings.get") return { config: { artifactDefaults: {} } };
			if (name === "bridge.listReadings") return { readings: [{ id: "read-raft", title: "DDIA Ch. 9 Reading" }] };
			if (name === "bridge.nodeMistakes") return { mistakes: [{ id: "m1", topic: "Quorum", summary: "Missed majority intersection" }] };
			if (name === "sessions.prepare") return { title: "Teach: Raft Leader Election", kind: input.kind, openingPrompt: 'Start teaching session for "Raft Leader Election".' };
			if (name === "sessions.link") return { path: samplePath, node: samplePath.modules[0]!.nodes[1], link: { chatId: input.chatId, kind: input.kind, createdAt: samplePath.updatedAt, label: "Teach" } };
			if (name === "architect.get") return { snapshot: null, activeChatId: null, model: null };
			return {};
		},
		app: {
			pathname: () => "/plugins/learning-path/paths",
			openHome: () => {},
			openView: () => {},
			openSettings: () => {},
			openReading: () => {},
			openMistakes: () => {},
			openSession: (id: string) => { openedSessions.push(id); },
			createSession: async (input: unknown) => { createdSessions.push(input); return { chatId: "chat-new-1" }; },
		},
		documents: { toMarkdown: async () => ({ markdown: "# Doc" }) },
		ui: {
			mountKnowledgePicker: () => ({ update: () => {}, dispose: () => {} }),
			mountMarkdown: (el: HTMLElement, props: { text: string }) => { el.textContent = props.text; return { update: () => {}, dispose: () => {} }; },
			mountStandardComposer: () => ({ update: () => {}, dispose: () => {} }),
			mountSettingsRows: () => ({ update: () => {}, dispose: () => {} }),
			openDialog: () => ({ update: () => {}, dispose: () => {} }),
			openSurface: () => { openSurfaceCount++; return { update: () => {}, dispose: () => {} }; },
		},
	} as unknown as PluginFrontendContextV2;

	const dispose = activate(ctx);
	assert.ok(mountedView, "View should be registered");
	assert.ok(toolRenderers.has("learning_path_search_graph"));

	// Verify graph search tool renderer NEVER leaks retrieved proposition text
	const cardHost = document.createElement("div") as unknown as HTMLElement;
	toolRenderers.get("learning_path_search_graph")!.mount(cardHost, {
		toolName: "learning_path_search_graph",
		status: "completed",
		input: { query: "raft" },
		result: { propositions: [{ id: "g1", statement: "SECRET_GRAPH_TEXT" }] },
		signal: ac.signal,
	} as never);
	assert.equal(cardHost.textContent?.includes("SECRET_GRAPH_TEXT"), false);

	// Mount Path Hub -> renders Library first
	const cleanupView = (mountedView as (el: HTMLElement, sig: AbortSignal) => () => void)(container, ac.signal);
	await new Promise((r) => setTimeout(r, 20));
	assert.ok(container.textContent?.includes("Distributed Systems"));
	assert.ok(container.querySelector(".lp-path-card"));

	// Click path card -> drills into Path Studio Topology Map with SVG edges + Docked Inspector
	(container.querySelector(".lp-path-card-main") as HTMLButtonElement).click();
	await new Promise((r) => setTimeout(r, 20));
	assert.ok(container.querySelector(".lp-topology-canvas"));
	assert.ok(container.querySelector(".lp-topology-edges path.lp-edge"), "Should render recorded interleaving SVG edge");
	assert.ok(container.querySelector(".lp-studio-dock"), "Desktop width should mount docked right inspector");

	// Select node n-2 -> shows pending pivot banner & launches clean Teaching session via ctx.app.createSession
	(container.querySelector('[data-node-id="n-2"]') as HTMLButtonElement).click();
	await new Promise((r) => setTimeout(r, 20));
	assert.ok(container.textContent?.includes("Raft vs Paxos Quorums"));
	const startBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Start Teaching")) as HTMLButtonElement;
	assert.ok(startBtn);
	startBtn.click();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(createdSessions.length, 1);
	assert.deepEqual(openedSessions, ["chat-new-1"]);

	// Switch to narrow viewport (<1100px) -> collapses inspector into host ctx.ui.openSurface
	Object.defineProperty(window, "innerWidth", { value: 960, writable: true, configurable: true });
	window.dispatchEvent(new window.Event("resize"));
	await new Promise((r) => setTimeout(r, 20));
	assert.ok(openSurfaceCount >= 1, "Narrow viewport should use host ctx.ui.openSurface");

	cleanupView();
	dispose();
	ac.abort();
});
