import * as fs from "node:fs";
import * as path from "node:path";
import type { PluginLegacyMigrationRequest, PluginLegacyMigrationResult } from "../../core/plugin-v2.ts";

const SAFE_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function validateRelativeSegments(rel: string, label: string): string[] {
	const normalized = rel.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	if (!normalized) throw new Error(`${label} must be a nonempty relative path`);
	const segments = normalized.split("/");
	if (!segments.every((seg) => SAFE_SEGMENT.test(seg))) {
		throw new Error(`${label} contains unsafe path segments: ${rel}`);
	}
	return segments;
}

function copyRecursive(src: string, dst: string): number {
	const stat = fs.lstatSync(/* turbopackIgnore: true */ src);
	if (stat.isSymbolicLink()) return 0;
	if (stat.isFile()) {
		fs.mkdirSync(path.dirname(dst), { recursive: true });
		if (!fs.existsSync(dst)) {
			fs.copyFileSync(src, dst);
			return 1;
		}
		return 0;
	}
	if (stat.isDirectory()) {
		fs.mkdirSync(dst, { recursive: true });
		let copied = 0;
		for (const entry of fs.readdirSync(/* turbopackIgnore: true */ src).sort()) {
			copied += copyRecursive(path.join(src, entry), path.join(dst, entry));
		}
		return copied;
	}
	return 0;
}

/** One-time idempotent migration from legacy app data/* paths into a plugin's
 *  own dataDirectory. Non-destructive: copies files and writes an atomic marker. */
export async function migrateLegacyPluginData(
	appDataRoot: string,
	pluginDataDirectory: string,
	request: PluginLegacyMigrationRequest,
): Promise<PluginLegacyMigrationResult> {
	const legacySegments = validateRelativeSegments(request.legacyRelativePath, "legacyRelativePath");
	const targetSubdir = request.targetSubdir ?? "legacy";
	const targetSegments = validateRelativeSegments(targetSubdir, "targetSubdir");
	const markerKey = (request.markerName ?? legacySegments.join("_")).replace(/[^a-zA-Z0-9._-]/g, "_");
	if (!markerKey) throw new Error("Invalid migration markerName");

	const resolvedAppRoot = path.resolve(/* turbopackIgnore: true */ appDataRoot);
	const sourcePath = path.resolve(resolvedAppRoot, ...legacySegments);
	if (!sourcePath.startsWith(resolvedAppRoot + path.sep)) {
		throw new Error("Legacy migration path escapes app data root");
	}

	const resolvedPluginRoot = path.resolve(/* turbopackIgnore: true */ pluginDataDirectory);
	const targetPath = path.resolve(resolvedPluginRoot, ...targetSegments);
	if (!targetPath.startsWith(resolvedPluginRoot + path.sep)) {
		throw new Error("Target migration path escapes plugin data directory");
	}

	const markerPath = path.join(resolvedPluginRoot, `.migrated-${markerKey}.json`);
	if (fs.existsSync(markerPath)) {
		return { status: "already-migrated", sourcePath, targetPath, filesCopied: 0 };
	}

	if (!fs.existsSync(sourcePath)) {
		return { status: "missing-legacy", sourcePath, targetPath, filesCopied: 0 };
	}

	fs.mkdirSync(resolvedPluginRoot, { recursive: true });
	const filesCopied = copyRecursive(sourcePath, targetPath);
	const tmpPath = `${markerPath}.${process.pid}.${Date.now()}.tmp`;
	const fd = fs.openSync(tmpPath, "w");
	try {
		fs.writeFileSync(
			fd,
			JSON.stringify({
				migratedAt: new Date().toISOString(),
				sourcePath,
				targetPath,
				filesCopied,
			}, null, 2),
			"utf8",
		);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	fs.renameSync(tmpPath, markerPath);
	return { status: "migrated", sourcePath, targetPath, filesCopied };
}
