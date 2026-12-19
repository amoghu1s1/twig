/**
 * Card writer for the anki-obsidian v2 plugin.
 * Uses the host-provided PluginInference capability (no private app imports).
 */

import type { PluginCallPurpose, PluginInference, PluginModelSpec } from "learnharness-plugin-api";
import { ANKI_CARD_FORMATS, ANKI_CARD_KINDS, type AnkiCard, type PropositionLike } from "./anki.ts";
import type { ChainLike } from "./obsidian.ts";

export const CARD_WRITER_BATCH = 8;

export const CARD_WRITER_INSTRUCTIONS = `You write Anki flashcards for a learning application. Each proposition below is one true idea the
learner was taught; your cards make it come to mind and work later, away from the lesson, often on a
phone in a spare minute. Great cards are short, sharp and specific.

A card is a small practice demand. The idea it exercises must be INACTIVE when the card appears and
come to mind from the card's own cues, so:
- Never announce the target. Prefer a concrete cue that needs the idea over "What is <name>?".
- Never copy the proposition's statement as the question; rephrase around a fresh angle.
- One idea per card, exactly one correct answer, and each card makes sense on its own months later.
- Ask ONE thing. Never "which came first AND was national": a double question is two cards or none.
- The front must not contain the answer or the facts that decide it.

BREVITY (hard limits):
- Front: one sentence, at most 25 words. Cut set-up; keep only the cue that matters.
- Back: at most 10 words. A name, a number, a phrase. Never a paragraph.
- Extra (optional): one line, at most 20 words, shown after the answer. Leave it empty rather than restate the back.
- Put the one decisive word or phrase in **bold**. Use $…$ for math.

FORMAT, chosen per card for the content:
- cloze: a crisp fact sentence with its key term hidden as {{c1::…}}. Put the whole sentence in "front", leave "back" empty.
- type: the learner types the answer (one to three exact words or a number). Put question in "front", exact answer in "back", no formatting.
- reverse: only for a true two-way pair. Front = term, back = definition.
- basic: question and answer, for why, how, and situations.

Card kinds: recall (always), why (when conclusion of a chain), compose (when chain has 2+ premises), discriminate (near-twin case).
Write 2 to 4 cards per proposition.

Respond with ONLY a valid JSON object of the exact shape:
{
  "propositions": [
    {
      "id": "<exact proposition id>",
      "cards": [
        { "kind": "recall|why|compose|discriminate", "format": "basic|cloze|type|reverse", "front": "...", "back": "...", "extra": "..." }
      ]
    }
  ]
}`;

export interface CardSubmit {
	propositions: Array<{
		id: string;
		cards: Array<{
			kind: AnkiCard["kind"];
			format: NonNullable<AnkiCard["format"]>;
			front: string;
			back: string;
			extra?: string;
		}>;
	}>;
}

export function propositionContext(
	node: PropositionLike,
	chains: ReadonlyArray<ChainLike>,
	byId: ReadonlyMap<string, PropositionLike>,
): string {
	const label = (id: string) => {
		const n = byId.get(id);
		return n ? `${n.name}: ${n.statement}` : id;
	};
	const lines = [`[${node.id}] ${node.name}`, `Statement: ${node.statement}`];
	if (node.aliases.length > 0) lines.push(`Also phrased: ${node.aliases.join(" | ")}`);
	const concluding = chains.filter((c) => c.conclusion === node.id);
	for (const chain of concluding) lines.push(`Follows from (jointly): ${chain.premises.map(label).join(" + ")}`);
	const serving = chains.filter((c) => c.premises.includes(node.id));
	for (const chain of serving) {
		const others = chain.premises.filter((p) => p !== node.id);
		lines.push(`Helps derive: ${label(chain.conclusion)}${others.length ? ` (together with ${others.map(label).join(" + ")})` : ""}`);
	}
	return lines.join("\n");
}

export function cardWriterPrompt(
	nodes: ReadonlyArray<PropositionLike>,
	chains: ReadonlyArray<ChainLike>,
	byId: ReadonlyMap<string, PropositionLike>,
): string {
	return `PROPOSITIONS\n\n${nodes.map((n) => propositionContext(n, chains, byId)).join("\n\n")}`;
}

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
const answerTerms = (text: string) => text.toLowerCase().replace(/\*\*/g, "").match(/\d+|[a-z\u00c0-\u024f]{4,}/g) ?? [];

export function givesAwayAnswer(front: string, back: string): boolean {
	const terms = answerTerms(back);
	if (terms.length === 0) return false;
	const shown = new Set(answerTerms(front));
	return terms.every((t) => shown.has(t));
}

export function cardProblem(card: CardSubmit["propositions"][number]["cards"][number]): string | null {
	if (!(ANKI_CARD_KINDS as readonly string[]).includes(card.kind)) return `invalid card kind "${String(card.kind)}"`;
	if (!(ANKI_CARD_FORMATS as readonly string[]).includes(card.format)) return `invalid card format "${String(card.format)}"`;
	if (typeof card.front !== "string" || card.front.trim() === "") return "a card has an empty front";
	if (words(card.front) > 35) return `front too long (${words(card.front)} words, keep it under 25): "${card.front.slice(0, 60)}…"`;
	if (card.extra && words(card.extra) > 30) return "extra too long — one line, under 20 words";
	if (card.format === "cloze") {
		if (!/\{\{c\d+::[^}]+\}\}/.test(card.front)) return "a cloze card needs a {{c1::…}} gap in its front";
		return null;
	}
	if (typeof card.back !== "string" || card.back.trim() === "") return "a card has an empty back";
	if (words(card.back) > 15) return `back too long (${words(card.back)} words, keep it under 10): "${card.back.slice(0, 60)}…"`;
	if (card.format === "type" && words(card.back) > 4) return "a type-in answer must be one to three exact words";
	if (card.format !== "reverse" && givesAwayAnswer(card.front, card.back)) {
		return `the front gives the answer away ("${card.back.slice(0, 40)}" is already on the front): ask without the deciding fact`;
	}
	return null;
}

export function validateCardSubmit(value: CardSubmit, batchIds: ReadonlySet<string>): string | null {
	if (!value || !Array.isArray(value.propositions)) return "response must contain a propositions array";
	const seen = new Set<string>();
	for (const entry of value.propositions) {
		if (!entry || typeof entry.id !== "string") return "each proposition must have a string id";
		if (!batchIds.has(entry.id)) return `unknown proposition id "${entry.id}" — use the ids from the prompt verbatim`;
		if (seen.has(entry.id)) return `proposition "${entry.id}" appears twice — submit each once`;
		seen.add(entry.id);
		if (!Array.isArray(entry.cards) || entry.cards.length === 0) return `proposition "${entry.id}" must have at least one card`;
		for (const card of entry.cards) {
			const problem = cardProblem(card);
			if (problem) return `proposition "${entry.id}": ${problem}`;
		}
	}
	const missing = [...batchIds].filter((id) => !seen.has(id));
	if (missing.length > 0) return `missing cards for: ${missing.join(", ")}`;
	return null;
}

function extractJsonObject(text: string): unknown {
	const trimmed = text.trim();
	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidate = fenced ? fenced[1]!.trim() : trimmed;
	const start = candidate.indexOf("{");
	const end = candidate.lastIndexOf("}");
	if (start === -1 || end === -1 || end <= start) {
		throw new Error("Card writer did not return a JSON object");
	}
	return JSON.parse(candidate.slice(start, end + 1));
}

export async function resolveCardWriterModel(inference: PluginInference): Promise<PluginModelSpec> {
	const catalog = await inference.catalog();
	const cheap = catalog.slots?.cheap;
	if (cheap?.model?.provider && cheap.model.id) {
		return {
			provider: cheap.model.provider,
			id: cheap.model.id,
			...(cheap.thinkingLevel ? { thinkingLevel: cheap.thinkingLevel } : {}),
		};
	}
	const defaults = catalog.defaults;
	if (defaults?.model?.provider && defaults.model.id) {
		return {
			provider: defaults.model.provider,
			id: defaults.model.id,
			...(defaults.thinkingLevel ? { thinkingLevel: defaults.thinkingLevel } : {}),
		};
	}
	throw new Error("No configured model available for Anki card generation. Configure a cheap or strong model slot in Settings.");
}

export async function writeCardsWithInference(opts: {
	inference: PluginInference;
	nodes: ReadonlyArray<PropositionLike>;
	chains: ReadonlyArray<ChainLike>;
	byId: ReadonlyMap<string, PropositionLike>;
	purpose?: PluginCallPurpose;
	signal?: AbortSignal;
}): Promise<Map<string, AnkiCard[]>> {
	const model = await resolveCardWriterModel(opts.inference);
	const batchIds = new Set(opts.nodes.map((n) => n.id));
	const basePrompt = cardWriterPrompt(opts.nodes, opts.chains, opts.byId);
	let feedback: string | null = null;

	for (let attempt = 0; attempt < 2; attempt++) {
		const userText = feedback
			? `${basePrompt}\n\nYour previous response was rejected: ${feedback}\nReturn ONLY the corrected JSON object.`
			: basePrompt;
		const message = await opts.inference.complete({
			model,
			purpose: opts.purpose ?? "background",
			signal: opts.signal,
			context: {
				systemPrompt: CARD_WRITER_INSTRUCTIONS,
				messages: [{ role: "user", content: userText, timestamp: Date.now() }],
			},
		});
		if (message.stopReason === "error" || message.stopReason === "aborted") {
			throw new Error(message.errorMessage || `Card writer ${message.stopReason}`);
		}
		const text = message.content
			.filter((part): part is { type: "text"; text: string } => part.type === "text")
			.map((part) => part.text)
			.join("\n");
		let parsed: CardSubmit;
		try {
			parsed = extractJsonObject(text) as CardSubmit;
		} catch (err) {
			feedback = err instanceof Error ? err.message : String(err);
			continue;
		}
		const problem = validateCardSubmit(parsed, batchIds);
		if (problem) {
			feedback = problem;
			continue;
		}
		return new Map(
			parsed.propositions.map((p) => [
				p.id,
				p.cards.map((c): AnkiCard => ({
					kind: c.kind,
					format: c.format,
					front: c.front.trim(),
					back: c.format === "cloze" ? "" : c.back.trim(),
					...(c.extra?.trim() ? { extra: c.extra.trim() } : {}),
				})),
			]),
		);
	}

	throw new Error(`Card writer failed validation: ${feedback ?? "unknown error"}`);
}
