/**
 * SILENT INLINE-SVG REPAIR ROUTE: repairs a broken inline ```svg figure in
 * place inside its persisted assistant message using the visualMaker
 * render-and-look loop. Never injects a user or steer message, never wakes a
 * teacher turn, and never disturbs active tool calls or question docks.
 */
import { repairInlineSvgInChat } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const body = (await req.json().catch(() => null)) as { input?: unknown } | null;
	const input = body?.input as { source?: unknown; messageId?: unknown; partId?: unknown } | null | undefined;
	if (
		!input ||
		typeof input !== "object" ||
		typeof input.source !== "string" ||
		input.source.trim().length === 0 ||
		(input.messageId !== undefined && typeof input.messageId !== "string") ||
		(input.partId !== undefined && typeof input.partId !== "string")
	) {
		return Response.json(
			{ error: "input must be { source: string, messageId?: string, partId?: string }" },
			{ status: 400 },
		);
	}

	const outcome = await repairInlineSvgInChat(
		id,
		{
			source: input.source,
			...(input.messageId ? { messageId: input.messageId } : {}),
			...(input.partId ? { partId: input.partId } : {}),
		},
		{ abortSignal: req.signal },
	);
	return Response.json(outcome.body, { status: outcome.status });
}
