/** Live notification topics shared by the backend, SSE stream, and Path Studio UI. */
import type { PluginAgentSnapshot } from "learnharness-plugin-api";

export const EVENT_PATHS_CHANGED = "paths-changed";
export const EVENT_SOURCES_CHANGED = "sources-changed";
export const EVENT_WORKSPACE_CHANGED = "workspace-changed";
export const EVENT_ARCHITECT_CHANGED = "architect-changed";
export const EVENT_SETTINGS_CHANGED = "settings-changed";
export const EVENT_BRIDGE_CHANGED = "bridge-changed";
export const BUS_TOPIC_CHANGED = "learning-path:changed";

export interface ArchitectProgress {
	id: string;
	status: PluginAgentSnapshot["status"];
	error?: string;
	pending: PluginAgentSnapshot["pending"];
	updatedAt: string;
	messageCount: number;
	partial?: PluginAgentSnapshot["partial"];
}

export type LearningPathBusEvent =
	| { kind: "paths"; pathId?: string; reason?: string }
	| { kind: "workspace"; pathId: string; itemId?: string }
	| { kind: "sources"; sourceId?: string }
	| { kind: "settings" }
	| { kind: "architect"; chatId: string }
	| { kind: "bridge"; source: "graph" | "mistakes" | "readings" };
