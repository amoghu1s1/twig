/**
 * Anki & Obsidian Sync — Twig v2 Core Plugin Frontend.
 * Registers a controlled settings panel for AnkiConnect & Obsidian Vault sync.
 */

import type { PluginFrontendContext, PluginFrontendModule } from "learnharness-plugin-api";

interface ConfigState {
	ankiAutoSync: boolean;
	obsidianAutoSync: boolean;
	ankiUrl: string;
	obsidianVaultDir: string;
	resolvedAnkiUrl: string;
	resolvedVaultPath: string;
}

interface AnkiStatus {
	ankiReachable: boolean;
	ankiError?: string;
	carded: number;
	waiting: number;
	uncarded: number;
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attrs: Record<string, string> = {},
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
	if (text !== undefined) node.textContent = text;
	return node;
}

const frontend: PluginFrontendModule = {
	activate(ctx: PluginFrontendContext) {
		return ctx.registerSettings((container: HTMLElement, signal: AbortSignal) => {
				container.innerHTML = "";
				const root = el("div", { style: "display:flex;flex-direction:column;gap:16px;font-size:13px;" });
				container.appendChild(root);

				// ─── Anki Section ─────────────────────────────────────────────
				const ankiSection = el("section", { style: "display:flex;flex-direction:column;gap:8px;" });
				ankiSection.appendChild(el("h3", { style: "margin:0;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.7;" }, "Anki"));

				const ankiAutoLabel = el("label", { style: "display:flex;align-items:center;gap:8px;cursor:pointer;" });
				const ankiAutoBox = el("input", { type: "checkbox" });
				ankiAutoLabel.append(ankiAutoBox, el("span", {}, "Auto-sync new propositions to Anki after graph changes"));
				ankiSection.appendChild(ankiAutoLabel);

				const ankiUrlRow = el("div", { style: "display:flex;gap:8px;align-items:center;" });
				const ankiUrlInput = el("input", {
					type: "text",
					placeholder: "http://127.0.0.1:8765",
					style: "flex:1;padding:4px 8px;border:1px solid currentColor;border-radius:4px;background:transparent;",
				});
				const ankiUrlSave = el("button", { type: "button", style: "padding:4px 10px;border-radius:4px;cursor:pointer;" }, "Save URL");
				ankiUrlRow.append(ankiUrlInput, ankiUrlSave);
				ankiSection.appendChild(ankiUrlRow);

				const ankiStatusLine = el("p", { style: "margin:0;opacity:0.75;" }, "Checking Anki…");
				ankiSection.appendChild(ankiStatusLine);

				const ankiActions = el("div", { style: "display:flex;gap:8px;flex-wrap:wrap;" });
				const sendAllBtn = el("button", { type: "button", style: "padding:4px 10px;border-radius:4px;cursor:pointer;" }, "Send all");
				const rebuildBtn = el("button", { type: "button", style: "padding:4px 10px;border-radius:4px;cursor:pointer;" }, "Rebuild");
				const downloadLink = el(
					"a",
					{
						href: "/api/anki?format=import",
						download: "twig-anki.txt",
						style: "padding:4px 10px;border:1px solid currentColor;border-radius:4px;text-decoration:none;color:inherit;",
					},
					"Import file",
				);
				ankiActions.append(sendAllBtn, rebuildBtn, downloadLink);
				ankiSection.appendChild(ankiActions);
				root.appendChild(ankiSection);

				// ─── Obsidian Section ─────────────────────────────────────────
				const obsSection = el("section", { style: "display:flex;flex-direction:column;gap:8px;border-top:1px solid rgba(128,128,128,0.25);padding-top:12px;" });
				obsSection.appendChild(el("h3", { style: "margin:0;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;opacity:0.7;" }, "Obsidian Vault"));

				const obsAutoLabel = el("label", { style: "display:flex;align-items:center;gap:8px;cursor:pointer;" });
				const obsAutoBox = el("input", { type: "checkbox" });
				obsAutoLabel.append(obsAutoBox, el("span", {}, "Auto-write Obsidian vault after graph changes"));
				obsSection.appendChild(obsAutoLabel);

				const obsPathRow = el("div", { style: "display:flex;gap:8px;align-items:center;" });
				const obsPathInput = el("input", {
					type: "text",
					placeholder: "Default vault path",
					style: "flex:1;padding:4px 8px;border:1px solid currentColor;border-radius:4px;background:transparent;",
				});
				const obsPathSave = el("button", { type: "button", style: "padding:4px 10px;border-radius:4px;cursor:pointer;" }, "Save Path");
				obsPathRow.append(obsPathInput, obsPathSave);
				obsSection.appendChild(obsPathRow);

				const obsStatusLine = el("p", { style: "margin:0;opacity:0.75;" }, "Loading vault path…");
				const obsWriteBtn = el("button", { type: "button", style: "width:fit-content;padding:4px 10px;border-radius:4px;cursor:pointer;" }, "Write now");
				obsSection.append(obsStatusLine, obsWriteBtn);
				root.appendChild(obsSection);

				const refresh = async () => {
					if (signal.aborted) return;
					try {
						const cfg = (await ctx.call("config.get")) as ConfigState;
						if (signal.aborted) return;
						ankiAutoBox.checked = cfg.ankiAutoSync;
						obsAutoBox.checked = cfg.obsidianAutoSync;
						ankiUrlInput.value = cfg.ankiUrl;
						ankiUrlInput.placeholder = cfg.resolvedAnkiUrl;
						obsPathInput.value = cfg.obsidianVaultDir;
						obsPathInput.placeholder = cfg.resolvedVaultPath;
						obsStatusLine.textContent = cfg.resolvedVaultPath;
					} catch (err) {
						obsStatusLine.textContent = err instanceof Error ? err.message : String(err);
					}
					try {
						const status = (await ctx.call("anki.status")) as AnkiStatus;
						if (signal.aborted) return;
						const conn = status.ankiReachable ? "Anki connected" : "Anki not reachable (open Anki with AnkiConnect)";
						ankiStatusLine.textContent = `${conn} · ${status.carded} carded · ${status.waiting} waiting · ${status.uncarded} not carded`;
					} catch (err) {
						ankiStatusLine.textContent = err instanceof Error ? err.message : String(err);
					}
				};

				ankiAutoBox.addEventListener("change", () => {
					void ctx.call("config.patch", { ankiAutoSync: ankiAutoBox.checked });
				}, { signal });
				obsAutoBox.addEventListener("change", () => {
					void ctx.call("config.patch", { obsidianAutoSync: obsAutoBox.checked });
				}, { signal });
				ankiUrlSave.addEventListener("click", () => {
					void ctx.call("config.patch", { ankiUrl: ankiUrlInput.value.trim() }).then(refresh);
				}, { signal });
				obsPathSave.addEventListener("click", () => {
					void ctx.call("config.patch", { obsidianVaultDir: obsPathInput.value.trim() }).then(refresh);
				}, { signal });

				const runAnkiSync = async (rebuild: boolean) => {
					if (rebuild && !window.confirm("Delete every Twig card in Anki (and its review history) and write new ones?")) return;
					sendAllBtn.disabled = true;
					rebuildBtn.disabled = true;
					ankiStatusLine.textContent = rebuild ? "Deleting old cards and writing new ones…" : "Writing cards and sending to Anki…";
					try {
						const res = (await ctx.call("anki.sync", rebuild ? { rebuild: true } : {})) as {
							carded: number;
							added: number;
							waiting: number;
							removed?: number;
						};
						const removed = rebuild ? `removed ${res.removed ?? 0} · ` : "";
						ankiStatusLine.textContent = `${removed}Carded ${res.carded} · added ${res.added} to Anki · ${res.waiting} waiting`;
					} catch (err) {
						ankiStatusLine.textContent = err instanceof Error ? err.message : String(err);
					} finally {
						sendAllBtn.disabled = false;
						rebuildBtn.disabled = false;
					}
				};

				sendAllBtn.addEventListener("click", () => void runAnkiSync(false), { signal });
				rebuildBtn.addEventListener("click", () => void runAnkiSync(true), { signal });

				obsWriteBtn.addEventListener("click", async () => {
					obsWriteBtn.disabled = true;
					obsStatusLine.textContent = "Writing notes…";
					try {
						const res = (await ctx.call("obsidian.write")) as { notes: number; written: number; removed: number };
						obsStatusLine.textContent = `${res.notes} notes · ${res.written} updated · ${res.removed} removed`;
					} catch (err) {
						obsStatusLine.textContent = err instanceof Error ? err.message : String(err);
					} finally {
						obsWriteBtn.disabled = false;
					}
				}, { signal });

				void refresh();
			return () => {
				container.innerHTML = "";
			};
		});
	},
};

export const activate = frontend.activate;
export default frontend;
