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
import { EVENT_PATHS_CHANGED, EVENT_SETTINGS_CHANGED } from "../core/topics.ts";
import { ICONS, NODE_TYPE_META, btn, describeError, downloadText, el, rpcCall } from "./dom.ts";

export function mountSettingsPage(
	ctx: PluginFrontendContextV2,
	container: HTMLElement,
	signal: AbortSignal,
): () => void {
	const doc = container.ownerDocument;
	let disposed = false;
	let renderSeq = 0;
	let settingsRowsHandle: PluginWidgetHandle<unknown> | null = null;
	let toggleHostEl: HTMLElement | null = null;
	let artCardEl: HTMLElement | null = null;
	let pathsCardEl: HTMLElement | null = null;
	let errorEl: HTMLElement | null = null;
	let shellMounted = false;
	let handles: PluginWidgetHandle<unknown>[] = [];

	const clearAll = () => {
		settingsRowsHandle?.dispose();
		settingsRowsHandle = null;
		for (const h of handles.reverse()) h.dispose();
		handles = [];
		toggleHostEl = null;
		artCardEl = null;
		pathsCardEl = null;
		errorEl = null;
		shellMounted = false;
		container.replaceChildren();
	};

	const showError = (msg: string | null) => {
		if (!errorEl || disposed || signal.aborted) return;
		errorEl.textContent = msg ?? "";
		errorEl.hidden = !msg;
	};

	const buildRowsProps = (config: PluginConfig, saveToggle: (patch: Partial<PluginConfig>) => Promise<void>) => ({
		rows: [
			{
				key: "graphContextEnabled",
				type: "toggle" as const,
				label: "Graph-informed tutoring (private recall)",
				description: "Deliver bounded prior Knowledge Graph propositions silently via middleware.onPrompt so linked tutors check recall without leaking connections.",
				value: config.graphContextEnabled === true,
				onChange: (v: boolean) => saveToggle({ graphContextEnabled: v }),
			},
			{
				key: "mapRevisitEnabled",
				type: "toggle" as const,
				label: "Learner-first earlier relational-map revisits",
				description: "Invite linked Teaching sessions to optionally revisit an earlier saved relational map after the learner draws the current one first.",
				value: config.mapRevisitEnabled === true,
				onChange: (v: boolean) => saveToggle({ mapRevisitEnabled: v }),
			},
		],
	});

	const confirmDeletePath = (p: LearningPath) => {
		let dlg: PluginWidgetHandle<unknown> | null = null;
		dlg = ctx.ui.openDialog({
			title: `Delete "${p.title}"`,
			content: (body, dSig) => {
				const dDoc = body.ownerDocument;
				const stack = el(dDoc, "div", "lp-dialog-stack");
				stack.append(
					el(dDoc, "p", "", "This permanently removes the learning path record and its path workspace notes."),
					el(dDoc, "p", "lp-muted", "Your native Teaching & Practice chats, Twig Readings, Mistakes, and Knowledge Graph records are never touched."),
				);
				const err = el(dDoc, "p", "lp-inline-error");
				err.hidden = true;
				let busy = false;
				const delBtn = btn(dDoc, "Delete path", async () => {
					if (dSig.aborted || busy) return;
					busy = true;
					delBtn.disabled = true;
					try {
						await rpcCall(ctx, "paths.delete", { pathId: p.id });
						dlg?.dispose();
						await render();
					} catch (e) {
						err.textContent = describeError(e);
						err.hidden = false;
					} finally {
						busy = false;
						delBtn.disabled = false;
					}
				}, { variant: "danger", size: "sm" });
				const acts = el(dDoc, "div", "lp-dialog-actions");
				acts.append(btn(dDoc, "Cancel", () => dlg?.dispose(), { variant: "ghost", size: "sm" }), delBtn);
				stack.append(err, acts);
				body.append(stack);
			},
		}, { signal });
		handles.push(dlg);
	};

	const render = async () => {
		if (disposed || signal.aborted) return;
		const seq = ++renderSeq;
		try {
			const [{ config }, { paths }] = await Promise.all([
				rpcCall(ctx, "settings.get", {}),
				rpcCall(ctx, "paths.list", {}),
			]);
			if (disposed || signal.aborted || seq !== renderSeq) return;
			showError(null);

			if (!shellMounted) {
				shellMounted = true;
				container.replaceChildren();
				const root = el(doc, "div", "lp-settings");
				errorEl = el(doc, "p", "lp-inline-error");
				errorEl.setAttribute("role", "alert");
				errorEl.hidden = true;
				toggleHostEl = el(doc, "div", "lp-settings-section");
				artCardEl = el(doc, "section", "lp-settings-card");
				pathsCardEl = el(doc, "section", "lp-settings-card");
				root.append(errorEl, toggleHostEl, artCardEl, pathsCardEl);
				container.append(root);
			}

			const saveToggle = async (patch: Partial<PluginConfig>) => {
				try {
					await rpcCall(ctx, "settings.update", patch);
					await render();
				} catch (e) {
					showError(describeError(e));
				}
			};

			// 1. Experimental Pedagogical Toggles (keep host SettingsCard rows mounted via update())
			if (settingsRowsHandle) {
				try { settingsRowsHandle.update(buildRowsProps(config, saveToggle)); } catch { /* fallback below if needed */ }
			} else if (toggleHostEl) {
				toggleHostEl.replaceChildren();
				try {
					settingsRowsHandle = ctx.ui.mountSettingsRows(toggleHostEl, buildRowsProps(config, saveToggle), { signal });
				} catch {
					const addCheck = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
						const row = el(doc, "label", "lp-check-row");
						const cb = el(doc, "input");
						cb.type = "checkbox";
						cb.checked = checked;
						cb.addEventListener("change", () => onChange(cb.checked));
						row.append(cb, el(doc, "span", "", label));
						toggleHostEl?.append(row);
					};
					addCheck("Graph-informed tutoring", config.graphContextEnabled === true, (v) => { void saveToggle({ graphContextEnabled: v }); });
					addCheck("Earlier relational-map revisits", config.mapRevisitEnabled === true, (v) => { void saveToggle({ mapRevisitEnabled: v }); });
				}
			}

			// 2. Per-Node-Type Generative Artifact Defaults (with inline justifications)
			if (artCardEl) {
				artCardEl.replaceChildren(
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
						void rpcCall(ctx, "settings.update", { artifactDefaults: nextDefaults })
							.then(() => render())
							.catch((e) => showError(describeError(e)));
					});
					row.append(info, sel);
					artCardEl.append(row);
				}
			}

			// 3. Export & Safe Path Deletion
			if (pathsCardEl) {
				pathsCardEl.replaceChildren(
					el(doc, "h3", "lp-section-heading", `Stored learning paths (${paths.length})`),
					el(doc, "p", "lp-muted", "Deleting a path removes its path record and workspace notes only. Native chats, Readings, Mistakes, and Knowledge Graph records are never deleted."),
				);
				if (paths.length === 0) {
					pathsCardEl.append(el(doc, "p", "lp-muted", "No learning paths stored yet."));
				} else {
					for (const p of paths as readonly LearningPath[]) {
						const row = el(doc, "div", "lp-list-row");
						row.append(
							el(doc, "span", "lp-grow-text", p.title),
							btn(doc, "JSON", async () => {
								try {
									const exp = await rpcCall(ctx, "paths.export", { pathId: p.id, format: "json" });
									downloadText(doc, exp.filename, exp.content, exp.mimeType);
								} catch (e) { showError(describeError(e)); }
							}, { variant: "ghost", size: "xs" }),
							btn(doc, "Markdown", async () => {
								try {
									const exp = await rpcCall(ctx, "paths.export", { pathId: p.id, format: "markdown" });
									downloadText(doc, exp.filename, exp.content, exp.mimeType);
								} catch (e) { showError(describeError(e)); }
							}, { variant: "ghost", size: "xs" }),
							btn(doc, "Delete", () => confirmDeletePath(p), { variant: "danger", size: "xs", icon: ICONS.trash }),
						);
						pathsCardEl.append(row);
					}
				}
			}
		} catch (e) {
			if (seq !== renderSeq || disposed || signal.aborted) return;
			clearAll();
			container.textContent = `Could not load Learning Paths settings: ${describeError(e)}`;
		}
	};

	const unsubNotif = ctx.onNotification((n) => {
		if (n.topic === EVENT_SETTINGS_CHANGED || n.topic === EVENT_PATHS_CHANGED) {
			void render();
		}
	});
	const unsubResync = ctx.onResync(() => { void render(); });

	void render();

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		renderSeq++;
		unsubNotif();
		unsubResync();
		clearAll();
	};
	signal.addEventListener("abort", dispose, { once: true });
	return dispose;
}
