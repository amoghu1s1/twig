/**
 * Pure Anki flashcard logic for the anki-obsidian v2 plugin (browser-safe).
 */

export interface PropositionLike {
	id: string;
	name: string;
	statement: string;
	aliases: string[];
	createdAt: string;
	provenance: ReadonlyArray<{ chatId: string }>;
}

export const ANKI_DECK_ROOT = "Twig";
export const DEFAULT_ANKICONNECT_URL = "http://127.0.0.1:8765";

export const ANKI_CARD_KINDS = ["recall", "why", "compose", "discriminate"] as const;
export type AnkiCardKind = (typeof ANKI_CARD_KINDS)[number];

export const ANKI_CARD_FORMATS = ["basic", "cloze", "type", "reverse"] as const;
export type AnkiCardFormat = (typeof ANKI_CARD_FORMATS)[number];

export interface AnkiCard {
	kind: AnkiCardKind;
	format?: AnkiCardFormat;
	front: string;
	back: string;
	extra?: string;
}

export interface AnkiNoteRecord {
	nodeId: string;
	sourceId: string;
	deck: string;
	cards: AnkiCard[];
	createdAt: string;
	deliveredAt?: string;
	noteIds?: number[];
	retiredAt?: string;
}

export const cardFormat = (card: Pick<AnkiCard, "format">): AnkiCardFormat => card.format ?? "basic";

export function birthSource(node: Pick<PropositionLike, "provenance">): string | undefined {
	return node.provenance[0]?.chatId;
}

export function deckName(sourceTitle: string | undefined): string {
	const title = (sourceTitle ?? "").replaceAll("::", ":").replace(/\s+/g, " ").trim();
	return `${ANKI_DECK_ROOT}::${title.length > 0 ? title : "Unsorted"}`;
}

export function deckTopic(deck: string): string {
	return deck.startsWith(`${ANKI_DECK_ROOT}::`) ? deck.slice(ANKI_DECK_ROOT.length + 2) : deck;
}

const SAFE_NODE_ID_RE = /^[A-Za-z0-9._-]+$/;

export function nodeTag(nodeId: string): string {
	return `lh::${nodeId}`;
}

export function ankiFindTagQuery(nodeId: string): string {
	if (!SAFE_NODE_ID_RE.test(nodeId)) {
		throw new Error(`Invalid nodeId for AnkiConnect search query: ${JSON.stringify(nodeId)}`);
	}
	const escaped = nodeTag(nodeId).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	return `"tag:${escaped}"`;
}

export function cardTags(record: Pick<AnkiNoteRecord, "nodeId">, card: Pick<AnkiCard, "kind" | "format">): string[] {
	return ["twig", nodeTag(record.nodeId), `lh-card::${card.kind}`, `lh-format::${cardFormat(card)}`];
}

export function ankiField(text: string): string {
	const escaped = text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
	return escaped
		.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => `\\[${tex}\\]`)
		.replace(/(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_m, tex: string) => `\\(${tex}\\)`)
		.replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, "<b>$1</b>")
		.replace(/(?<![*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![*\w])/g, "<i>$1</i>")
		.replace(/\r?\n/g, "<br>");
}

function plainAnswer(text: string): string {
	return ankiField(text.replace(/\*+/g, "")).replace(/<br>/g, " ");
}

const KIND_LABEL: Record<AnkiCardKind, string> = {
	recall: "Recall",
	why: "Why",
	compose: "Follow the reasoning",
	discriminate: "Tell apart",
};

export const ANKI_MODEL_NAMES: Record<AnkiCardFormat, string> = {
	basic: "Twig Basic",
	cloze: "Twig Cloze",
	type: "Twig Type-in",
	reverse: "Twig Reversed",
};

export const ANKI_CARD_CSS = `.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif;
  font-size: 22px;
  line-height: 1.45;
  color: #1f2328;
  background: #fbfaf7;
  text-align: center;
  padding: 24px 16px;
}
.lh-context, .lh-front, .lh-back, .lh-extra, .lh-source, .lh-type { max-width: 32em; margin-left: auto; margin-right: auto; }
.lh-context { font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #8a8f98; margin-bottom: 18px; }
.lh-kind { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #ece8df; color: #5b5f66; margin-left: 6px; }
.lh-front { font-size: 24px; font-weight: 500; }
.lh-back { font-size: 30px; font-weight: 700; color: #0b6e4f; margin-top: 6px; }
.lh-extra { font-size: 17px; color: #57606a; margin-top: 18px; }
.lh-source { font-size: 12px; color: #a0a4ab; margin-top: 22px; }
.lh-type { margin-top: 18px; }
.cloze { font-weight: 700; color: #1a6dcc; }
b { font-weight: 700; }
hr#answer { border: none; border-top: 1px solid #e3e1db; margin: 20px auto; max-width: 16em; }
#typeans { font-size: 20px; padding: 6px 10px; border: 1px solid #cfccc4; border-radius: 8px; width: 80%; max-width: 16em; }
.nightMode.card, .night_mode .card { color: #e7e7e4; background: #1d1e21; }
.nightMode .lh-kind, .night_mode .lh-kind { background: #2c2e33; color: #b9bcc2; }
.nightMode .lh-back, .night_mode .lh-back { color: #5fd3a6; }
.nightMode .lh-extra, .night_mode .lh-extra { color: #a7adb5; }
.nightMode .cloze, .night_mode .cloze { color: #7ab8ff; }
.nightMode hr#answer, .night_mode hr#answer { border-top-color: #34363b; }`;

const CONTEXT = `<div class="lh-context">{{Context}}</div>`;
const EXTRA = `{{#Extra}}<div class="lh-extra">{{Extra}}</div>{{/Extra}}`;
const SOURCE = `{{#Source}}<div class="lh-source">{{Source}}</div>{{/Source}}`;
const ANSWER_FIELDS = ["Front", "Back", "Extra", "Context", "Source"];

export interface AnkiModelDefinition {
	modelName: string;
	inOrderFields: string[];
	css: string;
	isCloze: boolean;
	cardTemplates: Array<{ Name: string; Front: string; Back: string }>;
}

export function ankiModelDefinitions(): AnkiModelDefinition[] {
	const card = (Name: string, question: string, answer: string) => ({
		Name,
		Front: `${CONTEXT}<div class="lh-front">{{${question}}}</div>`,
		Back: `{{FrontSide}}<hr id="answer"><div class="lh-back">{{${answer}}}</div>${EXTRA}${SOURCE}`,
	});
	return [
		{ modelName: ANKI_MODEL_NAMES.basic, inOrderFields: ANSWER_FIELDS, css: ANKI_CARD_CSS, isCloze: false, cardTemplates: [card("Card", "Front", "Back")] },
		{ modelName: ANKI_MODEL_NAMES.reverse, inOrderFields: ANSWER_FIELDS, css: ANKI_CARD_CSS, isCloze: false, cardTemplates: [card("Forward", "Front", "Back"), card("Backward", "Back", "Front")] },
		{
			modelName: ANKI_MODEL_NAMES.type,
			inOrderFields: ANSWER_FIELDS,
			css: ANKI_CARD_CSS,
			isCloze: false,
			cardTemplates: [{
				Name: "Card",
				Front: `${CONTEXT}<div class="lh-front">{{Front}}</div><div class="lh-type">{{type:Back}}</div>`,
				Back: `${CONTEXT}<div class="lh-front">{{Front}}</div><hr id="answer"><div class="lh-type">{{type:Back}}</div>${EXTRA}${SOURCE}`,
			}],
		},
		{
			modelName: ANKI_MODEL_NAMES.cloze,
			inOrderFields: ["Text", "Extra", "Context", "Source"],
			css: ANKI_CARD_CSS,
			isCloze: true,
			cardTemplates: [{
				Name: "Cloze",
				Front: `${CONTEXT}<div class="lh-front">{{cloze:Text}}</div>`,
				Back: `${CONTEXT}<div class="lh-front">{{cloze:Text}}</div>${EXTRA}${SOURCE}`,
			}],
		},
	];
}

export interface AnkiConnectNote {
	deckName: string;
	modelName: string;
	fields: Record<string, string>;
	tags: string[];
	options: { allowDuplicate: false; duplicateScope: "deck" };
}

function contextField(record: Pick<AnkiNoteRecord, "deck">, card: AnkiCard): string {
	return `${ankiField(deckTopic(record.deck))}<span class="lh-kind">${KIND_LABEL[card.kind]}</span>`;
}

export function toAnkiConnectNotes(record: AnkiNoteRecord, nodeName: string): AnkiConnectNote[] {
	return record.cards.map((card) => {
		const format = cardFormat(card);
		const shared = { Extra: ankiField(card.extra ?? ""), Context: contextField(record, card), Source: ankiField(nodeName) };
		const fields = format === "cloze"
			? { Text: ankiField(card.front), ...shared }
			: { Front: ankiField(card.front), Back: format === "type" ? plainAnswer(card.back) : ankiField(card.back), ...shared };
		return {
			deckName: record.deck,
			modelName: ANKI_MODEL_NAMES[format],
			fields,
			tags: cardTags(record, card),
			options: { allowDuplicate: false, duplicateScope: "deck" },
		};
	});
}

const BUILT_IN_NOTETYPE: Record<AnkiCardFormat, string> = {
	basic: "Basic",
	cloze: "Cloze",
	type: "Basic (type in the answer)",
	reverse: "Basic (and reversed card)",
};

function tsvCell(html: string): string {
	return html.replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
}

export function renderAnkiTsv(records: ReadonlyArray<AnkiNoteRecord>, nodeNames: ReadonlyMap<string, string>): string {
	const lines = ["#separator:tab", "#html:true", "#notetype column:1", "#deck column:2", "#tags column:5"];
	for (const record of records) {
		const name = nodeNames.get(record.nodeId) ?? "";
		for (const card of record.cards) {
			const format = cardFormat(card);
			const extra = [card.extra ? ankiField(card.extra) : "", `<small>${ankiField(name)} · ${ankiField(deckTopic(record.deck))}</small>`].filter(Boolean).join("<br><br>");
			const [first, second] = format === "cloze"
				? [ankiField(card.front), extra]
				: format === "type"
					? [ankiField(card.front), plainAnswer(card.back)]
					: [ankiField(card.front), `${ankiField(card.back)}<br><br>${extra}`];
			lines.push([BUILT_IN_NOTETYPE[format], record.deck, first, second, cardTags(record, card).join(" ")].map(tsvCell).join("\t"));
		}
	}
	return `${lines.join("\n")}\n`;
}

export function nodesNeedingCards<T extends { id: string }>(
	nodes: ReadonlyArray<T>,
	records: ReadonlyMap<string, AnkiNoteRecord>,
): T[] {
	return nodes.filter((node) => !records.has(node.id));
}

export function pendingRecords(records: ReadonlyMap<string, AnkiNoteRecord>): AnkiNoteRecord[] {
	return [...records.values()].filter((r) => !r.deliveredAt && !r.retiredAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
