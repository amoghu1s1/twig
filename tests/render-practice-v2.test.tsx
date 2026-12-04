import assert from "node:assert/strict";
import { act } from "react";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { DEFAULT_PRACTICE_META, newGraphContextMessage, newMessageId, type LhMessage } from "@/src/core";
import { formatBlockquoteInsertion } from "@/components/chat/use-quote-router";
import { PracticeToolbar, PracticeDraftDials } from "@/components/practice-toolbar";
import { PracticeProgressStrip } from "@/components/practice-progress-strip";
import { PracticeDock } from "@/components/practice-dock";
import { PracticeCheckDock } from "@/components/practice-check-dock";
import { PracticeMatchDock } from "@/components/practice-match-dock";
import { PracticeCodeDock } from "@/components/practice-code-dock";
import { PracticeSummaryCard } from "@/components/practice-summary-card";
import { MistakesContextCard } from "@/components/mistakes-context-card";
import { GraphContextCard } from "@/components/graph-context-card";
import { MistakesPage } from "@/components/mistakes-page";
import { CardCollapseProvider, CardCollapseStore } from "@/components/card-collapse-state";
import { InteractionLayersProvider } from "@/components/interaction-layers";
import { ServerEventsProvider } from "@/components/server-events";

async function withLinkedom(fn: (ctx: { document: Document; window: Window }) => Promise<void>) {
	const dom = parseHTML("<html><body></body></html>");
	const globals = {
		window: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		IS_REACT_ACT_ENVIRONMENT: true,
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
		cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
	};
	const previous = Object.getOwnPropertyDescriptors(globalThis);
	Object.assign(globalThis, globals);
	try {
		await fn({ document: dom.document as unknown as Document, window: dom.window as unknown as Window });
	} finally {
		for (const key of Object.keys(globals)) {
			if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

describe("Practice v2 components render cleanly via SSR", () => {
	it("renders PracticeToolbar and PracticeDraftDials with all dials", () => {
		const toolbar = renderToStaticMarkup(
			<PracticeToolbar meta={DEFAULT_PRACTICE_META} onChange={() => {}} onWrapUp={() => {}} />,
		);
		assert.match(toolbar, /data-testid="practice-toolbar"/);
		assert.match(toolbar, /data-testid="practice-dial-coaching-balanced"/);
		assert.match(toolbar, /data-testid="practice-dial-verify"/);
		assert.match(toolbar, /data-testid="practice-wrap-up"/);

		const draft = renderToStaticMarkup(
			<PracticeDraftDials meta={DEFAULT_PRACTICE_META} onChange={() => {}} />,
		);
		assert.match(draft, /data-testid="practice-draft-dials"/);
		assert.match(draft, /data-testid="practice-draft-coaching-socratic"/);
	});

	it("renders PracticeProgressStrip with ledger counts", () => {
		const messages: LhMessage[] = [
			newGraphContextMessage([{ id: "n1", name: "Group order", statement: "|x| divides |G|" }], []),
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 1,
				content: [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Q", mode: "recall", target: ["n1"], modelSolution: "S" } }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "p1", toolName: "problem", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 2 },
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 3,
				content: [{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "surrendered", verdict: "Missed", rung: "R3", missClass: null, retest: true } }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "c1", toolName: "conclude", content: [{ type: "text", text: "done" }], isError: false, timestamp: 4 },
		];
		const html = renderToStaticMarkup(<PracticeProgressStrip messages={messages} />);
		assert.match(html, /data-testid="practice-progress-strip"/);
		assert.match(html, /1 problem/);
		assert.match(html, /1\/1 targets touched/);
		assert.match(html, /1 to retest/);
	});

	it("renders PracticeDock and structured docks with shared action hierarchy", () => {
		const openHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeDock
					problemCallId="call_open"
					input={{ statement: "Prove $n^2$ is even implies $n$ is even." }}
					expanded
					onExpand={() => {}}
					onSubmit={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		assert.match(openHtml, /data-testid="practice-dock"/);
		assert.match(openHtml, /Submit thinking/);
		assert.match(openHtml, /Hint/);
		assert.match(openHtml, /Show solution/);
		assert.match(openHtml, /data-testid="practice-ask"/);
		assert.match(openHtml, /data-testid="practice-attach-image"/);
		assert.match(openHtml, /data-testid="practice-attach-scratchpad"/);

		const checkHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeCheckDock
					problemCallId="call_chk"
					input={{
						statement: "Pick primes",
						mode: "recall",
						multiSelect: true,
						options: [{ label: "2" }, { label: "4" }, { label: "3" }],
						correctAnswer: ["2", "3"],
						modelSolution: "2 and 3 are prime.",
					}}
					expanded
					onExpand={() => {}}
					onSubmitStructured={() => {}}
					onAction={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		assert.match(checkHtml, /data-testid="practice-check-dock"/);
		assert.match(checkHtml, /Check answer/);
		assert.match(checkHtml, /Select all that apply/);
		assert.match(checkHtml, /data-testid="practice-ask"/);

		const matchHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeMatchDock
					problemCallId="call_mat"
					input={{
						statement: "Match categories",
						mode: "discrimination",
						categories: [{ id: "a", label: "Group" }, { id: "b", label: "Field" }],
						items: [
							{ id: "i1", prompt: "Single associative binary operation with identity and inverses" },
							{ id: "i2", prompt: "Both addition and nonzero multiplication form abelian groups" },
						],
						modelSolution: "Group axioms govern one operation; field axioms govern two.",
						correctMapping: { i1: "a", i2: "b" },
					}}
					expanded
					onExpand={() => {}}
					onSubmitStructured={() => {}}
					onAction={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		assert.match(matchHtml, /data-testid="practice-match-dock"/);
		assert.match(matchHtml, /Check matches/);
		assert.match(matchHtml, /data-testid="practice-ask"/);
		assert.equal(/border-(error|success)/.test(matchHtml), false, "PracticeMatchDock omits per-item correctness borders");

		const codeHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeCodeDock
					problemCallId="call_code"
					input={{
						statement: "Return double of x.",
						mode: "composition",
						language: "python",
						starterCode: "def double(x):\n    pass",
						modelSolution: "return x * 2",
					}}
					expanded
					onExpand={() => {}}
					onSubmitStructured={() => {}}
					onAction={() => {}}
					runtimeOverride={{ language: "python", run: async () => ({ stdout: "", timedOut: false, durationMs: 1 }) }}
				/>
			</InteractionLayersProvider>,
		);
		assert.match(codeHtml, /data-testid="practice-code-dock"/);
		assert.match(codeHtml, /Submit code/);
	});

	it("renders PracticeSummaryCard, MistakesContextCard, GraphContextCard neighbors, and MistakesPage button", () => {
		const summaryHtml = renderToStaticMarkup(
			<PracticeSummaryCard
				part={{
					type: "tool-practice_summary",
					state: "output-available",
					toolCallId: "sum1",
					input: {
						summary: "Good overall session on $dV$.",
						solid: [{ area: "Volume $dV$", note: "Solid on $\\int dV$", targets: ["n1"] }],
						needsPractice: [{ area: "Cosets", note: "Slow start", targets: ["n2"] }],
						remedialTeach: [{ area: "Normality", note: "Conceptual gap", targets: ["n3"] }],
					},
				}}
			/>,
		);
		assert.match(summaryHtml, /data-testid="practice-summary-card"/);
		assert.match(summaryHtml, /Practice these again/);
		assert.match(summaryHtml, /Start remedial Teach/);
		assert.match(summaryHtml, /katex/);

		const mistakesHtml = renderToStaticMarkup(
			<MistakesContextCard
				data={{ mistakes: [{ id: "m1", question: "Simplify -(a - b)", topic: "Rings", errorType: "signError", whatYouDid: "Dropped minus", rule: "Check signs" }] }}
			/>,
		);
		assert.match(mistakesHtml, /data-testid="mistakes-context-card"/);
		assert.match(mistakesHtml, /1 mistake/);

		const graphHtml = renderToStaticMarkup(
			<GraphContextCard
				data={{
					propositions: [{ id: "n1", name: "Picked", statement: "S1" }],
					chains: [],
					neighbors: [{ id: "n2", name: "Adjacent", statement: "S2" }],
					neighborChains: ["c1: Picked → Adjacent"],
				}}
			/>,
		);
		assert.match(graphHtml, /data-testid="graph-context-toggle"/);

		const collapseStore = new CardCollapseStore("test-mistakes-ssr");
		const mistakesPageHtml = renderToStaticMarkup(
			<ServerEventsProvider>
				<InteractionLayersProvider>
					<CardCollapseProvider store={collapseStore}>
						<MistakesPage />
					</CardCollapseProvider>
				</InteractionLayersProvider>
			</ServerEventsProvider>,
		);
		assert.match(mistakesPageHtml, /data-testid="mistakes-practice-filtered"/);
		assert.match(mistakesPageHtml, /Practice filtered/);
	});

	it("formats quotes inline for single-line inputs and multi-line for textareas", () => {
		assert.equal(formatBlockquoteInsertion("", "First\nSecond"), "> First\n> Second\n\n");
		assert.equal(formatBlockquoteInsertion("My draft", "Quote"), "My draft\n\n> Quote\n\n");
		assert.equal(formatBlockquoteInsertion("", "First\nSecond", { inline: true }), '> "First Second" ');
		assert.equal(formatBlockquoteInsertion("My draft", "Quote", { inline: true }), 'My draft > "Quote" ');
	});

	it("displays untagged retest topic labels in PracticeProgressStrip", async () => {
		const messages: LhMessage[] = [
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 1,
				content: [{ type: "toolCall", id: "p_topic", name: "problem", arguments: { statement: "Find 7^-1 mod 11", mode: "recall", topic: "modular inverse", modelSolution: "8" } }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "p_topic", toolName: "problem", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 2 },
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 3,
				content: [{ type: "toolCall", id: "c_topic", name: "conclude", arguments: { outcome: "movedOn", verdict: "Revisit", rung: "R1", missClass: null, retest: true } }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "c_topic", toolName: "conclude", content: [{ type: "text", text: "done" }], isError: false, timestamp: 4 },
		];

		await withLinkedom(async ({ document }) => {
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			try {
				await act(async () => {
					root.render(<PracticeProgressStrip messages={messages} />);
				});
				const toggle = host.querySelector('[data-testid="practice-progress-toggle"]') as HTMLButtonElement | null;
				assert.ok(toggle);
				await act(async () => {
					toggle.click();
				});
				const panel = host.querySelector('[data-testid="practice-progress-panel"]');
				assert.ok(panel);
				assert.match(panel.textContent ?? "", /modular inverse/);
				assert.doesNotMatch(panel.textContent ?? "", /untagged/);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		});
	});

	it("disables Practice dock actions while busy/disabled without clearing drafts", async () => {
		const checkHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeCheckDock
					problemCallId="call_chk_busy"
					input={{
						statement: "Pick primes",
						mode: "recall",
						options: [{ label: "2" }, { label: "4" }],
						correctAnswer: "2",
						modelSolution: "2 is prime.",
					}}
					expanded
					disabled
					onExpand={() => {}}
					onSubmitStructured={() => {}}
					onAction={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		const checkDoc = parseHTML(`<html><body>${checkHtml}</body></html>`).document;
		for (const id of ["practice-more-actions", "practice-ask", "practice-hint", "practice-show-solution", "practice-send"]) {
			const btn = checkDoc.querySelector(`[data-testid="${id}"]`);
			assert.ok(btn?.hasAttribute("disabled"), `PracticeCheckDock ${id} should be disabled`);
		}

		const matchHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeMatchDock
					problemCallId="call_mat_busy"
					input={{
						statement: "Match",
						mode: "discrimination",
						categories: [{ id: "a", label: "Group" }, { id: "b", label: "Field" }],
						items: [
							{ id: "i1", prompt: "Single operation" },
							{ id: "i2", prompt: "Two operations" },
						],
						modelSolution: "Group vs field.",
						correctMapping: { i1: "a", i2: "b" },
					}}
					expanded
					disabled
					onExpand={() => {}}
					onSubmitStructured={() => {}}
					onAction={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		const matchDoc = parseHTML(`<html><body>${matchHtml}</body></html>`).document;
		for (const id of ["practice-more-actions", "practice-ask", "practice-hint", "practice-show-solution", "practice-send"]) {
			const btn = matchDoc.querySelector(`[data-testid="${id}"]`);
			assert.ok(btn?.hasAttribute("disabled"), `PracticeMatchDock ${id} should be disabled`);
		}

		const codeHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeCodeDock
					problemCallId="call_code_busy"
					input={{
						statement: "Double x",
						mode: "composition",
						language: "python",
						starterCode: "def double(x):\n    pass",
						modelSolution: "return x * 2",
					}}
					expanded
					disabled
					onExpand={() => {}}
					onSubmitStructured={() => {}}
					onAction={() => {}}
					runtimeOverride={{ language: "python", run: async () => ({ stdout: "", timedOut: false, durationMs: 1 }) }}
				/>
			</InteractionLayersProvider>,
		);
		const codeDoc = parseHTML(`<html><body>${codeHtml}</body></html>`).document;
		for (const id of ["practice-more-actions", "practice-ask", "practice-hint", "practice-show-solution", "practice-send"]) {
			const btn = codeDoc.querySelector(`[data-testid="${id}"]`);
			assert.ok(btn?.hasAttribute("disabled"), `PracticeCodeDock ${id} should be disabled`);
		}

		const openHtml = renderToStaticMarkup(
			<InteractionLayersProvider>
				<PracticeDock
					problemCallId="call_open_busy"
					input={{ statement: "Prove it." }}
					expanded
					disabled
					onExpand={() => {}}
					onSubmit={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		const openDoc = parseHTML(`<html><body>${openHtml}</body></html>`).document;
		for (const id of ["practice-more-actions", "practice-ask", "practice-hint", "practice-show-solution", "practice-send", "practice-attach-image", "practice-attach-scratchpad"]) {
			const btn = openDoc.querySelector(`[data-testid="${id}"]`);
			assert.ok(btn?.hasAttribute("disabled"), `PracticeDock ${id} should be disabled`);
		}

		await withLinkedom(async ({ document }) => {
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			const actions: string[] = [];
			let quoteHandler: ((q: string) => void) | null = null;
			try {
				await act(async () => {
					root.render(
						<InteractionLayersProvider>
							<PracticeCheckDock
								problemCallId="call_chk_quote"
								input={{
									statement: "Pick primes",
									mode: "recall",
									options: [{ label: "2" }, { label: "4" }],
									correctAnswer: "2",
									modelSolution: "2 is prime.",
								}}
								expanded
								disabled
								onExpand={() => {}}
								onSubmitStructured={() => {}}
								onAction={(action) => actions.push(action)}
								registerQuoteTarget={(fn) => {
									quoteHandler = fn;
									return () => {
										quoteHandler = null;
									};
								}}
							/>
						</InteractionLayersProvider>,
					);
				});
				assert.ok(quoteHandler);
				await act(async () => {
					quoteHandler!("line 1\nline 2");
				});
				const input = host.querySelector('[data-testid="practice-check-thinking"]') as HTMLInputElement | null;
				assert.ok(input);
				assert.equal(input.value, '> "line 1 line 2" ');

				for (const id of ["practice-ask", "practice-hint", "practice-show-solution"]) {
					const btn = host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
					assert.ok(btn);
					await act(async () => {
						btn.click();
					});
				}
				assert.deepEqual(actions, []);
				assert.equal(input.value, '> "line 1 line 2" ');
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		});
	});
});
