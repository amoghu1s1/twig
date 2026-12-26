/** Pure core definitions & schemas for the 5 interactive generative artifact widgets.
 *  Kept DOM-free so backend bundles never pull in UI widget code. */

export const ARTIFACT_WIDGET_IDS = [
	"lp_relational_map",
	"lp_encoding_contrast",
	"lp_derivation_trace",
	"lp_retrieval_cue",
	"lp_micro_code",
] as const;

export type ArtifactWidgetId = (typeof ARTIFACT_WIDGET_IDS)[number];

const STR = { type: "string" } as const;
const STR_ARR = { type: "array", items: STR } as const;
const objS = (properties: Record<string, unknown>, required?: string[]) => ({
	type: "object",
	properties,
	...(required ? { required } : {}),
	additionalProperties: false,
});
const arrS = (properties: Record<string, unknown>, required: string[]) => ({
	type: "array",
	items: objS(properties, required),
});
const MODE_ENUM = { type: "string", enum: ["contrast_matrix", "blank_page"] } as const;
const EDGE_ARR = arrS({ from: STR, relation: STR, to: STR }, ["from", "relation", "to"]);
const STEP_ARR = arrS({ claim: STR, justification: STR }, ["claim", "justification"]);
const CASE_ARR = arrS({ input: STR, expected: STR }, ["input", "expected"]);

export const WIDGET_SPECS: Record<
	ArtifactWidgetId,
	{ label: string; description: string; payloadSchema: Record<string, unknown>; answerSchema: Record<string, unknown> }
> = {
	lp_relational_map: {
		label: "Relational Map",
		description: "Concept-node list and labeled directed edge builder with live SVG preview and Mermaid export.",
		payloadSchema: objS({ title: STR, prompt: STR, seedNodes: STR_ARR, seedEdges: EDGE_ARR }),
		answerSchema: objS({ nodes: STR_ARR, edges: EDGE_ARR, mermaid: STR, markdown: STR }, ["nodes", "edges", "mermaid", "markdown"]),
	},
	lp_encoding_contrast: {
		label: "Encoding & Contrast",
		description: "Contrast Matrix (Dimension | Concept A | Concept B) or Blank-Page Feynman explanation composer.",
		payloadSchema: objS({ title: STR, prompt: STR, mode: MODE_ENUM, conceptA: STR, conceptB: STR, seedDimensions: STR_ARR, hints: STR_ARR }),
		answerSchema: objS(
			{
				mode: MODE_ENUM,
				conceptA: STR,
				conceptB: STR,
				rows: arrS({ dimension: STR, a: STR, b: STR }, ["dimension", "a", "b"]),
				explanation: STR,
				hintsHidden: { type: "boolean" },
				markdown: STR,
			},
			["mode", "markdown"],
		),
	},
	lp_derivation_trace: {
		label: "Derivation Trace",
		description: "Ordered step-by-step trace pairing each claim/expression with its justification/rule.",
		payloadSchema: objS({ title: STR, prompt: STR, seedSteps: STEP_ARR }),
		answerSchema: objS({ steps: STEP_ARR, markdown: STR }, ["steps", "markdown"]),
	},
	lp_retrieval_cue: {
		label: "Retrieval Cue Cards",
		description: "Atomic cue-pair builder with Prompt/Trigger, Target Recall, and optional Boundary/Trap.",
		payloadSchema: objS({ title: STR, prompt: STR, seedCards: arrS({ prompt: STR, recall: STR, trap: STR }, ["prompt", "recall"]) }),
		answerSchema: objS({ cards: arrS({ prompt: STR, recall: STR, trap: STR }, ["prompt", "recall", "trap"]), markdown: STR }, ["cards", "markdown"]),
	},
	lp_micro_code: {
		label: "Micro-Code & Edge Cases",
		description: "Monospace code editor paired with structured edge-case input/expected pairs.",
		payloadSchema: objS({ title: STR, prompt: STR, language: STR, starterCode: STR, seedCases: CASE_ARR }),
		answerSchema: objS({ language: STR, code: STR, cases: CASE_ARR, markdown: STR }, ["language", "code", "cases", "markdown"]),
	},
};

export const ARTIFACT_QUESTION_DEFINITIONS = ARTIFACT_WIDGET_IDS.map((id) => ({
	id,
	label: WIDGET_SPECS[id].label,
	contractVersion: 1,
	showThinking: true,
	questionSchema: WIDGET_SPECS[id].payloadSchema,
	answerSchema: WIDGET_SPECS[id].answerSchema,
	probe: {
		toolName: `${id}_question`,
		description: `Pose a ${WIDGET_SPECS[id].label} generative artifact prompt during probing. ${WIDGET_SPECS[id].description}`,
	},
	teach: {
		toolName: `${id}_question`,
		description: `Pose a ${WIDGET_SPECS[id].label} generative artifact prompt. ${WIDGET_SPECS[id].description}`,
	},
}));

export const ARTIFACT_PROBLEM_DEFINITIONS = ARTIFACT_WIDGET_IDS.map((id) => ({
	id,
	label: WIDGET_SPECS[id].label,
	contractVersion: 1,
	tool: {
		toolName: `${id}_problem`,
		description: `Pose a ${WIDGET_SPECS[id].label} practice artifact. ${WIDGET_SPECS[id].description}`,
	},
	problemSchema: WIDGET_SPECS[id].payloadSchema,
	submissionSchema: WIDGET_SPECS[id].answerSchema,
}));
