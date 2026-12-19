/**
 * /api/obsidian — thin bridge delegating to the built-in "anki-obsidian" v2 core plugin.
 */
import { getPluginHost, isPluginHostError } from "@/src/server";

export const dynamic = "force-dynamic";

const PLUGIN_ID = "anki-obsidian";

function pluginErrorResponse(err: unknown): Response {
	if (isPluginHostError(err)) {
		if (err.status === 404 || err.status === 409) {
			return Response.json(
				{ error: "Enable the Anki & Obsidian Sync core plugin in Settings to use Obsidian sync." },
				{ status: 503 },
			);
		}
		return Response.json({ error: err.message }, { status: err.status });
	}
	console.error("[obsidian] plugin call failed:", err);
	return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}

export async function GET() {
	try {
		const host = await getPluginHost();
		return Response.json(await host.call(PLUGIN_ID, "obsidian.status"));
	} catch (err) {
		return pluginErrorResponse(err);
	}
}

export async function POST() {
	try {
		const host = await getPluginHost();
		return Response.json(await host.call(PLUGIN_ID, "obsidian.write"));
	} catch (err) {
		return pluginErrorResponse(err);
	}
}
