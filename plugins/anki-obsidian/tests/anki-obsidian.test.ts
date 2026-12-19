import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { ankiField, deckName, renderAnkiTsv, toAnkiConnectNotes, type AnkiNoteRecord, type PropositionLike } from "../src/anki.ts";
import { renderVault, vaultFileName } from "../src/obsidian.ts";
import { createAnkiCardStore } from "../src/store.ts";
import { cardProblem, cardWriterPrompt, givesAwayAnswer, validateCardSubmit } from "../src/card-writer.ts";

const NODES: PropositionLike[] = [
	{
		id: "n_supply",
		name: "Law of Supply",
		statement: "Higher price induces higher quantity supplied, ceteris paribus.",
		aliases: ["Supply slopes upward"],
		createdAt: "2026-01-01T00:00:00Z",
		provenance: [{ chatId: "chat_econ" }],
	},
	{
		id: "n_demand",
		name: "Law of Demand",
		statement: "Higher price induces lower quantity demanded, ceteris paribus.",
		aliases: [],
		createdAt: "2026-01-01T00:01:00Z",
		provenance: [{ chatId: "chat_econ" }],
	},
	{
		id: "n_eq",
		name: "Market Equilibrium",
		statement: "Quantity supplied equals quantity demanded at the clearing price.",
		aliases: [],
		createdAt: "2026-01-01T00:02:00Z",
		provenance: [{ chatId: "chat_econ" }],
	},
];

const CHAINS = [{ premises: ["n_supply", "n_demand"], conclusion: "n_eq" }];

describe("anki-obsidian plugin: pure Anki helpers", () => {
	it("formats decks, math delimiters, and AnkiConnect notes", () => {
		assert.equal(deckName("Econ::Micro"), "Twig::Econ:Micro");
		assert.equal(deckName(undefined), "Twig::Unsorted");
		assert.equal(ankiField("Use **$x^2$** & <tag>"), "Use <b>\\(x^2\\)</b> &amp; &lt;tag&gt;");

		const record: AnkiNoteRecord = {
			nodeId: "n_supply",
			sourceId: "chat_econ",
			deck: "Twig::Econ",
			createdAt: "2026-01-01T00:00:00Z",
			cards: [
				{ kind: "recall", format: "basic", front: "What happens to Qs when price rises?", back: "**Increases**" },
				{ kind: "recall", format: "cloze", front: "Higher price induces {{c1::higher}} quantity supplied.", back: "" },
			],
		};
		const notes = toAnkiConnectNotes(record, "Law of Supply");
		assert.equal(notes.length, 2);
		assert.equal(notes[0]!.modelName, "Twig Basic");
		assert.equal(notes[1]!.modelName, "Twig Cloze");

		const tsv = renderAnkiTsv([record], new Map([["n_supply", "Law of Supply"]]));
		assert.match(tsv, /^#separator:tab/);
		assert.match(tsv, /lh::n_supply/);
	});

	it("validates card-writer submissions and catches giveaways", () => {
		assert.equal(givesAwayAnswer("Which came first: 1980 or 1982?", "1980"), true);
		assert.equal(cardProblem({ kind: "recall", format: "cloze", front: "No gap here", back: "" }) !== null, true);
		const prompt = cardWriterPrompt([NODES[2]!], CHAINS, new Map(NODES.map((n) => [n.id, n])));
		assert.match(prompt, /Follows from \(jointly\): Law of Supply/);

		const validErr = validateCardSubmit(
			{
				propositions: [
					{
						id: "n_supply",
						cards: [{ kind: "recall", format: "basic", front: "If price rises, how does supply respond?", back: "Quantity supplied rises" }],
					},
				],
			},
			new Set(["n_supply"]),
		);
		assert.equal(validErr, null);
	});
});

describe("anki-obsidian plugin: card store", () => {
	it("round-trips and deletes records atomically", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "anki-plugin-store-"));
		try {
			const store = createAnkiCardStore(path.join(tmp, "anki", "cards.json"));
			assert.equal(store.readRecords().size, 0);
			store.upsertRecords([
				{
					nodeId: "n_supply",
					sourceId: "chat_econ",
					deck: "Twig::Econ",
					createdAt: "2026-01-01T00:00:00Z",
					cards: [{ kind: "recall", format: "basic", front: "Q", back: "A" }],
				},
			]);
			assert.equal(store.readRecords().size, 1);
			assert.equal(store.deleteRecords(["n_supply"]), 1);
			assert.equal(store.readRecords().size, 0);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("anki-obsidian plugin: pure Obsidian vault renderer", () => {
	it("renders Home.md, Topics, and Ideas with wiki links", () => {
		assert.equal(vaultFileName("A/B:C*D?"), "A B C D");
		const files = renderVault({
			nodes: NODES,
			chains: CHAINS,
			topicTitle: (id) => (id === "chat_econ" ? "Microeconomics" : undefined),
		});
		assert.ok(files.has("Home.md"));
		assert.ok(files.has("Topics/Microeconomics.md"));
		assert.ok(files.has("Ideas/Market Equilibrium.md"));
		assert.match(files.get("Ideas/Market Equilibrium.md")!, /\[\[Law of Supply\]\] \+ \[\[Law of Demand\]\]/);
	});
});
