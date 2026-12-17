import {
	chainsForSelection,
	formatChainLine,
	neighborContextForSelection,
	newGraphContextMessage,
	newMistakesContextMessage,
	normalizePracticeMeta,
	resolveSettings,
	type ChatListItem,
	type GraphContextPick,
	type LhMessage,
	type MistakeSeedItem,
	type PracticeSessionMeta,
} from "@/src/core";
import {
	compactionInFlight,
	createChat,
	isTurnRunning,
	getPluginMiddlewareSync,
	listChats,
	readSettingsRecord,
	stores,
	titleFromPrompt,
} from "@/src/server";

export async function GET() {
	const chats: ChatListItem[] = listChats().map((c) => ({
		...c,
		busy: isTurnRunning(c.id),
		compacting: compactionInFlight(c.id),
	}));
	return Response.json({ chats });
}

function parseMistakeSeeds(raw: unknown): MistakeSeedItem[] {
	if (!Array.isArray(raw)) return [];
	const out: MistakeSeedItem[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const r = item as Record<string, unknown>;
		if (typeof r.id !== "string" || typeof r.question !== "string" || !r.question.trim()) continue;
		out.push({
			id: r.id,
			question: r.question,
			...(typeof r.errorType === "string" && r.errorType ? { errorType: r.errorType } : {}),
			...(typeof r.topic === "string" && r.topic ? { topic: r.topic } : {}),
			...(typeof r.whatYouDid === "string" && r.whatYouDid ? { whatYouDid: r.whatYouDid } : {}),
			...(typeof r.rule === "string" && r.rule ? { rule: r.rule } : {}),
			...(typeof r.sessionTitle === "string" && r.sessionTitle ? { sessionTitle: r.sessionTitle } : {}),
		});
		if (out.length >= 15) break;
	}
	return out;
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as {
		title?: unknown;
		kind?: unknown;
		graphContext?: unknown;
		mistakesContext?: unknown;
		practice?: unknown;
	};
	const title = typeof body.title === "string" ? body.title : "";
	if (body.kind === "capstone") {
		return Response.json({ error: "Capstone sessions are retired." }, { status: 400 });
	}
	const kind = body.kind === "practice" ? body.kind : undefined;
	const resolvedTitle = titleFromPrompt(title || "Untitled session");

	let practiceMeta: PracticeSessionMeta | undefined;
	if (kind === "practice") {
		const effective = resolveSettings(readSettingsRecord());
		const defaults: PracticeSessionMeta = {
			coaching: effective.practice.defaultCoaching,
			depth: effective.practice.defaultDepth,
			presentation: effective.practice.defaultPresentation,
			verifySolutions: effective.practice.defaultVerifySolutions,
		};
		const rawPractice = body.practice && typeof body.practice === "object" && !Array.isArray(body.practice)
			? (body.practice as Partial<PracticeSessionMeta>)
			: undefined;
		practiceMeta = normalizePracticeMeta(rawPractice, defaults);
	}

	const chat = createChat(
		resolvedTitle,
		kind,
		practiceMeta ? { practice: practiceMeta } : undefined,
	);
	void getPluginMiddlewareSync()?.emitLifecycle({ type: "chat-created", chatId: chat.id, kind: chat.kind === "practice" ? "practice" : "teach" });
	const strong = readSettingsRecord()?.models?.strong;
	if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}

	const rawPicks = (body.graphContext as { propositions?: unknown } | undefined)?.propositions;
	const picks: GraphContextPick[] = Array.isArray(rawPicks)
		? rawPicks
				.filter(
					(p): p is GraphContextPick =>
						typeof p === "object" &&
						p !== null &&
						typeof (p as GraphContextPick).id === "string" &&
						typeof (p as GraphContextPick).name === "string" &&
						typeof (p as GraphContextPick).statement === "string",
				)
				.slice(0, 64)
		: [];

	const initialMessages: LhMessage[] = [];
	if (picks.length > 0) {
		const allNodes = stores.graphStore.readNodes();
		const allChains = stores.graphStore.readChains();
		const byId = new Map(allNodes.map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const chainLines = chainsForSelection(pickedNodes, allChains).map((c) =>
			formatChainLine(c, Object.fromEntries(byId)),
		);
		if (kind === "practice") {
			const { neighbors, neighborChains } = neighborContextForSelection(pickedNodes, allNodes, allChains, 12);
			initialMessages.push(newGraphContextMessage(picks, chainLines, neighbors, neighborChains));
		} else {
			initialMessages.push(newGraphContextMessage(picks, chainLines));
		}
	}

	if (kind === "practice") {
		const mistakeSeeds = parseMistakeSeeds(body.mistakesContext);
		if (mistakeSeeds.length > 0) {
			initialMessages.push(newMistakesContextMessage(mistakeSeeds));
		}
	}

	if (initialMessages.length > 0) {
		stores.chatStore.saveMessages(chat.id, initialMessages);
	}

	return Response.json({
		id: chat.id,
		title: chat.title,
		...(chat.practice ? { practice: chat.practice } : {}),
	});
}
