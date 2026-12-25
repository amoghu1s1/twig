/**
 * Pure helpers for silent in-place repair of inline ```svg fences inside
 * persisted assistant messages. Zero node deps (browser-safe).
 */
import type { LhMessage } from "./native-messages.ts";

const INLINE_SVG_MAX_CHARS = 40_000;
const STAGE_INK = "#1f2328";

interface SvgFenceSpan {
	/** Byte/char start of the fence body (right after the opening newline). */
	bodyStart: number;
	/** Byte/char end of the fence body (right before the closing fence line). */
	bodyEnd: number;
	/** Byte/char start of the opening fence line. */
	fenceStart: number;
	/** Byte/char end of the closing fence line. */
	fenceEnd: number;
	/** Raw body inside the fence. */
	body: string;
}

function normalizeNewlines(text: string): string {
	return text.replace(/\r\n/g, "\n");
}

function normalizedBody(svg: string): string {
	return normalizeNewlines(svg).trim();
}

/** Scan markdown for fenced ```svg / ~~~svg blocks without splitting lines
 *  destructively, so original line endings and surrounding text stay intact. */
function findSvgFenceSpans(markdown: string): SvgFenceSpan[] {
	const spans: SvgFenceSpan[] = [];
	const len = markdown.length;
	let pos = 0;

	let openFenceChar: "`" | "~" | null = null;
	let openFenceLen = 0;
	let openIsSvg = false;
	let fenceStart = 0;
	let bodyStart = 0;

	while (pos <= len) {
		const nl = markdown.indexOf("\n", pos);
		const lineEnd = nl === -1 ? len : nl;
		const nextPos = nl === -1 ? len + 1 : nl + 1;
		const rawLine = markdown.slice(pos, lineEnd);
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

		if (openFenceChar === null) {
			const openMatch = /^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
			if (openMatch) {
				const marker = openMatch[1]!;
				const info = openMatch[2]!.trim().toLowerCase();
				const ch = marker[0] as "`" | "~";
				// CommonMark: backtick fences cannot have backticks in info string.
				if (ch === "~" || !info.includes("`")) {
					openFenceChar = ch;
					openFenceLen = marker.length;
					const lang = info.split(/\s+/)[0] ?? "";
					openIsSvg = lang === "svg";
					fenceStart = pos;
					bodyStart = nextPos;
				}
			}
		} else {
			const closeRe = openFenceChar === "`"
				? new RegExp(`^[ ]{0,3}\`{${openFenceLen},}[ \\t]*$`)
				: new RegExp(`^[ ]{0,3}~{${openFenceLen},}[ \\t]*$`);
			if (closeRe.test(line)) {
				if (openIsSvg) {
					const bodyEnd = pos;
					spans.push({
						fenceStart,
						fenceEnd: lineEnd,
						bodyStart,
						bodyEnd,
						body: markdown.slice(bodyStart, bodyEnd),
					});
				}
				openFenceChar = null;
				openFenceLen = 0;
				openIsSvg = false;
			}
		}

		if (nl === -1) break;
		pos = nextPos;
	}

	return spans;
}

function findMatchingSvgFence(markdown: string, originalSvg: string): SvgFenceSpan | null {
	const target = normalizedBody(originalSvg);
	if (!target) return null;
	const spans = findSvgFenceSpans(markdown);
	return spans.find((span) => normalizedBody(span.body) === target) ?? null;
}

/** Replace the first matching ```svg fence's body in-place. Preserves line
 *  endings, surrounding prose, and every other fence in the message. */
export function replaceInlineSvgInMarkdown(
	markdown: string,
	originalSvg: string,
	repairedSvg: string,
): { markdown: string; replaced: boolean } {
	const span = findMatchingSvgFence(markdown, originalSvg);
	if (!span) return { markdown, replaced: false };
	const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
	const body = normalizeNewlines(repairedSvg).trim().replace(/\n/g, eol);
	const next = `${markdown.slice(0, span.bodyStart)}${body}${eol}${markdown.slice(span.bodyEnd)}`;
	return { markdown: next, replaced: true };
}

/** Extract concise prose context immediately before and after the matching
 *  ```svg fence so the visual maker understands what concept the figure shows. */
export function extractInlineSvgContext(markdown: string, originalSvg: string, maxChars = 1200): string {
	const span = findMatchingSvgFence(markdown, originalSvg);
	if (!span) return "";
	const half = Math.floor(maxChars / 2);
	const stripOtherSvg = (s: string) =>
		s.replace(/```svg[\s\S]*?```/gi, "[another inline figure]").trim();
	const beforeRaw = stripOtherSvg(markdown.slice(0, span.fenceStart));
	const afterRaw = stripOtherSvg(markdown.slice(span.fenceEnd));
	const before = beforeRaw.length > half ? `…${beforeRaw.slice(-half).trimStart()}` : beforeRaw;
	const after = afterRaw.length > half ? `${afterRaw.slice(0, half).trimEnd()}…` : afterRaw;
	return [
		before ? `Prose before the figure:\n${before}` : "",
		after ? `Prose after the figure:\n${after}` : "",
	]
		.filter(Boolean)
		.join("\n\n");
}

function partTextIndex(partId: string | undefined): number | null {
	const m = partId?.match(/-t(\d+)$/);
	if (!m) return null;
	const idx = Number.parseInt(m[1]!, 10);
	return Number.isInteger(idx) && idx >= 0 ? idx : null;
}

export interface LocatedInlineSvg {
	messageIndex: number;
	contentIndex: number;
	messageId: string;
	surroundingContext: string;
}

/** Locate a persisted assistant text block containing the matching ```svg fence.
 *  Checks the targeted messageId (and preferred text block index) first, then
 *  falls back to scanning assistant messages newest-first. */
export function findInlineSvgInMessages(
	messages: readonly LhMessage[],
	opts: { messageId?: string; partId?: string; originalSvg: string },
): LocatedInlineSvg | null {
	const preferredTextIdx = partTextIndex(opts.partId);

	const checkAssistant = (messageIndex: number): LocatedInlineSvg | null => {
		const msg = messages[messageIndex];
		if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) return null;
		const textEntries: { contentIndex: number; text: string }[] = [];
		for (let ci = 0; ci < msg.content.length; ci++) {
			const block = msg.content[ci];
			if (block?.type === "text" && typeof block.text === "string") {
				textEntries.push({ contentIndex: ci, text: block.text });
			}
		}
		if (textEntries.length === 0) return null;
		// Check preferred text index first if provided.
		if (preferredTextIdx !== null && preferredTextIdx < textEntries.length) {
			const preferred = textEntries[preferredTextIdx]!;
			if (findMatchingSvgFence(preferred.text, opts.originalSvg)) {
				return {
					messageIndex,
					contentIndex: preferred.contentIndex,
					messageId: msg.id,
					surroundingContext: extractInlineSvgContext(preferred.text, opts.originalSvg),
				};
			}
		}
		for (const entry of textEntries) {
			if (findMatchingSvgFence(entry.text, opts.originalSvg)) {
				return {
					messageIndex,
					contentIndex: entry.contentIndex,
					messageId: msg.id,
					surroundingContext: extractInlineSvgContext(entry.text, opts.originalSvg),
				};
			}
		}
		return null;
	};

	if (opts.messageId) {
		const idx = messages.findIndex((m) => m.id === opts.messageId);
		if (idx !== -1) {
			const hit = checkAssistant(idx);
			if (hit) return hit;
		}
	}

	for (let i = messages.length - 1; i >= 0; i--) {
		const hit = checkAssistant(i);
		if (hit) return hit;
	}
	return null;
}

/** Return a new message array with the matching inline ```svg block replaced
 *  in-place inside its assistant message. Leaves every other message untouched. */
export function replaceInlineSvgInMessages(
	messages: readonly LhMessage[],
	opts: { messageId?: string; partId?: string; originalSvg: string; repairedSvg: string },
): { messages: LhMessage[]; replaced: boolean; matchedMessageId?: string } {
	const located = findInlineSvgInMessages(messages, opts);
	if (!located) return { messages: [...messages], replaced: false };

	const target = messages[located.messageIndex]!;
	if (target.role !== "assistant") return { messages: [...messages], replaced: false };
	const block = target.content[located.contentIndex];
	if (!block || block.type !== "text") return { messages: [...messages], replaced: false };

	const updated = replaceInlineSvgInMarkdown(block.text, opts.originalSvg, opts.repairedSvg);
	if (!updated.replaced) return { messages: [...messages], replaced: false };

	const nextContent = target.content.with(located.contentIndex, { ...block, text: updated.markdown });
	const nextMessage = { ...target, content: nextContent } as LhMessage;
	const nextMessages = messages.with(located.messageIndex, nextMessage);
	return { messages: nextMessages, replaced: true, matchedMessageId: located.messageId };
}

/** Validate and clean a repaired inline SVG returned by the visual maker. */
export function cleanRepairedInlineSvg(raw: string): string | null {
	let svg = normalizeNewlines(raw).trim();
	const fenced = /^```(?:svg|xml)?\s*\n([\s\S]*?)\n```$/i.exec(svg);
	if (fenced) svg = fenced[1]!.trim();
	svg = svg
		.replace(/^(?:<\?xml[^>]*\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->|\s)+/i, "")
		.replace(/(?:<!--[\s\S]*?-->|\s)+$/, "");
	if (!svg || svg.length > INLINE_SVG_MAX_CHARS) return null;
	const open = /^<svg\b[^>]*>/i.exec(svg);
	if (!open || open[0].endsWith("/>") || !/<\/svg>$/i.test(svg)) return null;
	return svg;
}

/** Render-only wrapper so headless Chromium rasterizes theme-aware currentColor
 *  inline SVGs with crisp dark ink on a white inspection stage without mutating
 *  the persisted SVG source. */
export function prepareInlineSvgForRender(source: string): string {
	const cleaned = cleanRepairedInlineSvg(source) ?? source.trim();
	const open = /^<svg\b[^>]*>/i.exec(cleaned);
	if (!open || open[0].endsWith("/>")) return cleaned;
	const tag = /\sxmlns\s*=/.test(open[0])
		? open[0]
		: open[0].replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
	const style =
		`<style>svg{color:${STAGE_INK};font-family:ui-sans-serif,system-ui,sans-serif}` +
		`svg:not([fill]):not([style*="fill"]){fill:currentColor}</style>`;
	return tag + style + cleaned.slice(open[0].length);
}
