/**
 * Atomic JSON card store scoped inside the plugin's writable dataDirectory.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { ANKI_CARD_FORMATS, ANKI_CARD_KINDS, type AnkiCard, type AnkiNoteRecord } from "./anki.ts";

export interface AnkiCardStore {
	readRecords(): Map<string, AnkiNoteRecord>;
	upsertRecords(records: ReadonlyArray<AnkiNoteRecord>): void;
	deleteRecords(nodeIds: ReadonlyArray<string>): number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";

function isCard(v: unknown): v is AnkiCard {
	return isRecord(v) && (ANKI_CARD_KINDS as readonly unknown[]).includes(v.kind) && isString(v.front) && isString(v.back) &&
		(v.format === undefined || (ANKI_CARD_FORMATS as readonly unknown[]).includes(v.format)) &&
		(v.extra === undefined || isString(v.extra));
}

function isNoteRecord(v: unknown): v is AnkiNoteRecord {
	return isRecord(v) && isString(v.nodeId) && isString(v.sourceId) && isString(v.deck) && isString(v.createdAt) &&
		Array.isArray(v.cards) && v.cards.every(isCard) &&
		(v.deliveredAt === undefined || isString(v.deliveredAt)) &&
		(v.retiredAt === undefined || isString(v.retiredAt)) &&
		(v.noteIds === undefined || (Array.isArray(v.noteIds) && v.noteIds.every((n) => typeof n === "number")));
}

function writeAtomicSync(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${randomUUID()}.tmp`;
	try {
		const fd = fs.openSync(tmp, "wx", 0o600);
		try {
			fs.writeFileSync(fd, content, "utf8");
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(tmp, file);
	} finally {
		try {
			if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
		} catch {
			// Best-effort cleanup
		}
	}
}

function readMap(file: string): Map<string, AnkiNoteRecord> {
	const out = new Map<string, AnkiNoteRecord>();
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return out;
		throw err;
	}
	const parsed: unknown = JSON.parse(text);
	if (!isRecord(parsed)) throw new Error("Invalid card store format: expected JSON object");
	for (const [id, value] of Object.entries(parsed)) {
		if (isNoteRecord(value) && value.nodeId === id) out.set(id, value);
	}
	return out;
}

export function createAnkiCardStore(file: string): AnkiCardStore {
	return {
		readRecords: () => readMap(file),
		upsertRecords(records) {
			if (records.length === 0) return;
			const all = readMap(file);
			for (const record of records) all.set(record.nodeId, record);
			writeAtomicSync(file, JSON.stringify(Object.fromEntries(all), null, "\t"));
		},
		deleteRecords(nodeIds) {
			const all = readMap(file);
			let removed = 0;
			for (const id of nodeIds) if (all.delete(id)) removed++;
			if (removed > 0) writeAtomicSync(file, JSON.stringify(Object.fromEntries(all), null, "\t"));
			return removed;
		},
	};
}
