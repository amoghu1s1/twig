import { deleteMistake } from "@/src/server";

export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let decoded: string;
	try {
		decoded = decodeURIComponent(id);
	} catch {
		return Response.json({ error: "Invalid mistake id." }, { status: 400 });
	}
	if (!deleteMistake(decoded)) return Response.json({ error: "No such mistake." }, { status: 404 });
	return Response.json({ ok: true });
}
