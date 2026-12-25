/** Native tool names and interactive artifact widget IDs shared by backend and UI. */
export const LEARNING_PATH_TOOL_NAMES = [
	"learning_path_get_brief", "learning_path_update_progress", "learning_path_log_error",
	"learning_path_suggest_pivot", "learning_path_read_workspace_item", "learning_path_save_artifact",
] as const;
export type LearningPathToolName = (typeof LEARNING_PATH_TOOL_NAMES)[number];

export const GRAPH_SEARCH_TOOL_NAME = "learning_path_search_graph";

/** Pivots proposed from a child session are limited to surgical repairs. */
export const CHILD_PIVOT_TYPES = ["bridge", "contrast", "skill"] as const;
export type ChildPivotType = (typeof CHILD_PIVOT_TYPES)[number];

/** Interactive in-session generative artifact widget IDs registered with Twig. */
export const ARTIFACT_WIDGET_TYPE_IDS = [
	"lp_relational_map", "lp_encoding_contrast", "lp_derivation_trace", "lp_retrieval_cue", "lp_micro_code",
] as const;
export type ArtifactWidgetTypeId = (typeof ARTIFACT_WIDGET_TYPE_IDS)[number];
