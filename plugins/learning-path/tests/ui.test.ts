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

	// Toggle Topology -> Lanes -> Topology (regression: segmentedControl closure must refresh active state)
	const getViewBtn = (label: string) =>
		[...container.querySelectorAll('[aria-label="Path layout view"] button')].find(
			(b) => b.textContent?.trim() === label,
		) as HTMLButtonElement;
	assert.equal(getViewBtn("Topology").getAttribute("aria-pressed"), "true");
	assert.equal(getViewBtn("Lanes").getAttribute("aria-pressed"), "false");
	getViewBtn("Lanes").click();
	assert.ok(container.querySelector(".lp-lanes-board"), "Should switch to Lanes board");
	assert.equal(container.querySelector(".lp-topology-canvas"), null);
	assert.equal(getViewBtn("Lanes").getAttribute("aria-pressed"), "true");
	assert.equal(getViewBtn("Topology").getAttribute("aria-pressed"), "false");
	getViewBtn("Topology").click();
	assert.ok(container.querySelector(".lp-topology-canvas"), "Should switch back to Topology canvas");
	assert.ok(container.querySelector(".lp-topology-edges path.lp-edge"), "Should re-render Topology SVG edges");
	assert.equal(container.querySelector(".lp-lanes-board"), null);
	assert.equal(getViewBtn("Topology").getAttribute("aria-pressed"), "true");
	assert.equal(getViewBtn("Lanes").getAttribute("aria-pressed"), "false");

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

test("Architect pane preserves typed draft on model change, keeps conversation live on send, and opens created path", async () => {
	const { document, window } = parseHTML("<!doctype html><html><body><div id='app'></div></body></html>");
	Object.defineProperty(window, "innerWidth", { value: 1440, writable: true, configurable: true });
	const container = document.getElementById("app") as unknown as HTMLElement;
	const ac = new AbortController();
	const state: {
		mountedView: ((el: HTMLElement, sig: AbortSignal) => void | (() => void)) | null;
		notifListener: ((n: { topic: string; data?: unknown }) => void) | null;
		latestComposerProps: {
			composer: { value: string; onChange: (v: string) => void; onSend: () => void };
			model: { value?: { provider: string; id: string }; onChange: (m: { provider: string; id: string }) => void };
		} | null;
	} = { mountedView: null, notifListener: null, latestComposerProps: null };
	const storedPaths: ReturnType<typeof makePath>[] = [];
	const createdSnap = {
		version: 1, id: "arch-live-1", definitionId: "learning-path-architect",
		createdAt: "2026-12-25T10:00:00.000Z", updatedAt: "2026-12-25T10:00:00.000Z",
		messages: [{ role: "user", content: "Learn C23 memory management" }],
		pending: [], status: "running", acceptedInputs: [],
	};
	let archSnap: typeof createdSnap | null = null;
	let setModelCalls = 0;

	const ctx = {
		apiVersion: 2 as const,
		manifest: { apiVersion: 2 as const, id: "learning-path", name: "Learning Paths", version: "2.0.0", minAppVersion: "0.9.0" },
		signal: ac.signal,
		cleanup: () => {},
		registerView: (v: { mount: (el: HTMLElement, sig: AbortSignal) => void | (() => void) }) => { state.mountedView = v.mount; return () => {}; },
		registerAction: () => () => {},
		placeAction: () => () => {},
		registerSettings: () => () => {},
		registerToolRenderer: () => () => {},
		registerQuestionRenderer: () => () => {},
		registerProblemRenderer: () => () => {},
		onNotification: (fn: (n: { topic: string; data?: unknown }) => void) => { state.notifListener = fn; return () => {}; },
		onAppEvent: () => () => {},
		onResync: () => () => {},
		async *stream() {},
		call: async (name: string) => {
			if (name === "paths.list") return { paths: [...storedPaths] };
			if (name === "paths.get") return { path: storedPaths[0], workspace: null };
			if (name === "settings.get") return { config: { artifactDefaults: {} } };
			if (name === "architect.get") return { snapshot: archSnap, activeChatId: archSnap?.id ?? null, model: { provider: "antigravity", id: "gemini-4-neon" } };
			if (name === "architect.setModel") {
				setModelCalls++;
				state.notifListener?.({ topic: "settings-changed", data: {} });
				return { config: { artifactDefaults: {} }, activeModel: { provider: "anthropic", id: "claude-sonnet-4-5" } };
			}
			if (name === "architect.create") {
				archSnap = { ...createdSnap, messages: [], status: "idle" };
				return { snapshot: archSnap };
			}
			if (name === "architect.send") {
				archSnap = { ...createdSnap };
				return { snapshot: archSnap };
			}
			return {};
		},
		app: { pathname: () => "/plugins/learning-path/paths", openHome: () => {}, openView: () => {}, openSettings: () => {}, openReading: () => {}, openMistakes: () => {}, openSession: () => {}, createSession: async () => ({ chatId: "c1" }) },
		documents: { toMarkdown: async () => ({ markdown: "" }) },
		ui: {
			mountKnowledgePicker: () => ({ update: () => {}, dispose: () => {} }),
			mountMarkdown: (el: HTMLElement, props: { text: string }) => { el.textContent = props.text; return { update: () => {}, dispose: () => {} }; },
			mountStandardComposer: (_el: HTMLElement, props: NonNullable<typeof state.latestComposerProps>) => {
				state.latestComposerProps = props;
				return {
					update: (next: Partial<NonNullable<typeof state.latestComposerProps>>) => {
						state.latestComposerProps = { ...state.latestComposerProps!, ...next };
					},
					dispose: () => {},
				};
			},
			mountSettingsRows: () => ({ update: () => {}, dispose: () => {} }),
			openDialog: () => ({ update: () => {}, dispose: () => {} }),
			openSurface: () => ({ update: () => {}, dispose: () => {} }),
		},
	} as unknown as PluginFrontendContextV2;

	const dispose = activate(ctx);
	assert.ok(state.mountedView);
	const cleanupView = state.mountedView(container, ac.signal) as () => void;
	await new Promise((r) => setTimeout(r, 20));

	// Open New Path Architect (must NOT render dead Node/Workspace tabs before a path exists)
	const newBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("New Path")) as HTMLButtonElement;
	newBtn.click();
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(container.querySelector(".lp-dock-header"), null, "New Path solo Architect must not show dead Node/Workspace tabs");
	assert.ok(state.latestComposerProps);

	// 1. Type draft, then switch model -> draft MUST NOT be erased!
	state.latestComposerProps.composer.onChange("Learn C23 memory management");
	state.latestComposerProps.model.onChange({ provider: "anthropic", id: "claude-sonnet-4-5" });
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(setModelCalls, 1);
	assert.equal(state.latestComposerProps.composer.value, "Learn C23 memory management", "Changing model must never erase typed draft");

	// 2. Click Send -> conversation MUST stay mounted and visible ("running · 1 msg")
	state.latestComposerProps.composer.onSend();
	await new Promise((r) => setTimeout(r, 20));
	assert.ok(container.textContent?.includes("Learn C23 memory management"));
	assert.ok(container.textContent?.includes("running"), "Architect status must remain live after send");

	// 3. Architect finishes saving a path -> paths.changed auto-transitions into Path Studio with Topology Map!
	const newPath = makePath();
	storedPaths.push(newPath);
	state.notifListener?.({ topic: "paths-changed", data: { pathId: newPath.id, reason: "architect" } });
	await new Promise((r) => setTimeout(r, 30));
	assert.ok(container.querySelector(".lp-topology-canvas"), "Should auto-open Path Studio Topology Map when Architect creates path");
	assert.ok(container.textContent?.includes("Distributed Systems"));

	cleanupView();
	dispose();
	ac.abort();
});
