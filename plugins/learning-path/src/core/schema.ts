/** Learning Paths v2 — Single-source TypeBox domain schemas and validators. */
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";

export const NODE_TYPES = ["holistic", "concept", "contrast", "skill", "checkpoint", "bridge"] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const PROGRESSION_STATES = ["unstarted", "in_progress", "consolidated"] as const;
export type ProgressionState = (typeof PROGRESSION_STATES)[number];
export const CHILD_SESSION_KINDS = ["teaching", "practice"] as const;
export type ChildSessionKind = (typeof CHILD_SESSION_KINDS)[number];
export const ERROR_CATEGORIES = ["misconception", "discrimination_error", "prerequisite_gap", "procedural_slip", "cue_failure"] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];
export const PIVOT_STATUSES = ["pending", "accepted", "dismissed"] as const;
export type PivotStatus = (typeof PIVOT_STATUSES)[number];
export const PIVOT_PROPOSAL_TYPES = ["bridge", "contrast", "skill", "holistic"] as const;
export type PivotProposalType = (typeof PIVOT_PROPOSAL_TYPES)[number];
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelName = (typeof THINKING_LEVELS)[number];
export const CANONICAL_REF_KINDS = ["textbook", "course", "specification"] as const;
export type CanonicalRefKind = (typeof CANONICAL_REF_KINDS)[number];
export const ARTIFACT_TYPES = ["micro_code", "relational_map", "encoding_exercise", "derivation_trace", "retrieval_cue", "none"] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];
export const WORKSPACE_ITEM_KINDS = ["note", "source", "session_artifact", "code"] as const;
export type WorkspaceItemKind = (typeof WORKSPACE_ITEM_KINDS)[number];
export const WORKSPACE_LINK_RELS = ["grounds", "informs", "produced_by"] as const;
export type WorkspaceLinkRel = (typeof WORKSPACE_LINK_RELS)[number];

export const MAX_PATH_TAGS = 8;
export const MAX_PATH_TAG_LENGTH = 40;
export const MAX_PATH_FOLDER_SEGMENTS = 6;
export const MAX_PATH_FOLDER_SEGMENT_LENGTH = 40;
export const MAX_WORKSPACE_ITEMS = 300;
export const MAX_WORKSPACE_ITEM_TITLE_LENGTH = 200;
export const MAX_WORKSPACE_NOTE_BYTES = 256 * 1024;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ADDED_BY_RE = /^(architect|session):[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const isSourceId = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);

const S = (max: number, min = 1) => Type.String({ minLength: min, maxLength: max });
const Opt = Type.Optional;
const NullOr = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);
const litUnion = <T extends readonly string[]>(values: T) =>
	Type.Union(values.map((v) => Type.Literal(v)) as [ReturnType<typeof Type.Literal<T[number]>>, ...ReturnType<typeof Type.Literal<T[number]>>[]]);

export const NodeTypeSchema = litUnion(NODE_TYPES);
export const ProgressionStateSchema = litUnion(PROGRESSION_STATES);
export const ChildSessionKindSchema = litUnion(CHILD_SESSION_KINDS);
export const ErrorCategorySchema = litUnion(ERROR_CATEGORIES);
export const PivotStatusSchema = litUnion(PIVOT_STATUSES);
export const PivotProposalTypeSchema = litUnion(PIVOT_PROPOSAL_TYPES);
export const ThinkingLevelSchema = litUnion(THINKING_LEVELS);
export const ArtifactTypeSchema = litUnion(ARTIFACT_TYPES);
export const WorkspaceItemKindSchema = litUnion(WORKSPACE_ITEM_KINDS);
export const WorkspaceLinkRelSchema = litUnion(WORKSPACE_LINK_RELS);
export const CanonicalRefKindSchema = litUnion(CANONICAL_REF_KINDS);

export interface ArtifactCatalogEntry {
	readonly type: ArtifactType;
	readonly label: string;
	readonly bestFor: readonly NodeType[];
	readonly justification: string;
}

/** Verbatim pedagogical justifications from FRAMEWORK.md Principle 6. */
export const ARTIFACT_CATALOG: readonly ArtifactCatalogEntry[] = [
	{
		type: "micro_code", label: "Micro-Code / Implementation", bestFor: ["concept", "skill", "checkpoint"],
		justification: "Eliminates hand-waving: an interpreter, compiler, or test case exposes hidden assumptions and edge-case gaps immediately.",
	},
	{
		type: "relational_map", label: "Relational Map / Diagram", bestFor: ["holistic", "contrast"],
		justification: 'Externalizes mental structure: forcing explicit node-and-edge labels reveals whether you understand actual causal/logical links or merely know two terms are "related."',
	},
	{
		type: "encoding_exercise", label: "Encoding / Compression Exercise", bestFor: ["concept", "contrast", "bridge"],
		justification: "Harnesses the generation effect: reconstructing and compressing an idea in your own words creates durable retrieval pathways that passive review cannot.",
	},
	{
		type: "derivation_trace", label: "Derivation / Worked Trace", bestFor: ["concept", "skill"],
		justification: "Verifies step-by-step causal continuity without relying on the textbook's visual scaffolding.",
	},
	{
		type: "retrieval_cue", label: "Retrieval Cue / Flashcard Seed", bestFor: ["skill"],
		justification: "Crystallizes atomic hooks and heuristics after comprehension is established so tactical fluency stays sharp.",
	},
	{
		type: "none", label: "None / Conversation-only", bestFor: [...NODE_TYPES],
		justification: "Conversation alone is a legitimate choice; keep it when a learner prefers dialogue, while remembering that no generated artifact means less protection against the illusion of competence.",
	},
];

export function artifactCatalogEntry(type: ArtifactType): ArtifactCatalogEntry {
	const entry = ARTIFACT_CATALOG.find((c) => c.type === type);
	if (!entry) throw new Error(`Unknown artifact type: ${String(type)}`);
	return entry;
}

export function recommendedArtifactsFor(nodeType: NodeType): readonly ArtifactType[] {
	const list = ARTIFACT_CATALOG.filter((e) => e.type !== "none" && e.bestFor.includes(nodeType)).map((e) => e.type);
	return list.length > 0 ? list : ["none"];
}

export const defaultArtifactFor = (nodeType: NodeType): ArtifactType => recommendedArtifactsFor(nodeType)[0] ?? "none";

// ─── TypeBox Domain Schemas ─────────────────────────────────────────────────

export const GraphConceptLinkSchema = Type.Object({ nodeId: S(128), label: S(300) });
export type GraphConceptLink = Static<typeof GraphConceptLinkSchema>;

export const ArtifactConfigSchema = Type.Object({ type: ArtifactTypeSchema, instructions: Opt(S(2000)) });
export type ArtifactConfig = Static<typeof ArtifactConfigSchema>;

export const SourceAnchorSchema = Type.Object({
	reference: S(200), chapter: Opt(S(120)), section: Opt(S(120)), pages: Opt(S(120)), readingId: Opt(S(128)),
});
export type SourceAnchor = Static<typeof SourceAnchorSchema>;

export const CanonicalReferenceSchema = Type.Object({
	title: S(300), author: Opt(S(200)), edition: Opt(S(120)), kind: CanonicalRefKindSchema,
});
export type CanonicalReference = Static<typeof CanonicalReferenceSchema>;

export const UploadedSourceReferenceSchema = Type.Object({
	sourceId: S(36, 36), name: S(300), uploadedAt: S(32, 20), byteSize: Opt(Type.Integer({ minimum: 0 })), sha256: Opt(S(64, 64)),
});
export type UploadedSourceReference = Static<typeof UploadedSourceReferenceSchema>;

export const ReadingReferenceSchema = Type.Object({ readingId: S(128), title: S(300), addedAt: Opt(S(32, 20)) });
export type ReadingReference = Static<typeof ReadingReferenceSchema>;

export const SourceSpineSchema = Type.Union([
	Type.Object({ mode: Type.Literal("canonical"), references: Type.Array(CanonicalReferenceSchema, { minItems: 1 }), supplements: Opt(Type.Array(UploadedSourceReferenceSchema, { minItems: 1 })) }),
	Type.Object({ mode: Type.Literal("uploaded"), sources: Type.Array(UploadedSourceReferenceSchema, { minItems: 1 }), supplements: Opt(Type.Array(CanonicalReferenceSchema, { minItems: 1 })) }),
	Type.Object({ mode: Type.Literal("reading"), readings: Type.Array(ReadingReferenceSchema, { minItems: 1 }), supplements: Opt(Type.Array(CanonicalReferenceSchema, { minItems: 1 })) }),
]);
export type SourceSpine = Static<typeof SourceSpineSchema>;

export const ChildSessionLinkSchema = Type.Object({ chatId: S(128), kind: ChildSessionKindSchema, createdAt: S(32, 20), label: S(200) });
export type ChildSessionLink = Static<typeof ChildSessionLinkSchema>;

export const ErrorEntrySchema = Type.Object({
	id: S(128), category: ErrorCategorySchema, summary: S(2000), resolved: Type.Boolean(),
	createdAt: S(32, 20), resolvedAt: Opt(S(32, 20)), notes: Opt(S(2000)), sessionChatId: Opt(S(128)),
});
export type ErrorEntry = Static<typeof ErrorEntrySchema>;

export const PivotSuggestionSchema = Type.Object({
	id: S(128), status: PivotStatusSchema, proposalType: PivotProposalTypeSchema, title: S(300),
	goal: Opt(S(4000)), rationale: S(2000), createdAt: S(32, 20), resolvedAt: Opt(S(32, 20)), insertedNodeId: Opt(S(128)),
});
export type PivotSuggestion = Static<typeof PivotSuggestionSchema>;

export const PathNodeSchema = Type.Object({
	id: S(128), type: NodeTypeSchema, title: S(300), goal: S(4000), sourceAnchor: SourceAnchorSchema,
	lightPreReading: Opt(S(1000)), readingId: Opt(S(128)), graphConceptLinks: Opt(Type.Array(GraphConceptLinkSchema)),
	interleavesNodeIds: Type.Array(S(128)), progression: ProgressionStateSchema,
	artifactConfig: Opt(NullOr(ArtifactConfigSchema)), artifactNote: Opt(S(2000)),
	childSessions: Type.Array(ChildSessionLinkSchema), errors: Type.Array(ErrorEntrySchema), pivotSuggestions: Type.Array(PivotSuggestionSchema),
});
export type PathNode = Static<typeof PathNodeSchema>;

export const PathModuleSchema = Type.Object({
	id: S(128), title: S(300), goal: Opt(S(4000)), nodes: Type.Array(PathNodeSchema, { minItems: 1 }),
});
export type PathModule = Static<typeof PathModuleSchema>;

export const LearningPathSchema = Type.Object({
	id: S(128), title: S(300), goal: S(4000), createdAt: S(32, 20), updatedAt: S(32, 20),
	sourceSpine: SourceSpineSchema, modules: Type.Array(PathModuleSchema, { minItems: 1 }),
	artifactDefault: Opt(NullOr(ArtifactTypeSchema)),
	tags: Opt(Type.Array(S(MAX_PATH_TAG_LENGTH), { maxItems: MAX_PATH_TAGS })),
	folder: Opt(S(MAX_PATH_FOLDER_SEGMENTS * (MAX_PATH_FOLDER_SEGMENT_LENGTH + 1))),
	architectChatId: Opt(NullOr(S(128))),
});
export type LearningPath = Static<typeof LearningPathSchema>;

export const WorkspaceItemLinkSchema = Type.Object({ to: S(128), rel: WorkspaceLinkRelSchema });
export type WorkspaceItemLink = Static<typeof WorkspaceItemLinkSchema>;

export const WorkspaceItemSchema = Type.Object({
	id: S(36, 36), kind: WorkspaceItemKindSchema, title: S(MAX_WORKSPACE_ITEM_TITLE_LENGTH),
	sourceId: Opt(S(36, 36)), byteSize: Opt(Type.Integer({ minimum: 0 })), sha256: Opt(S(64, 64)),
	addedAt: S(32, 20), addedBy: S(137), caption: Opt(S(2000)), links: Type.Array(WorkspaceItemLinkSchema),
});
export type WorkspaceItem = Static<typeof WorkspaceItemSchema>;

export const WorkspaceManifestSchema = Type.Object({
	schemaVersion: Type.Integer({ minimum: 1 }), pathId: S(128), updatedAt: S(32, 20),
	items: Type.Array(WorkspaceItemSchema, { maxItems: MAX_WORKSPACE_ITEMS }),
});
export type WorkspaceManifest = Static<typeof WorkspaceManifestSchema>;

export const ArchitectModelSchema = Type.Object({ provider: S(200), id: S(200) });
export const ArchitectPreferencesSchema = Type.Object({
	followHostSlot: Type.Boolean(), model: Opt(ArchitectModelSchema), thinkingLevel: Opt(ThinkingLevelSchema),
});
export type ArchitectPreferences = Static<typeof ArchitectPreferencesSchema>;
export interface ArchitectModelConfig { readonly provider: string; readonly id: string; readonly thinkingLevel?: ThinkingLevelName; }

export const ArtifactDefaultsSchema = Type.Object({
	holistic: Opt(ArtifactTypeSchema), concept: Opt(ArtifactTypeSchema), contrast: Opt(ArtifactTypeSchema),
	skill: Opt(ArtifactTypeSchema), checkpoint: Opt(ArtifactTypeSchema), bridge: Opt(ArtifactTypeSchema),
});
export const PluginConfigSchema = Type.Object({
	artifactDefaults: ArtifactDefaultsSchema, architect: Opt(ArchitectPreferencesSchema),
	graphContextEnabled: Opt(Type.Boolean()), mapRevisitEnabled: Opt(Type.Boolean()),
});
export type PluginConfig = Static<typeof PluginConfigSchema>;
export const defaultPluginConfig = (): PluginConfig => ({ artifactDefaults: {} });

// ─── Runtime Validation & Invariants ────────────────────────────────────────

export interface ValidationIssue { readonly path: string; readonly message: string; }
export type ValidationResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export class DomainValidationError extends Error {
	readonly issues: readonly ValidationIssue[];
	constructor(issues: readonly ValidationIssue[]) {
		super(issues.map((i) => `${i.path}: ${i.message}`).join("; "));
		this.name = "DomainValidationError";
		this.issues = issues;
	}
}

function fail(p: string, message: string): never { throw new DomainValidationError([{ path: p, message }]); }

function checkClean(value: string, p: string): void {
	if (value !== value.trim()) fail(p, "must not have leading or trailing whitespace");
	if (CTRL_RE.test(value)) fail(p, "must not contain control characters");
}
function checkId(value: string, p: string): void {
	checkClean(value, p);
	if (!ID_RE.test(value)) fail(p, "must be an id: letters, digits, '.', '_', ':' or '-'");
}
function checkTs(value: string, p: string): void {
	if (!TS_RE.test(value) || !Number.isFinite(Date.parse(value))) fail(p, "must be an ISO-8601 UTC timestamp");
}
function checkUnique<T>(items: readonly T[], p: string, keyOf: (item: T) => string): void {
	const seen = new Set<string>();
	items.forEach((item, i) => {
		const k = keyOf(item);
		if (seen.has(k)) fail(`${p}[${i}]`, `duplicate value "${k}"`);
		seen.add(k);
	});
}
function checkStrings(obj: Record<string, unknown>, base: string): void {
	for (const [k, v] of Object.entries(obj)) if (typeof v === "string") checkClean(v, `${base}.${k}`);
}
function cleanAndCheck<T extends TSchema>(schema: T, value: unknown, rootPath: string): Static<T> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) fail(rootPath, "must be an object");
	const cleaned = Value.Clean(schema, Value.Clone(value));
	if (!Value.Check(schema, cleaned)) {
		const issues: ValidationIssue[] = [];
		for (const err of Value.Errors(schema, cleaned)) {
			const rel = err.instancePath ? err.instancePath.replace(/^\//, "").replace(/\//g, ".") : "";
			issues.push({ path: rel ? `${rootPath}.${rel}` : rootPath, message: err.message });
			if (issues.length >= 12) break;
		}
		throw new DomainValidationError(issues.length > 0 ? issues : [{ path: rootPath, message: "schema validation failed" }]);
	}
	return cleaned as Static<T>;
}

export function parsePathTag(value: unknown, p: string): string {
	if (typeof value !== "string" || value.length < 1 || value.length > MAX_PATH_TAG_LENGTH) fail(p, `must be 1-${MAX_PATH_TAG_LENGTH} chars`);
	checkClean(value, p);
	return value;
}

export function parsePathFolder(value: unknown, p: string): string {
	if (typeof value !== "string" || value.length < 1) fail(p, "must be a non-empty string");
	checkClean(value, p);
	const segs = value.split("/");
	if (segs.length > MAX_PATH_FOLDER_SEGMENTS) fail(p, `at most ${MAX_PATH_FOLDER_SEGMENTS} levels`);
	segs.forEach((seg, i) => {
		const lp = `${p} (level ${i + 1})`;
		if (!seg.length) fail(lp, "must not be empty");
		if (seg.length > MAX_PATH_FOLDER_SEGMENT_LENGTH) fail(lp, `at most ${MAX_PATH_FOLDER_SEGMENT_LENGTH} chars`);
		if (seg !== seg.trim()) fail(lp, "must not have leading or trailing whitespace");
	});
	return value;
}

function checkUploadedSource(src: UploadedSourceReference, p: string): void {
	if (!isSourceId(src.sourceId)) fail(`${p}.sourceId`, "must be a UUID");
	checkClean(src.name, `${p}.name`);
	checkTs(src.uploadedAt, `${p}.uploadedAt`);
	if (src.sha256 !== undefined && !SHA256_RE.test(src.sha256)) fail(`${p}.sha256`, "must be lowercase hex SHA-256");
}

export function parseUploadedSourceReference(value: unknown): UploadedSourceReference {
	const parsed = cleanAndCheck(UploadedSourceReferenceSchema, value, "source");
	checkUploadedSource(parsed, "source");
	return parsed;
}

export function parseLearningPath(value: unknown): LearningPath {
	const p = cleanAndCheck(LearningPathSchema, value, "path");
	checkId(p.id, "path.id");
	checkClean(p.title, "path.title");
	checkClean(p.goal, "path.goal");
	checkTs(p.createdAt, "path.createdAt");
	checkTs(p.updatedAt, "path.updatedAt");
	if (typeof p.architectChatId === "string") checkId(p.architectChatId, "path.architectChatId");
	if (p.tags) { p.tags.forEach((t, i) => parsePathTag(t, `path.tags[${i}]`)); checkUnique(p.tags, "path.tags", (t) => t.toLowerCase()); }
	if (p.folder !== undefined) parsePathFolder(p.folder, "path.folder");

	const sp = p.sourceSpine;
	if (sp.mode === "canonical") {
		sp.references.forEach((r, i) => checkStrings(r, `path.sourceSpine.references[${i}]`));
		checkUnique(sp.references, "path.sourceSpine.references", (r) => r.title);
		sp.supplements?.forEach((s, i) => checkUploadedSource(s, `path.sourceSpine.supplements[${i}]`));
		if (sp.supplements) checkUnique(sp.supplements, "path.sourceSpine.supplements", (s) => s.sourceId.toLowerCase());
	} else if (sp.mode === "uploaded") {
		sp.sources.forEach((s, i) => checkUploadedSource(s, `path.sourceSpine.sources[${i}]`));
		checkUnique(sp.sources, "path.sourceSpine.sources", (s) => s.sourceId.toLowerCase());
		sp.supplements?.forEach((r, i) => checkStrings(r, `path.sourceSpine.supplements[${i}]`));
		if (sp.supplements) checkUnique(sp.supplements, "path.sourceSpine.supplements", (r) => r.title);
	} else {
		sp.readings.forEach((r, i) => {
			checkId(r.readingId, `path.sourceSpine.readings[${i}].readingId`);
			checkClean(r.title, `path.sourceSpine.readings[${i}].title`);
			if (r.addedAt) checkTs(r.addedAt, `path.sourceSpine.readings[${i}].addedAt`);
		});
		checkUnique(sp.readings, "path.sourceSpine.readings", (r) => r.readingId);
		sp.supplements?.forEach((r, i) => checkStrings(r, `path.sourceSpine.supplements[${i}]`));
		if (sp.supplements) checkUnique(sp.supplements, "path.sourceSpine.supplements", (r) => r.title);
	}

	const modIds = new Set<string>();
	const nodeMap = new Map<string, PathNode>();
	p.modules.forEach((mod, mi) => {
		const mp = `path.modules[${mi}]`;
		checkId(mod.id, `${mp}.id`);
		if (modIds.has(mod.id)) fail("path.modules", `duplicate module id "${mod.id}"`);
		modIds.add(mod.id);
		checkClean(mod.title, `${mp}.title`);
		if (mod.goal !== undefined) checkClean(mod.goal, `${mp}.goal`);
		mod.nodes.forEach((n, ni) => {
			const np = `${mp}.nodes[${ni}]`;
			checkId(n.id, `${np}.id`);
			if (nodeMap.has(n.id)) fail("path.modules", `duplicate node id "${n.id}"`);
			nodeMap.set(n.id, n);
			checkClean(n.title, `${np}.title`);
			checkClean(n.goal, `${np}.goal`);
			checkStrings(n.sourceAnchor, `${np}.sourceAnchor`);
			if (n.sourceAnchor.readingId) checkId(n.sourceAnchor.readingId, `${np}.sourceAnchor.readingId`);
			if (n.readingId) checkId(n.readingId, `${np}.readingId`);
			if (n.lightPreReading) checkClean(n.lightPreReading, `${np}.lightPreReading`);
			if (n.artifactConfig?.instructions) checkClean(n.artifactConfig.instructions, `${np}.artifactConfig.instructions`);
			if (n.artifactNote) checkClean(n.artifactNote, `${np}.artifactNote`);
			if (n.graphConceptLinks) {
				n.graphConceptLinks.forEach((l, li) => { checkId(l.nodeId, `${np}.graphConceptLinks[${li}].nodeId`); checkClean(l.label, `${np}.graphConceptLinks[${li}].label`); });
				checkUnique(n.graphConceptLinks, `${np}.graphConceptLinks`, (l) => l.nodeId);
			}
			checkUnique(n.interleavesNodeIds, `${np}.interleavesNodeIds`, (id) => id);
			n.childSessions.forEach((cs, ci) => { checkId(cs.chatId, `${np}.childSessions[${ci}].chatId`); checkTs(cs.createdAt, `${np}.childSessions[${ci}].createdAt`); checkClean(cs.label, `${np}.childSessions[${ci}].label`); });
			n.errors.forEach((e, ei) => {
				const ep = `${np}.errors[${ei}]`;
				checkId(e.id, `${ep}.id`); checkClean(e.summary, `${ep}.summary`); checkTs(e.createdAt, `${ep}.createdAt`);
				if (e.resolvedAt) checkTs(e.resolvedAt, `${ep}.resolvedAt`);
				if (e.resolved !== (e.resolvedAt !== undefined)) fail(ep, e.resolved ? "resolved error needs resolvedAt" : "unresolved error must not carry resolvedAt");
				if (e.notes) checkClean(e.notes, `${ep}.notes`);
				if (e.sessionChatId) checkId(e.sessionChatId, `${ep}.sessionChatId`);
			});
			n.pivotSuggestions.forEach((pv, pi) => {
				const pp = `${np}.pivotSuggestions[${pi}]`;
				checkId(pv.id, `${pp}.id`); checkClean(pv.title, `${pp}.title`); checkClean(pv.rationale, `${pp}.rationale`); checkTs(pv.createdAt, `${pp}.createdAt`);
				if (pv.resolvedAt) checkTs(pv.resolvedAt, `${pp}.resolvedAt`);
				if ((pv.status !== "pending") !== (pv.resolvedAt !== undefined)) fail(pp, pv.status === "pending" ? "pending pivot must not carry resolvedAt" : `${pv.status} pivot needs resolvedAt`);
				if (pv.insertedNodeId) checkId(pv.insertedNodeId, `${pp}.insertedNodeId`);
			});
		});
	});
	for (const n of nodeMap.values()) {
		if (n.interleavesNodeIds.includes(n.id)) fail(`node "${n.id}".interleavesNodeIds`, "must not reference self");
		for (const target of n.interleavesNodeIds) if (!nodeMap.has(target)) fail(`node "${n.id}".interleavesNodeIds`, `unknown node id "${target}"`);
		for (const pv of n.pivotSuggestions) if (pv.insertedNodeId && !nodeMap.has(pv.insertedNodeId)) fail(`node "${n.id}".pivotSuggestions`, `unknown inserted node id "${pv.insertedNodeId}"`);
	}
	return p;
}

const wrapResult = <T>(fn: (v: unknown) => T) => (value: unknown): ValidationResult<T> => {
	try { return { ok: true, value: fn(value) }; }
	catch (err) { if (err instanceof DomainValidationError) return { ok: false, issues: err.issues }; throw err; }
};

export const validateLearningPath = wrapResult(parseLearningPath);

export function parsePluginConfig(value: unknown): PluginConfig {
	if (value === null || typeof value !== "object" || Array.isArray(value)) fail("config", "must be an object");
	const raw = value as Record<string, unknown>;
	if (raw.artifactDefaults !== undefined) {
		if (raw.artifactDefaults === null || typeof raw.artifactDefaults !== "object" || Array.isArray(raw.artifactDefaults)) fail("config.artifactDefaults", "must be an object");
		for (const key of Object.keys(raw.artifactDefaults as Record<string, unknown>)) {
			if (!(NODE_TYPES as readonly string[]).includes(key)) fail("config.artifactDefaults", `unknown node type "${key}"`);
		}
	}
	const norm = {
		...raw,
		artifactDefaults: raw.artifactDefaults ?? {},
		...(raw.architect && typeof raw.architect === "object" && !Array.isArray(raw.architect)
			? { architect: { followHostSlot: true, ...(raw.architect as Record<string, unknown>) } }
			: {}),
	};
	const cfg = cleanAndCheck(PluginConfigSchema, norm, "config");
	if (cfg.architect) {
		if (cfg.architect.followHostSlot && (cfg.architect.model !== undefined || cfg.architect.thinkingLevel !== undefined)) {
			fail("config.architect", "must not carry a model or thinking level while following the host slot");
		}
		if (!cfg.architect.followHostSlot) {
			if (!cfg.architect.model) fail("config.architect.model", "is required when not following the host slot");
			checkClean(cfg.architect.model.provider, "config.architect.model.provider");
			checkClean(cfg.architect.model.id, "config.architect.model.id");
		}
	}
	return cfg;
}
export const validatePluginConfig = wrapResult(parsePluginConfig);

function checkWorkspaceItem(item: WorkspaceItem, p: string): void {
	if (!isSourceId(item.id)) fail(`${p}.id`, "must be a UUID");
	checkClean(item.title, `${p}.title`);
	if (item.kind === "source") {
		if (!item.sourceId || !isSourceId(item.sourceId)) fail(`${p}.sourceId`, 'UUID required for kind "source"');
	} else if (item.sourceId !== undefined) fail(`${p}.sourceId`, 'only allowed on kind "source"');
	if (item.sha256 && !SHA256_RE.test(item.sha256)) fail(`${p}.sha256`, "must be lowercase hex SHA-256");
	checkTs(item.addedAt, `${p}.addedAt`);
	checkClean(item.addedBy, `${p}.addedBy`);
	if (item.addedBy !== "learner" && !ADDED_BY_RE.test(item.addedBy)) fail(`${p}.addedBy`, 'must be "learner", "architect:<id>" or "session:<id>"');
	if (item.caption) checkClean(item.caption, `${p}.caption`);
	item.links.forEach((l, i) => { if (l.to !== "space") checkId(l.to, `${p}.links[${i}].to`); });
	checkUnique(item.links, `${p}.links`, (l) => `${l.rel}:${l.to}`);
}

export function parseWorkspaceItem(value: unknown): WorkspaceItem {
	const item = cleanAndCheck(WorkspaceItemSchema, value, "item");
	checkWorkspaceItem(item, "item");
	return item;
}
export function parseWorkspaceManifest(value: unknown): WorkspaceManifest {
	const m = cleanAndCheck(WorkspaceManifestSchema, value, "manifest");
	checkId(m.pathId, "manifest.pathId");
	checkTs(m.updatedAt, "manifest.updatedAt");
	m.items.forEach((item, i) => checkWorkspaceItem(item, `manifest.items[${i}]`));
	checkUnique(m.items, "manifest.items", (item) => item.id);
	return m;
}
export const validateWorkspaceManifest = wrapResult(parseWorkspaceManifest);

export function formatSourceAnchor(anchor: SourceAnchor): string {
	const parts = [anchor.chapter && `chapter ${anchor.chapter}`, anchor.section && `section ${anchor.section}`, anchor.pages && `pages ${anchor.pages}`].filter(Boolean);
	return parts.length === 0 ? anchor.reference : `${anchor.reference} — ${parts.join(", ")}`;
}
