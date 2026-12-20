import { retryMistake } from "@/src/server";

export const dynamic = "force-dynamic";

/** Re-run one mistake's analysis (after a failure, or to redo it). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let decoded: string;
	try {
		decoded = decodeURIComponent(id);
	} catch {
		return Response.json({ error: "Invalid mistake id." }, { status: 400 });
	}
	const result = retryMistake(decoded);
	if (result === "not_found") return Response.json({ error: "No such mistake." }, { status: 404 });
	if (result === "rate_limited") {
		return Response.json({ error: "Daily analysis limit reached." }, { status: 429 });
	}
	return Response.json({ ok: true });
}
