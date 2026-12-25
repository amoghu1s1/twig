/** Learning Paths Settings page — Twig Settings Studio controls, artifact defaults with justifications, safe path deletion. */
import type { PluginFrontendContextV2, PluginWidgetHandle } from "learnharness-plugin-api";
import {
	ARTIFACT_CATALOG,
	NODE_TYPES,
	artifactCatalogEntry,
	defaultArtifactFor,
	type ArtifactType,
	type LearningPath,
	type PluginConfig,
} from "../core/schema.ts";
import { ICONS, NODE_TYPE_META, btn, describeError, downloadText, el, rpcCall } from "./dom.ts";

export function mountSettingsPage(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
): () => void {
	const doc = container.ownerDocument;
	let disposed = false;
	let handles: PluginWidgetHandle<unknown>[] = [];

	const clear = () => {
		for (const h of handles.reverse()) h.dispose();
		handles = [];
		container.replaceChildren();
	};

	const render = async () => {
		if (disposed || signal.aborted) return;
		try {
			const [{ config }, { paths }] = await Promise.all([
				rpcCall(ctx, "settings.get", {}),
				rpcCall(ctx, "paths.list", {}),
			]);
			if (disposed || signal.aborted) return;
			clear();

			const root = el(doc, "div", "lp-settings");

			// 1. Experimental Pedagogical Toggles (host SettingsCard rows)
			const toggleHost = el(doc, "div", "lp-settings-section");
			const saveToggle = async (patch: Partial<PluginConfig>) => {
				await rpcCall(ctx, "settings.update", patch);
				await render();
			};
			try {
				handles.push(
					ctx.ui.mountSettingsRows(toggleHost, {
						rows: [
							{
								key: "graphContextEnabled",
								type: "toggle",
								label: "Graph-informed tutoring (private recall)",
								description: "Deliver bounded prior Knowledge Graph propositions silently via middleware.onPrompt so linked tutors check recall without leaking connections.",
								value: config.graphContextEnabled === true,
								onChange: (v: boolean) => saveToggle({ graphContextEnabled: v }),
							},
							{
								key: "mapRevisitEnabled",
								type: "toggle",
								label: "Learner-first earlier relational-map revisits",
								description: "Invite linked Teaching sessions to optionally revisit an earlier saved relational map after the learner draws the current one first.",
								value: config.mapRevisitEnabled === true,
								onChange: (v: boolean) => saveToggle({ mapRevisitEnabled: v }),
							},
						],
					}, { signal }),
				);
			} catch {
				// Fallback checkboxes for minimal test hosts
				const addCheck = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
					const row = el(doc, "label", "lp-check-row");
					const cb = el(doc, "input");
					cb.type = "checkbox";
					cb.checked = checked;
					cb.addEventListener("change", () => onChange(cb.checked));
					row.append(cb, el(doc, "span", "", label));
					toggleHost.append(row);
				};
				addCheck("Graph-informed tutoring", config.graphContextEnabled === true, (v) => { void saveToggle({ graphContextEnabled: v }); });
				addCheck("Earlier relational-map revisits", config.mapRevisitEnabled === true, (v) => { void saveToggle({ mapRevisitEnabled: v }); });
			}
			root.append(toggleHost);

			// 2. Per-Node-Type Generative Artifact Defaults (with inline justifications)
			const artCard = el(doc, "section", "lp-settings-card");
			artCard.append(
				el(doc, "h3", "lp-section-heading", "Default generative artifacts by node type"),
				el(doc, "p", "lp-muted", "Per-node overrides always win. Choose \"None\" for conversation-only study."),
			);
			for (const nt of NODE_TYPES) {
				const current = config.artifactDefaults?.[nt] ?? defaultArtifactFor(nt);
				const row = el(doc, "div", "lp-settings-row");
				const info = el(doc, "div", "lp-settings-row-info");
				info.append(
					el(doc, "strong", "", NODE_TYPE_META[nt].label),
					el(doc, "p", "lp-muted lp-rationale", artifactCatalogEntry(current).justification),
				);
				const sel = el(doc, "select", "lp-select");
				sel.setAttribute("aria-label", `${NODE_TYPE_META[nt].label} default artifact`);
				for (const entry of ARTIFACT_CATALOG) {
					const o = el(doc, "option", "", entry.label) as HTMLOptionElement;
					o.value = entry.type;
					if (entry.type === current) o.selected = true;
					sel.append(o);
				}
				sel.addEventListener("change", () => {
					const nextDefaults = { ...(config.artifactDefaults ?? {}), [nt]: sel.value as ArtifactType };
					void rpcCall(ctx, "settings.update", { artifactDefaults: nextDefaults }).then(() => render());
				});
				row.append(info, sel);
				artCard.append(row);
			}
			root.append(artCard);

			// 3. Export & Safe Path Deletion
			const pathsCard = el(doc, "section", "lp-settings-card");
			pathsCard.append(
				el(doc, "h3", "lp-section-heading", `Stored learning paths (${paths.length})`),
				el(doc, "p", "lp-muted", "Deleting a path removes its path record and workspace notes only. Native chats, Readings, Mistakes, and Knowledge Graph records are never deleted."),
			);
			if (paths.length === 0) {
				pathsCard.append(el(doc, "p", "lp-muted", "No learning paths stored yet."));
			} else {
				for (const p of paths as readonly LearningPath[]) {
					const row = el(doc, "div", "lp-list-row");
					row.append(
						el(doc, "span", "lp-grow-text", p.title),
						btn(doc, "JSON", async () => {
							const exp = await rpcCall(ctx, "paths.export", { pathId: p.id, format: "json" });
							downloadText(doc, exp.filename, exp.content, exp.mimeType);
						}, { variant: "ghost", size: "xs" }),
						btn(doc, "Markdown", async () => {
							const exp = await rpcCall(ctx, "paths.export", { pathId: p.id, format: "markdown" });
							downloadText(doc, exp.filename, exp.content, exp.mimeType);
						}, { variant: "ghost", size: "xs" }),
						btn(doc, "Delete", async () => {
							await rpcCall(ctx, "paths.delete", { pathId: p.id });
							await render();
						}, { variant: "danger", size: "xs", icon: ICONS.trash }),
					);
					pathsCard.append(row);
				}
			}
			root.append(pathsCard);
			container.append(root);
		} catch (e) {
			container.textContent = `Could not load Learning Paths settings: ${describeError(e)}`;
		}
	};

	void render();

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		clear();
	};
	signal.addEventListener("abort", dispose, { once: true });
	return dispose;
}
