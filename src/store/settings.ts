/**
 * Server-side persistence for THE user settings record (settings-storage
 * wave, 2026-09-19): data/settings.json (config.SETTINGS_FILE), under the
 * LH_DATA_DIR seam — read-modify-write, NOT a ledger. Non-secret product
 * preferences only; secrets stay in auth.json / .env.local.
 *
 * This adapter OWNS the lazy migrations:
 *  1. schema-version bumps (CURRENT_SETTINGS_VERSION) slot in here — the
 *     chain is empty today (v1 is the first shape); pure additions never
 *     bump, so an up-to-date file is always a no-op pass-through.
 *    (The legacy default-settings.json fold died with the chat section —
 *     per-session models, owner 2026-09-28.)
 *
 * Everything off disk is sanitized (core/settings.ts) before it reaches a
 * caller; everything written was already validated by the routes
 * (settings-body.ts) and is sanitized here again — the file can never hold
 * a value that would silently shift a knob.
 */

import fs from "node:fs";
import path from "node:path";
import { SETTINGS_FILE } from "../../config.ts";
import {
	sanitizeUserSettings,
	type UserSettings,
} from "../core/settings.ts";
import type { SettingsStore } from "../core/ports.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { parseFileAccessSettings, type FileAccessSettingsResult } from "../core/file-access.ts";

const FILE_ACCESS_ERROR = "File-access configuration cannot be read reliably. Learner-file access is blocked. Repair File access in Settings → Agent → Tools.";

interface SettingsCacheEntry {
	mtimeMs: number;
	size: number;
	settings: UserSettings | null;
	fileAccess: FileAccessSettingsResult;
}

type LhSettingsCacheGlobal = {
	__lhSettingsCacheByFile?: Map<string, SettingsCacheEntry>;
};

function settingsCache(): Map<string, SettingsCacheEntry> {
	const g = globalThis as typeof globalThis & LhSettingsCacheGlobal;
	return (g.__lhSettingsCacheByFile ??= new Map());
}

function readSettingsCacheEntry(): SettingsCacheEntry {
	const cache = settingsCache();
	let stat: fs.Stats;
	try {
		stat = fs.statSync(/* turbopackIgnore: true */ SETTINGS_FILE);
	} catch (error) {
		cache.delete(SETTINGS_FILE);
		throw error;
	}
	const cached = cache.get(SETTINGS_FILE);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		return cached;
	}
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ SETTINGS_FILE, "utf-8");
	} catch (error) {
		cache.delete(SETTINGS_FILE);
		throw error;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		const entry: SettingsCacheEntry = {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			settings: null,
			fileAccess: { ok: false, error: FILE_ACCESS_ERROR },
		};
		cache.set(SETTINGS_FILE, entry);
		return entry;
	}
	const fileAccess = fileAccessFromRecord(parsed);
	const record = sanitizeUserSettings(parsed);
	if (record && !fileAccess.ok) {
		// Unrelated section writes carry this safe placeholder, not a dropped
		// malformed policy that would silently restore unrestricted reads.
		record.agent = { ...record.agent, fileAccess: { restricted: true, folders: [] } };
	}
	// Version chain (empty today): a future v2 migration slots in here —
	// `if (record.version > CURRENT_SETTINGS_VERSION) …`. Unknown NEWER
	// versions pass through untouched (the sanitizer preserved unknowns).
	const entry: SettingsCacheEntry = {
		mtimeMs: stat.mtimeMs,
		size: stat.size,
		settings: record,
		fileAccess,
	};
	cache.set(SETTINGS_FILE, entry);
	return entry;
}

/** Separate strict view: the ordinary settings API keeps its historical
 * null/default behavior, but source access must distinguish absent prefs
 * from existing corrupt/unreadable settings. Never expose raw JSON/errors. */
function fileAccessFromRecord(raw: unknown): FileAccessSettingsResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: FILE_ACCESS_ERROR };
	const agent = (raw as Record<string, unknown>).agent;
	if (agent === undefined) return { ok: true, settings: { restricted: false, folders: [] } };
	if (!agent || typeof agent !== "object" || Array.isArray(agent)) return { ok: false, error: FILE_ACCESS_ERROR };
	const value = (agent as Record<string, unknown>).fileAccess;
	if (value === undefined) return { ok: true, settings: { restricted: false, folders: [] } };
	const parsed = parseFileAccessSettings(value);
	if (!parsed.ok || parsed.settings.folders.some((folder) => folder !== "~" && !folder.startsWith("~/") && !path.isAbsolute(folder))) {
		return { ok: false, error: FILE_ACCESS_ERROR };
	}
	return parsed;
}

/** ENOENT from a dangling settings/ancestor symlink is NOT first boot.
 * Find the nearest existing entry and verify its directory is usable. */
function settingsAreAbsent(): boolean {
	let candidate = SETTINGS_FILE;
	for (;;) {
		try { fs.lstatSync(/* turbopackIgnore: true */ candidate); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
			const parent = path.dirname(candidate);
			if (parent === candidate) return false;
			candidate = parent;
			continue;
		}
		if (candidate === SETTINGS_FILE) return false;
		try {
			if (!fs.statSync(/* turbopackIgnore: true */ candidate).isDirectory()) return false;
			fs.accessSync(/* turbopackIgnore: true */ candidate, fs.constants.R_OK | fs.constants.X_OK);
			return true;
		} catch { return false; }
	}
}

export function readFileAccessSettings(): FileAccessSettingsResult {
	try {
		return structuredClone(readSettingsCacheEntry().fileAccess);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" && settingsAreAbsent()
			? { ok: true, settings: { restricted: false, folders: [] } }
			: { ok: false, error: FILE_ACCESS_ERROR };
	}
}

/** The persisted record, or null when none exists (first boot). Runs the
 *  migration chain on every read — cheap: a no-op file check when current. */
export function readSettings(): UserSettings | null {
	try {
		const entry = readSettingsCacheEntry();
		return entry.settings === null ? null : structuredClone(entry.settings);
	} catch {
		return null; // no settings.json yet / unreadable → first-boot semantics (all factory defaults)
	}
}

/** Persist the record (sanitized). Returns what was written. */
export function writeSettings(raw: unknown): UserSettings {
	const settings = sanitizeUserSettings(raw);
	if (!settings) throw new Error("settings record must be a JSON object");
	if (!readFileAccessSettings().ok && settings.agent?.fileAccess === undefined) {
		// A whole-file corruption cannot be carried by readSettings (null).
		// Saving another preference repairs it into a BLOCKED policy unless
		// the write explicitly supplies a valid file-access preference.
		settings.agent = { ...settings.agent, fileAccess: { restricted: true, folders: [] } };
	}
	fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
	const json = JSON.stringify(settings, null, "\t");
	writeFileAtomicSync(SETTINGS_FILE, json, { allowInPlaceFallback: true });
	const cache = settingsCache();
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ SETTINGS_FILE);
		const parsed = JSON.parse(json);
		const fileAccess = fileAccessFromRecord(parsed);
		const diskSettings = sanitizeUserSettings(parsed);
		if (diskSettings && !fileAccess.ok) {
			diskSettings.agent = { ...diskSettings.agent, fileAccess: { restricted: true, folders: [] } };
		}
		cache.set(SETTINGS_FILE, {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			settings: diskSettings,
			fileAccess,
		});
	} catch {
		cache.delete(SETTINGS_FILE);
	}
	return settings;
}

/** The typed adapter (core/ports.ts SettingsStore), for the composition root. */
export const settingsStore: SettingsStore = {
	readSettings,
	writeSettings,
};
