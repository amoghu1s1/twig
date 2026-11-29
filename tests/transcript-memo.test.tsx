import React, { act, useCallback, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import { TranscriptMessageRow } from "../components/chat/transcript-row.tsx";
import { ActivityProvider, useActivity } from "../components/activity-dock.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { GraphView } from "../components/graph-view.tsx";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";
import { BUILTIN_THEMES, DEFAULT_THEME, type GraphSnapshot, type LhViewMessage } from "../src/core/index.ts";

const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
Object.assign(globalThis, {
	window,
	document,
	Element: window.Element,
	HTMLElement: window.HTMLElement,
	Node: window.Node,
	SVGElement: window.SVGElement,
	Event: window.Event,
	CustomEvent: window.CustomEvent,
});

const roots: { root: Root; host: HTMLElement }[] = [];

async function mount(element: React.ReactElement) {
	const host = document.createElement("div") as unknown as HTMLElement;
	document.body.append(host);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => {
		root.render(element);
	});
	return host;
}

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => {
			root.unmount();
		});
		host.remove();
	}
});

describe("TranscriptMessageRow memoization", () => {
	it("skips re-rendering settled rows when tail chunks stream or unrelated parent state changes", async () => {
		const settledUser: LhViewMessage = {
			id: "u1",
			role: "user",
			parts: [{ type: "text", text: "Explain limits" }],
		};
		const settledAssistant: LhViewMessage = {
			id: "a1",
			role: "assistant",
			parts: [
				{ type: "step-start", sourceMessageId: "a1" },
				{ type: "text", text: "A limit describes behavior near a point." },
			],
		};
		const initialTail: LhViewMessage = {
			id: "a2",
			role: "assistant",
			parts: [
				{ type: "step-start", sourceMessageId: "a2" },
				{ type: "text", text: "First" },
			],
		};

		const renderCounts = new Map<string, number>();
		const settledSideEntries = new Map<number, string>([[settledAssistant.parts.length, "a1"]]);
		const tailSideEntries = new Map<number, string>([[initialTail.parts.length, "a2"]]);

		let pushTailText!: (text: string) => void;
		let bumpUnrelated!: () => void;

		function TranscriptHarness() {
			const [tail, setTail] = useState<LhViewMessage>(initialTail);
			const [unrelated, setUnrelated] = useState(0);

			pushTailText = (text: string) =>
				setTail({
					id: "a2",
					role: "assistant",
					parts: [
						{ type: "step-start", sourceMessageId: "a2" },
						{ type: "text", text },
					],
				});
			bumpUnrelated = () => setUnrelated((n) => n + 1);

			const noopEdit = useCallback((_id: string) => {}, []);
			const noopReader = useCallback(() => {}, []);
			const noopPlan = useCallback(() => {}, []);
			const noopImage = useCallback(() => {}, []);
			const noopAttachment = useCallback(() => {}, []);
			const attachments = React.useMemo(() => [], []);

			const renderSideEntry = useCallback((sourceMessageId?: string) => {
				if (!sourceMessageId) return null;
				renderCounts.set(sourceMessageId, (renderCounts.get(sourceMessageId) ?? 0) + 1);
				return <span data-testid={`side-${sourceMessageId}`} />;
			}, []);

			const messages = [settledUser, settledAssistant, tail];

			return (
				<div data-unrelated={unrelated}>
					{messages.map((m, mi) => (
						<TranscriptMessageRow
							key={m.id}
							message={m}
							chatId="chat-memo"
							isStreamingTail={mi === messages.length - 1}
							showTeachSeam={false}
							canEdit={false}
							onRequestEdit={noopEdit}
							onOpenReader={noopReader}
							onOpenPlan={noopPlan}
							onOpenImage={noopImage}
							sessionAttachments={attachments}
							onOpenAttachment={noopAttachment}
							sideEntries={m.id === "a1" ? settledSideEntries : m.id === "a2" ? tailSideEntries : undefined}
							renderSideEntry={m.role === "assistant" ? renderSideEntry : undefined}
						/>
					))}
				</div>
			);
		}

		const host = await mount(<TranscriptHarness />);
		assert.equal(renderCounts.get("a1"), 1, "settled assistant renders once initially");
		assert.equal(renderCounts.get("a2"), 1, "tail assistant renders once initially");
		const settledUserNode = host.querySelector('[data-testid="user-message"]');
		assert.ok(settledUserNode);

		// Stream 5 tail chunks
		for (const chunk of ["First chunk", "First chunk two", "First chunk three", "First chunk four", "First chunk five"]) {
			await act(async () => {
				pushTailText(chunk);
			});
		}

		assert.equal(renderCounts.get("a1"), 1, "settled assistant row did NOT re-render across 5 tail updates");
		assert.equal(renderCounts.get("a2"), 6, "tail assistant row re-rendered on each chunk");
		assert.equal(host.querySelector('[data-testid="user-message"]'), settledUserNode, "settled user DOM node preserved");

		// Unrelated parent state change
		await act(async () => {
			bumpUnrelated();
		});
		assert.equal(renderCounts.get("a1"), 1, "settled assistant row did NOT re-render on unrelated parent state");
		assert.equal(renderCounts.get("a2"), 6, "tail assistant row did NOT re-render when its props stayed identical");
	});
});

describe("ActivityProvider + GraphView status deduplication", () => {
	it("memoizes ActivityContext value and skips /api/graph/status when GraphView mounts inside ActivityProvider", async (t) => {
		const snapshot = {
			nodes: [{ id: "n1", name: "Node", statement: "Stmt", depth: 0 }],
			edges: [],
			logicalEdges: [],
			impLinks: [],
			clusters: [],
			nodeSessions: {},
			positions: { n1: { x: 0, y: 0 } },
		} as unknown as GraphSnapshot;

		let statusFetches = 0;
		let activityFetches = 0;
		const globals = {
			navigator: { maxTouchPoints: 0, userAgent: "fixture" },
			ResizeObserver: class {
				observe() {}
				disconnect() {}
			},
			Path2D: class {},
			localStorage: { getItem: () => null, setItem() {} },
			requestAnimationFrame: () => 1,
			cancelAnimationFrame: () => {},
			getComputedStyle: (element: Element) => ({
				fontFamily: "fixture-mono",
				getPropertyValue: (name: string) => (element as HTMLElement).style.getPropertyValue(name),
			}),
			fetch: async (input: unknown) => {
				switch (String(input)) {
					case "/api/activity":
						activityFetches++;
						return Response.json({
							jobs: [],
							pluginWorkers: [],
							extractions: [{ id: "run1", chatId: "c1", title: "Notes", phase: "extracting", startedAt: Date.now() }],
							readings: [],
							discussions: [],
						});
					case "/api/themes":
						return Response.json({ themes: BUILTIN_THEMES });
					case "/api/graph":
						return Response.json(snapshot);
					case "/api/graph/render-settings":
						return Response.json({});
					case "/api/graph/status":
						statusFetches++;
						return Response.json({ runs: [] });
					case "/api/graph/costs":
						return Response.json(null);
					default:
						throw new Error(`Unexpected fetch: ${input}`);
				}
			},
		};
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		for (const [k, v] of Object.entries(globals)) {
			Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
		}
		const canvasProto = Object.getPrototypeOf(document.createElement("canvas"));
		const prevCtx = Object.getOwnPropertyDescriptor(canvasProto, "getContext");
		Object.defineProperty(canvasProto, "getContext", {
			configurable: true,
			value: () => ({
				fillStyle: "#000000",
				setTransform() {},
				fillRect() {},
				getImageData: () => ({ data: [0, 0, 0, 255] }),
			}),
		});
		for (const method of ["setData", "setSettings", "setVisible", "setRegionTuning", "setPhysicsTuning"] as const) {
			t.mock.method(GraphCanvasRenderer.prototype, method, () => {});
		}

		const observedContextValues: unknown[] = [];
		const ContextProbe = React.memo(function ContextProbe() {
			const ctx = useActivity();
			observedContextValues.push(ctx);
			return <span data-has-provider={String(ctx.hasProvider)} />;
		});

		try {
			const host = await mount(
				<InteractionLayersProvider>
					<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
						<AppearanceProvider initialAppearance={{ theme: DEFAULT_THEME.id }} initialTheme={DEFAULT_THEME}>
							<ActivityProvider>
								<ContextProbe />
								<GraphView />
							</ActivityProvider>
						</AppearanceProvider>
					</ServerEventsProvider>
				</InteractionLayersProvider>,
			);

			assert.equal(activityFetches, 1, "ActivityProvider fetched /api/activity once");
			assert.equal(statusFetches, 0, "GraphView skipped /api/graph/status when mounted inside ActivityProvider");
			assert.ok(host.textContent?.includes("Notes"), "GraphView rendered extraction run from ActivityProvider feed");
			assert.equal(host.querySelector("[data-has-provider]")?.getAttribute("data-has-provider"), "true");
			assert.ok(observedContextValues.length >= 1);
		} finally {
			t.mock.restoreAll();
			if (prevCtx) Object.defineProperty(canvasProto, "getContext", prevCtx);
			else Reflect.deleteProperty(canvasProto, "getContext");
			for (const [k, d] of saved) {
				if (d) Object.defineProperty(globalThis, k, d);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});
});
