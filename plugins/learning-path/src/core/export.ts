/** Learning Paths v2 — Deterministic JSON and Markdown exports (preserving workspace notes verbatim). */
import {
	artifactCatalogEntry, defaultArtifactFor, formatSourceAnchor, parseLearningPath,
	type ArtifactType, type CanonicalReference, type ErrorCategory, type LearningPath,
	type NodeType, type PathNode, type PluginConfig, type ProgressionState, type SourceSpine,
	type UploadedSourceReference, type WorkspaceItem,
} from "./schema.ts";

export const EXPORT_FORMATS = ["json", "markdown"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportedLearningPath {
	readonly pathId: string; readonly title: string; readonly format: ExportFormat;
	readonly filename: string; readonly mimeType: "application/json" | "text/markdown"; readonly content: string;
}
export interface WorkspaceExportItem { readonly item: WorkspaceItem; readonly content: string | null; }

export const NODE_TYPE_LABELS: Readonly<Record<NodeType, string>> = {
	holistic: "Holistic", concept: "Concept", contrast: "Contrast", skill: "Skill", checkpoint: "Checkpoint", bridge: "Bridge",
};
export const PROGRESSION_LABELS: Readonly<Record<ProgressionState, string>> = {
	unstarted: "Unstarted", in_progress: "In progress", consolidated: "Consolidated",
};
export const ERROR_CATEGORY_LABELS: Readonly<Record<ErrorCategory, string>> = {
	misconception: "Misconception", discrimination_error: "Discrimination error",
	prerequisite_gap: "Prerequisite gap", procedural_slip: "Procedural slip", cue_failure: "Cue failure",
};

const slugify = (v: string): string =>
	v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");

export const exportFilename = (path: Pick<LearningPath, "id" | "title">, format: ExportFormat): string =>
	`${slugify(path.title) || slugify(path.id) || "learning-path"}.${format === "json" ? "json" : "md"}`;

export function exportLearningPathAsJson(path: LearningPath, alreadyValidated = false): string {
	return `${JSON.stringify(alreadyValidated ? path : parseLearningPath(path), null, 2)}\n`;
}

const fmtCanonical = (r: CanonicalReference): string => {
	const d = [r.author, r.edition ? `edition ${r.edition}` : undefined].filter(Boolean);
	return `${r.title}${d.length ? ` — ${d.join(" — ")}` : ""} — ${r.kind}`;
};
const fmtUploaded = (s: UploadedSourceReference): string => `${s.name} (\`${s.sourceId}\`)`;

function formatSpineLines(spine: SourceSpine): string[] {
	if (spine.mode === "canonical") {
		return ["- **Mode:** Canonical references", ...spine.references.map((r) => `- **Reference:** ${fmtCanonical(r)}`), ...(spine.supplements ?? []).map((s) => `- **Uploaded supplement:** ${fmtUploaded(s)}`)];
	}
	if (spine.mode === "uploaded") {
		return ["- **Mode:** Uploaded corpus", ...spine.sources.map((s) => `- **Source:** ${fmtUploaded(s)}`), ...(spine.supplements ?? []).map((r) => `- **Canonical supplement:** ${fmtCanonical(r)}`)];
	}
	return ["- **Mode:** Twig readings", ...spine.readings.map((r) => `- **Reading:** ${r.title} (\`${r.readingId}\`)`), ...(spine.supplements ?? []).map((r) => `- **Canonical supplement:** ${fmtCanonical(r)}`)];
}

const effectiveArtifact = (path: LearningPath, node: PathNode, config?: PluginConfig): ArtifactType =>
	node.artifactConfig?.type ?? path.artifactDefault ?? config?.artifactDefaults?.[node.type] ?? defaultArtifactFor(node.type);

function formatNodeLines(path: LearningPath, node: PathNode, titles: ReadonlyMap<string, string>, config?: PluginConfig): string[] {
	const lines = [
		`#### ${node.title}`, "",
		`- **Type:** ${NODE_TYPE_LABELS[node.type]} · **Progression:** ${PROGRESSION_LABELS[node.progression]} · **ID:** \`${node.id}\``,
		`- **Goal:** ${node.goal}`,
		`- **Source anchor:** ${formatSourceAnchor(node.sourceAnchor)}`,
	];
	const readingId = node.readingId ?? node.sourceAnchor.readingId;
	if (readingId) lines.push(`- **Linked reading:** \`${readingId}\``);
	if (node.graphConceptLinks?.length) lines.push(`- **Graph concepts:** ${node.graphConceptLinks.map((c) => `${c.label} (\`${c.nodeId}\`)`).join(", ")}`);
	if (node.lightPreReading) lines.push(`- **Light pre-reading:** ${node.lightPreReading}`);
	if (node.interleavesNodeIds.length) lines.push(`- **Interleaves:** ${node.interleavesNodeIds.map((id) => `${titles.get(id) ?? id} (\`${id}\`)`).join(", ")}`);
	const art = effectiveArtifact(path, node, config);
	lines.push(`- **Artifact:** ${artifactCatalogEntry(art).label}${node.artifactConfig?.instructions ? ` — ${node.artifactConfig.instructions}` : ""}`);
	if (node.artifactNote) lines.push(`- **Artifact note:** ${node.artifactNote}`);
	if (node.childSessions.length) {
		lines.push("- **Child sessions:**", ...node.childSessions.map((cs) => `  - ${cs.kind === "teaching" ? "Teaching" : "Practice"}: ${cs.label} (\`${cs.chatId}\`)`));
	}
	if (node.errors.length) {
		lines.push("- **Error ledger:**", ...node.errors.map((e) => `  - [${e.resolved ? "x" : " "}] **${ERROR_CATEGORY_LABELS[e.category]}:** ${e.summary}${e.notes ? ` — Notes: ${e.notes}` : ""}`));
	}
	if (node.pivotSuggestions.length) {
		lines.push("- **Pivot suggestions:**", ...node.pivotSuggestions.map((pv) => `  - [${pv.status}] **${NODE_TYPE_LABELS[pv.proposalType]} — ${pv.title}:** ${pv.rationale}`));
	}
	return lines;
}

function formatWorkspace(items: readonly WorkspaceExportItem[], titles: ReadonlyMap<string, string>): string[] {
	const lines = ["## Workspace", "", "The learner's own material for this path, oldest first. Note content is verbatim."];
	for (const { item, content } of [...items].sort((a, b) => a.item.addedAt.localeCompare(b.item.addedAt))) {
		lines.push("", `#### ${item.title}`, "", `- **Kind:** ${item.kind} · **Added by:** ${item.addedBy} · **Added at:** ${item.addedAt}`);
		if (item.links.length) lines.push(`- **Links:** ${item.links.map((l) => `${l.rel} -> ${l.to === "space" ? "workspace" : titles.get(l.to) ?? l.to}`).join(", ")}`);
		if (item.caption) lines.push(`- **Caption:** ${item.caption}`);
		if (item.kind === "source") lines.push(`- **Source:** \`${item.sourceId}\` (global sources library)`);
		if (content !== null) lines.push("", content.replace(/\n+$/, ""));
	}
	return lines;
}

export function exportLearningPathAsMarkdown(path: LearningPath, config?: PluginConfig, workspace: readonly WorkspaceExportItem[] = [], alreadyValidated = false): string {
	const parsed = alreadyValidated ? path : parseLearningPath(path);
	const nodes = parsed.modules.flatMap((m) => m.nodes);
	const titles = new Map(nodes.map((n) => [n.id, n.title]));
	const consolidated = nodes.filter((n) => n.progression === "consolidated").length;
	const inProgress = nodes.filter((n) => n.progression === "in_progress").length;
	const blocks: string[] = [
		`# ${parsed.title}\n\n${parsed.goal}`,
		[
			`- **Path ID:** \`${parsed.id}\``,
			`- **Progress:** ${consolidated} of ${nodes.length} nodes consolidated · ${inProgress} in progress`,
			`- **Created:** ${parsed.createdAt}`,
			`- **Updated:** ${parsed.updatedAt}`,
			...(parsed.tags?.length ? [`- **Tags:** ${parsed.tags.join(", ")}`] : []),
			...(parsed.folder ? [`- **Folder:** ${parsed.folder}`] : []),
			...(parsed.artifactDefault ? [`- **Default artifact:** ${artifactCatalogEntry(parsed.artifactDefault).label}`] : []),
		].join("\n"),
		["## Source Spine", "", ...formatSpineLines(parsed.sourceSpine)].join("\n"),
		["## Modules", "", ...parsed.modules.map((m, i) => [`### Module ${i + 1}: ${m.title}`, ...(m.goal ? ["", m.goal] : []), ...m.nodes.flatMap((n) => ["", ...formatNodeLines(parsed, n, titles, config)])].join("\n"))].join("\n\n"),
	];
	if (workspace.length > 0) blocks.push(formatWorkspace(workspace, titles).join("\n"));
	return `${blocks.join("\n\n")}\n`;
}

export function exportLearningPath(path: LearningPath, format: ExportFormat, config?: PluginConfig, workspace: readonly WorkspaceExportItem[] = []): ExportedLearningPath {
	if (typeof format !== "string" || !(EXPORT_FORMATS as readonly string[]).includes(format)) {
		throw new Error(`format must be one of: ${EXPORT_FORMATS.join(", ")}.`);
	}
	const parsed = parseLearningPath(path);
	return {
		pathId: parsed.id, title: parsed.title, format, filename: exportFilename(parsed, format),
		mimeType: format === "json" ? "application/json" : "text/markdown",
		content: format === "json" ? exportLearningPathAsJson(parsed, true) : exportLearningPathAsMarkdown(parsed, config, workspace, true),
	};
}
