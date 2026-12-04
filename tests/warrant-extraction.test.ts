import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import { PATHS } from "../config.ts";
import { createExtractionPipeline } from "../src/agent/subagents/extraction.ts";
import type {
	CoverageEntry,
	GraphChain,
	GraphNode,
	NotesSource,
	PlanTree,
	SessionCheckpoint,
} from "../src/core/contracts.ts";
import { coverageOf } from "../src/core/coverage.ts";
import { newMessageId, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import type { GraphStore } from "../src/core/ports.ts";
import { foldWarrantLedger } from "../src/core/warrant.ts";
import { triggerExtraction } from "../src/server/turn-service.ts";
import { chatStore } from "../src/store/chats.ts";

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* ignore */
		}
	}
});

function memoryGraphStore(): GraphStore {
	const nodes: GraphNode[] = [];
	const chains: GraphChain[] = [];
	const checkpoints: SessionCheckpoint[] = [];
	const coverage: CoverageEntry[] = [];
	const sources = new Map<string, NotesSource>();
	const positions = new Map<string, { x: number; y: number }>();
	return {
		appendNode: (n: GraphNode) => void nodes.push(n),
		readNodes: () => nodes.map((n) => ({ ...n })),
		appendChain: (c: GraphChain) => void chains.push(c),
		readChains: () => chains.map((c) => ({ ...c })),
		appendCheckpoint: (c: SessionCheckpoint) => void checkpoints.push(c),
		readCheckpoints: () => checkpoints.map((c) => ({ ...c })),
		appendCoverage: (e: CoverageEntry) => void coverage.push({ ...e }),
		readCoverage: () => coverage.map((e) => ({ ...e })),
		upsertSource: (s: NotesSource) => void sources.set(s.id, s),
		readSources: () => [...sources.values()],
		deleteSources: (ids: ReadonlySet<string>) => [...ids].reduce((c, id) => c + Number(sources.delete(id)), 0),
		appendSourceUsage: () => {},
		readPositions: () => Object.fromEntries([...positions]),
		writePositions: () => {},
		rewriteLedgers: () => {},
	} as unknown as GraphStore;
}

const LONG_PROSE = Array.from({ length: 40 }, () => "Every orthogonal matrix preserves Euclidean inner products and lengths.").join(" ");

const submitFindings = (messageId: string) =>
	fauxAssistantMessage(
		[
			fauxToolCall(
				"submit_findings",
				{
					propositions: [
						{ id: "p1", name: "Orthogonality", statement: "Q^T Q = I preserves lengths.", aliases: [], messageId },
					],
					chains: [],
				} as unknown as ToolCall["arguments"],
				{ id: "ef1" },
			),
		],
		{ stopReason: "toolUse" },
	);
const submitReview = () =>
	fauxAssistantMessage(
		[fauxToolCall("submit_review", { links: [] } as unknown as ToolCall["arguments"], { id: "rv1" })],
		{ stopReason: "toolUse" },
	);

describe("warrant-gated background Graph extraction", () => {
	it("buffers unchecked/missed node prose on automatic triggerExtraction until a non-fragile check passes, while manual runExtraction stays unrestricted", async () => {
		const chat = chatStore.createChat("Warrant Extraction Test");
		createdChats.push(chat.id);
		const tree: PlanTree = {
			nodes: [{ id: "ortho", title: "Orthogonal Matrices" }],
			edges: [],
			version: 1,
		};
		chatStore.saveTree(chat.id, tree);

		const messages: LhMessage[] = [
			newUserMessage("Teach me orthogonal matrices"),
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 1,
				content: [{ type: "toolCall", id: "pd", name: "probe_done", arguments: { assessment: { strands: [{ strand: "ortho", assessment: "new" }] } } }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 2 },
			{
				id: newMessageId(),
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 3,
				content: [{ type: "toolCall", id: "pi", name: "plan_init", arguments: {} }],
			},
			{ id: newMessageId(), role: "toolResult", toolCallId: "pi", toolName: "plan_init", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 4 },
			newUserMessage("Confirm plan"),
			{
				id: "m_ortho_fail",
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 5,
				content: [
					{ type: "text", text: LONG_PROSE },
					{ type: "toolCall", id: "q1", name: "quiz", arguments: { type: "check", nodeId: "ortho", question: "Q?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" } },
				],
			},
			{
				id: newMessageId(),
				role: "toolResult",
				toolCallId: "q1",
				toolName: "quiz",
				content: [{ type: "text", text: "dontKnow" }],
				details: { kind: "quiz", questionText: "Q?", dontKnow: true, correct: false, answers: [], answeredAt: "t" },
				isError: false,
				timestamp: 6,
			},
		];
		chatStore.saveMessages(chat.id, messages);

		const gs = memoryGraphStore();
		const ledgerRepairing = foldWarrantLedger(messages, tree);
		assert.equal(ledgerRepairing.nodes.get("ortho")?.warrant, "repairing");
		const gatedCov = coverageOf(messages, gs.readCoverage(), chat.id, { eligibleMessageIds: ledgerRepairing.warrantedMessageIds });
		assert.equal(gatedCov.uncoveredCount, 0, "automatic extraction skips prose while ortho is repairing");

		// Manual triggerExtraction equivalent vs background triggerExtraction:
		const extFaux = createFauxCore({});
		const audFaux = createFauxCore({});
		extFaux.setResponses([submitFindings("m_ortho_fail")]);
		audFaux.setResponses([submitReview()]);
		const pipeline = createExtractionPipeline({
			chatStore,
			graphStore: gs,
			extractor: { model: extFaux.getModel(), streamFn: extFaux.streamSimple },
			auditor: { model: audFaux.getModel(), streamFn: audFaux.streamSimple },
		});

		// Background auto-trigger with NODE_ENV !== test runs nothing when threshold isn't met on eligible messages
		const env = process.env as Record<string, string | undefined>;
		const prevEnv = env.NODE_ENV;
		env.NODE_ENV = "development";
		try {
			triggerExtraction({ chatStore, graphStore: gs }, pipeline, chat.id, 10);
			await new Promise((r) => setTimeout(r, 40));
		} finally {
			env.NODE_ENV = prevEnv;
		}
		assert.equal(gs.readNodes().length, 0, "auto triggerExtraction extracts 0 nodes when node is repairing");

		// Now learner passes reinforcing check -> ortho becomes warranted and auto triggerExtraction runs!
		const passedMsgs: LhMessage[] = [
			...messages,
			{
				id: "m_ortho_pass",
				role: "assistant",
				api: "faux",
				provider: "faux",
				model: "faux",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 7,
				content: [
					{ type: "text", text: "Let's check again: $Q^T Q = I$." },
					{ type: "toolCall", id: "q2", name: "quiz", arguments: { type: "check", nodeId: "ortho", question: "Q2?", options: [{ label: "A" }, { label: "B" }], explanation: "E", correctAnswer: "A" } },
				],
			},
			{
				id: newMessageId(),
				role: "toolResult",
				toolCallId: "q2",
				toolName: "quiz",
				content: [{ type: "text", text: "ok" }],
				details: { kind: "quiz", questionText: "Q2?", dontKnow: false, correct: true, confidence: 90, confidenceTouched: true, answers: [{ index: 1, label: "A" }], answeredAt: "t" },
				isError: false,
				timestamp: 8,
			},
		];
		chatStore.saveMessages(chat.id, passedMsgs);

		env.NODE_ENV = "development";
		try {
			triggerExtraction({ chatStore, graphStore: gs }, pipeline, chat.id, 10);
			for (let i = 0; i < 40 && gs.readNodes().length === 0; i++) {
				await new Promise((r) => setTimeout(r, 25));
			}
		} finally {
			env.NODE_ENV = prevEnv;
		}
		assert.equal(gs.readNodes().length, 1, "auto triggerExtraction extracts buffered prose once warranted");

		// Fresh store without filter: manual runExtraction(chatId) stays unrestricted even if node is repairing
		const manualGs = memoryGraphStore();
		chatStore.saveMessages(chat.id, messages);
		const manExt = createFauxCore({});
		const manAud = createFauxCore({});
		manExt.setResponses([submitFindings("m_ortho_fail")]);
		manAud.setResponses([submitReview()]);
		const manualPipeline = createExtractionPipeline({
			chatStore,
			graphStore: manualGs,
			extractor: { model: manExt.getModel(), streamFn: manExt.streamSimple },
			auditor: { model: manAud.getModel(), streamFn: manAud.streamSimple },
		});
		const stats = await manualPipeline.runExtraction(chat.id);
		assert.equal(stats.nodes, 1, "manual runExtraction extracts all uncovered prose regardless of warrant");
	});
});
