import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginConfigStore } from "../../core/plugin-v2.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Atomic JSON config store scoped to one plugin's writable dataDirectory. */
export function createPluginConfigStore(dataDirectory: string, filename = "config.json"): PluginConfigStore {
	const configFile = path.join(/* turbopackIgnore: true */ dataDirectory, filename);

	function readRaw(): Record<string, unknown> {
		try {
			const text = fs.readFileSync(/* turbopackIgnore: true */ configFile, "utf8");
			const parsed: unknown = JSON.parse(text);
			return isPlainObject(parsed) ? parsed : {};
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
			throw err;
		}
	}

	function writeRaw(data: Record<string, unknown>): void {
		fs.mkdirSync(/* turbopackIgnore: true */ dataDirectory, { recursive: true });
		const temp = `${configFile}.${randomUUID()}.tmp`;
		try {
			const fd = fs.openSync(temp, "wx", 0o600);
			try {
				fs.writeFileSync(fd, JSON.stringify(data, null, 2));
				fs.fsyncSync(fd);
			} finally {
				fs.closeSync(fd);
			}
			fs.renameSync(temp, configFile);
		} finally {
			try {
				if (fs.existsSync(temp)) fs.unlinkSync(temp);
			} catch {
				// Best-effort cleanup of temp file.
			}
		}
	}

	return {
		get<T extends Record<string, unknown> = Record<string, unknown>>(): T {
			return structuredClone(readRaw()) as T;
		},
		set<T extends Record<string, unknown> = Record<string, unknown>>(next: T): void {
			if (!isPlainObject(next)) throw new Error("Plugin config must be a plain JSON object");
			writeRaw(structuredClone(next));
		},
		patch<T extends Record<string, unknown> = Record<string, unknown>>(partial: Partial<T>): T {
			if (!isPlainObject(partial)) throw new Error("Plugin config patch must be a plain JSON object");
			const merged = { ...readRaw(), ...structuredClone(partial) };
			writeRaw(merged);
			return structuredClone(merged) as T;
		},
	};
}
