import type { PluginGraphFileData, PluginLearningData } from "../core/plugins.ts";
import type { ChatRecord, SideChatThread } from "../core/contracts/chat.ts";
import type { MistakeRecord } from "../core/mistakes.ts";
import type { ChatStore, GraphStore, ReadingStore } from "../core/ports.ts";
import { graphSnapshot } from "../core/graph.ts";
import { summarizeReading } from "../core/readings.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";

export interface PluginLearningDeps {
	directory: string;
	chatStore: ChatStore;
	graphStore: GraphStore;
	readingStore?: Pick<ReadingStore, "listReadings" | "getReading">;
	readMistakes?: () => readonly MistakeRecord[];
	isBusy(id: string): boolean;
	isCompacting(id: string): boolean;
	projectSideThreads?(record: ChatRecord): SideChatThread[];
	readMetadata(name: "render-settings.json" | "format.json"): unknown;
}

const VALID_ID = /^[A-Za-z0-9_-]+$/;

/** A deliberately thin, read-only facade. Every read is fresh; this is not a
 * transaction spanning several files. Native transcript content is preserved.
 * Raw ledgers use the same version guards and validation as the core store. */
export function createPluginLearningData(deps: PluginLearningDeps): PluginLearningData {
	const readers: { [K in keyof PluginGraphFileData]: () => PluginGraphFileData[K] } = {
		"nodes.jsonl": () => deps.graphStore.readNodes(),
		"chains.jsonl": () => deps.graphStore.readChains(),
		"sessions.jsonl": () => deps.graphStore.readCheckpoints(),
		"coverage.jsonl": () => deps.graphStore.readCoverage(),
		"sources.json": () => deps.graphStore.readSources(),
		"positions.json": () => deps.graphStore.readPositions(),
		"render-settings.json": () => deps.readMetadata("render-settings.json"),
		"format.json": () => deps.readMetadata("format.json"),
	};
	return {
		directory: deps.directory,
		listSessions: () => deps.chatStore.listChats(record => projectNativePoseMessages(record, deps.isBusy(record.id))).map((s) => ({ ...s, busy: deps.isBusy(s.id), compacting: deps.isCompacting(s.id) })),
		getSession: (id) => {
			if (typeof id !== "string" || !VALID_ID.test(id)) throw new Error("Invalid learning session id");
			const stored = deps.chatStore.getChat(id);
			if (!stored) return null;
			const { antigravityResume: _nativeSession, ...record } = stored;
			return { ...record, messages: projectNativePoseMessages(stored, deps.isBusy(id)), ...(record.sideChats && deps.projectSideThreads ? { sideChats: deps.projectSideThreads(stored) } : {}) };
		},
		listReadings: () => (deps.readingStore?.listReadings() ?? []).map(summarizeReading),
		getReading: (id) => {
			if (typeof id !== "string" || !VALID_ID.test(id)) throw new Error("Invalid learning reading id");
			return deps.readingStore?.getReading(id) ?? null;
		},
		listMistakes: (filter) => {
			const all = deps.readMistakes?.() ?? [];
			if (filter?.chatId !== undefined) {
				if (typeof filter.chatId !== "string" || !VALID_ID.test(filter.chatId)) {
					throw new Error("Invalid learning session id");
				}
				return all.filter((m) => m.chatId === filter.chatId);
			}
			return [...all];
		},
		graph: () => graphSnapshot({ chatStore: deps.chatStore, graphStore: deps.graphStore }),
		readGraphFile: (name) => {
			if (!Object.hasOwn(readers, name)) throw new Error("Unknown learning-data file");
			return readers[name]();
		},
	};
}
