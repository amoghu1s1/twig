/**
 * /api/anki — thin bridge delegating to the built-in "anki-obsidian" v2 core plugin.
 */
import path from "node:path";
import { CustomBodyLimitError, getPluginHost, isPluginHostError, readBoundedJson } from "@/src/server";

export const dynamic = "force-dynamic";

const PLUGIN_ID = "anki-obsidian";
const MAX_ANKI_BODY_BYTES = 1024 * 1024;

function sanitizeDownloadFilename(name: string | undefined): string {
	const base = path.basename(name ?? "").replace(/["\\\r\n]/g, "").trim();
	return base || "twig-anki.txt";
}

function pluginErrorResponse(err: unknown): Response {
	if (isPluginHostError(err)) {
		if (err.status === 404 || err.status === 409) {
			return Response.json(
				{ error: "Enable the Anki & Obsidian Sync core plugin in Settings to use Anki sync." },
				{ status: 503 },
			);
		}
		return Response.json({ error: err.message }, { status: err.status });
	}
	const message = err instanceof Error ? err.message : String(err);
	if (/Anki is not reachable|AnkiConnect/i.test(message)) {
		return Response.json({ error: message }, { status: 502 });
	}
	if (/No configured model available/i.test(message)) {
		return Response.json({ error: message }, { status: 503 });
	}
	console.error("[anki] plugin call failed:", err);
	return Response.json({ error: "Anki sync request failed" }, { status: 500 });
}

export async function GET(request: Request) {
	const format = new URL(request.url).searchParams.get("format");
	try {
		const host = await getPluginHost();
		if (format === "import") {
			const res = (await host.call(PLUGIN_ID, "anki.importFile")) as { filename: string; content: string };
			return new Response(res.content, {
				headers: {
					"Content-Type": "text/plain; charset=utf-8",
					"Content-Disposition": `attachment; filename="${sanitizeDownloadFilename(res.filename)}"`,
				},
			});
		}
		return Response.json(await host.call(PLUGIN_ID, "anki.status"));
	} catch (err) {
		return pluginErrorResponse(err);
	}
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export async function POST(request: Request) {
	let body: unknown = {};
	try {
		body = await readBoundedJson(request, MAX_ANKI_BODY_BYTES, true);
	} catch (err) {
		if (err instanceof CustomBodyLimitError) {
			return Response.json({ error: err.message }, { status: 413 });
		}
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const { sourceIds, nodeIds, rebuild } = (body ?? {}) as { sourceIds?: unknown; nodeIds?: unknown; rebuild?: unknown };
	if ((sourceIds !== undefined && !isStringArray(sourceIds)) || (nodeIds !== undefined && !isStringArray(nodeIds))) {
		return Response.json({ error: "Body must be {sourceIds?: string[], nodeIds?: string[]}" }, { status: 400 });
	}
	try {
		const host = await getPluginHost();
		const payload: Record<string, unknown> = {};
		if (sourceIds !== undefined) payload.sourceIds = sourceIds;
		if (nodeIds !== undefined) payload.nodeIds = nodeIds;
		if (rebuild === true) payload.rebuild = true;
		return Response.json(await host.call(PLUGIN_ID, "anki.sync", payload));
	} catch (err) {
		return pluginErrorResponse(err);
	}
}
