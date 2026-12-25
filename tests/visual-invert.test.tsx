import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot, type Root } from "react-dom/client";
import { VisualOutputCard } from "../components/artifacts/visual-card.tsx";
import { ChatActionsContext } from "../components/chat.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";

const FIGURE = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#fff"/></svg>';

function installDom() {
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	const g = globalThis as Record<string, unknown>;
	g.window = dom.window;
	g.document = dom.document;
	g.HTMLElement = dom.HTMLElement;
	g.SVGElement = dom.SVGElement;
	g.Element = dom.Element;
	g.Node = dom.Node;
	g.Event = dom.Event;
	g.MouseEvent = dom.MouseEvent;
	g.IS_REACT_ACT_ENVIRONMENT = true;
	return dom;
}

describe("VisualOutputCard mid-turn contrast invert persistence", () => {
	let root: Root | null = null;
	const origFetch = globalThis.fetch;

	afterEach(async () => {
		if (root) {
			await act(async () => root?.unmount());
			root = null;
		}
		globalThis.fetch = origFetch;
	});

	it("keeps contrast inverted locally when an in-flight steer returns 400, then persists on turn-settled", async () => {
		const dom = installDom();
		const host = dom.document.createElement("div");
		dom.document.body.appendChild(host);

		let attempts = 0;
		const bodies: unknown[] = [];
		globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
			attempts++;
			bodies.push(JSON.parse(String(init?.body ?? "{}")));
			if (attempts === 1) {
				// Simulate steer not written to disk yet while turn is still streaming.
				return new Response(JSON.stringify({ error: "No demo/figure steer with that message id" }), { status: 400 });
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as typeof globalThis.fetch;

		const handlers = new Map<string, Array<(raw: string) => void>>();
		const connect = (): NotifySource => ({
			onEvent(name, cb) {
				const list = handlers.get(name) ?? [];
				list.push(cb);
				handlers.set(name, list);
			},
			onOpen() {},
			close() {},
		});

		root = createRoot(host);
		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<ServerEventsProvider connect={connect}>
						<ChatActionsContext.Provider
							value={{ chatId: "chat_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
						>
							<VisualOutputCard
								output={{ svg: FIGURE }}
								messageId="steer_job_live"
								initialInverted={false}
							/>
						</ChatActionsContext.Provider>
					</ServerEventsProvider>
				</InteractionLayersProvider>,
			);
		});

		const toggle = host.querySelector('[data-testid="toggle-invert-figure-brightness"]') as HTMLButtonElement;
		const svgBox = host.querySelector('[data-testid="visual-svg"]') as HTMLElement;
		assert.equal(toggle.getAttribute("aria-checked"), "false");

		await act(async () => {
			toggle.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
			await Promise.resolve();
			await Promise.resolve();
		});

		assert.equal(attempts, 1);
		assert.equal(toggle.getAttribute("aria-checked"), "true", "toggle stays inverted instead of snapping back off on 400");
		assert.match(svgBox.getAttribute("style") ?? "", /invert\(1\)/, "figure stays visually inverted");

		// Now turn-settled arrives (steer has landed on disk): retry persists automatically.
		await act(async () => {
			for (const cb of handlers.get("turn-settled") ?? []) cb(JSON.stringify({ chatId: "chat_1" }));
			await Promise.resolve();
			await Promise.resolve();
		});

		assert.equal(attempts, 2, "retried persistence automatically on turn-settled");
		assert.deepEqual(bodies[1], { input: { messageId: "steer_job_live", inverted: true } });
		assert.equal(toggle.getAttribute("aria-checked"), "true");
	});
});
