import { graphRevision, graphViewBody } from "@/src/server";

/**
 * The home graph view's data endpoint (W4; vision §1 "Home page") — thin
 * transport: the server entry (src/server/graph.ts) returns nodes, edges,
 * session provenance, and per-session understanding observations.
 *
 * Revision-keyed (performance wave 2, Part 3.1): the body is the server's
 * cached JSON for the current graphRevision, tagged with that revision as its
 * ETag. A client that already holds this revision revalidates with
 * If-None-Match and gets an empty 304 — no body rebuild, no transfer.
 * The revision is read BEFORE the body so a write landing in between can
 * only make the next request refetch (the ETag never claims newer bytes
 * than it returns).
 */

export const dynamic = "force-dynamic";

/** If-None-Match is a comma-separated list; `*` matches any representation and
 *  `W/` marks a weak tag (RFC 9110 §13.1.2 — If-None-Match compares weakly). */
function ifNoneMatchHit(header: string | null, etag: string): boolean {
	if (!header) return false;
	for (const raw of header.split(",")) {
		const candidate = raw.trim();
		if (candidate === "*") return true;
		if ((candidate.startsWith("W/") ? candidate.slice(2) : candidate) === etag) return true;
	}
	return false;
}

export async function GET(request?: Request) {
	const etag = `"${graphRevision()}"`;
	if (ifNoneMatchHit(request?.headers.get("if-none-match") ?? null, etag)) {
		return new Response(null, { status: 304, headers: { etag, "cache-control": "no-cache" } });
	}
	return new Response(graphViewBody(), {
		headers: { "content-type": "application/json", etag, "cache-control": "no-cache" },
	});
}
