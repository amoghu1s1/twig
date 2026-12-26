import type { PluginFrontendContextV2 } from "learnharness-plugin-api";
import { DEFAULT_CODING_CONFIG, type CCompilerPreference, type CStandard, type CodingConfig, type ToolchainInfo } from "./config.ts";

interface ConfigResponse {
  config: CodingConfig;
  toolchain: ToolchainInfo;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountSettingsView(ctx: PluginFrontendContextV2, container: HTMLElement, signal: AbortSignal): () => void {
  const doc = container.ownerDocument;
  const root = el(doc, "div", "lh-coding-settings");
  const title = el(doc, "h2", "lh-coding-settings__title", "Coding Questions & C23 Toolchain");
  const desc = el(
    doc,
    "p",
    "lh-coding-settings__desc",
    "Configure the compiler defaults used by coding_question, coding_problem, live Run, and Learning Path micro-code widgets. On Linux, execution runs inside bubblewrap (bwrap --unshare-all).",
  );
  const statusEl = el(doc, "p", "lh-coding-settings__status", "Loading toolchain…");
  statusEl.setAttribute("role", "status");

  const form = el(doc, "div", "lh-coding-settings__card");

  // Compiler select
  const compilerRow = el(doc, "label", "lh-coding-settings__row");
  compilerRow.append(el(doc, "span", "lh-coding-settings__label", "Preferred C compiler"));
  const compilerSelect = el(doc, "select", "lh-coding-settings__control");
  for (const val of ["gcc", "clang"] as const) {
    const opt = el(doc, "option", "", val === "gcc" ? "gcc (fallback clang)" : "clang (fallback gcc)");
    opt.value = val;
    compilerSelect.append(opt);
  }
  compilerRow.append(compilerSelect);

  // Standard select
  const stdRow = el(doc, "label", "lh-coding-settings__row");
  stdRow.append(el(doc, "span", "lh-coding-settings__label", "C language standard"));
  const stdSelect = el(doc, "select", "lh-coding-settings__control");
  for (const val of ["c23", "c17", "c11"] as const) {
    const opt = el(doc, "option", "", val === "c23" ? "C23 (-std=c23)" : val === "c17" ? "C17 (-std=c17)" : "C11 (-std=c11)");
    opt.value = val;
    stdSelect.append(opt);
  }
  stdRow.append(stdSelect);

  // Flags input
  const flagsRow = el(doc, "label", "lh-coding-settings__row");
  flagsRow.append(el(doc, "span", "lh-coding-settings__label", "Warning / compiler flags"));
  const flagsInput = el(doc, "input", "lh-coding-settings__control lh-coding-settings__mono");
  flagsInput.type = "text";
  flagsInput.placeholder = "-Wall -Wextra -Wpedantic";
  flagsRow.append(flagsInput);

  // Sanitizers toggle
  const sanRow = el(doc, "label", "lh-coding-settings__row lh-coding-settings__row--check");
  const sanCheck = el(doc, "input", "");
  sanCheck.type = "checkbox";
  sanRow.append(
    el(doc, "span", "lh-coding-settings__label", "Enable ASan + UBSan (-fsanitize=address,undefined)"),
    sanCheck,
  );

  // Timeout input
  const timeoutRow = el(doc, "label", "lh-coding-settings__row");
  timeoutRow.append(el(doc, "span", "lh-coding-settings__label", "Run timeout (seconds, 1–30)"));
  const timeoutInput = el(doc, "input", "lh-coding-settings__control lh-coding-settings__mono");
  timeoutInput.type = "number";
  timeoutInput.min = "1";
  timeoutInput.max = "30";
  timeoutRow.append(timeoutInput);

  const actions = el(doc, "div", "lh-coding-settings__actions");
  const saveBtn = el(doc, "button", "lh-coding-settings__btn", "Save settings");
  saveBtn.type = "button";
  const resetBtn = el(doc, "button", "lh-coding-settings__btn lh-coding-settings__btn--ghost", "Reset C23 defaults");
  resetBtn.type = "button";
  actions.append(saveBtn, resetBtn);

  form.append(compilerRow, stdRow, flagsRow, sanRow, timeoutRow, actions);

  const toolchainBox = el(doc, "div", "lh-coding-settings__card");
  toolchainBox.append(el(doc, "h3", "lh-coding-settings__subhead", "Detected toolchain"));
  const toolchainList = el(doc, "div", "lh-coding-settings__toolchain");
  toolchainBox.append(toolchainList);

  root.append(title, desc, form, toolchainBox, statusEl);
  container.append(root);

  const applyConfig = (cfg: CodingConfig) => {
    compilerSelect.value = cfg.compiler;
    stdSelect.value = cfg.cStandard;
    flagsInput.value = cfg.cFlags;
    sanCheck.checked = cfg.sanitizers;
    timeoutInput.value = String(Math.round(cfg.timeoutMs / 1000));
  };

  const renderToolchain = (info: ToolchainInfo) => {
    toolchainList.replaceChildren();
    const rows: Array<[string, string]> = [
      ["Sandbox (bwrap)", info.platform === "linux" ? (info.sandboxAvailable ? "Available" : "Missing") : `Not used on ${info.platform}`],
      ...Object.entries(info.compilers).map(([k, v]): [string, string] => [k, v ?? "Not found"]),
      ...Object.entries(info.runtimes).map(([k, v]): [string, string] => [k, v ?? "Not found"]),
    ];
    for (const [name, value] of rows) {
      const row = el(doc, "div", "lh-coding-settings__tc-row");
      row.append(
        el(doc, "span", "lh-coding-settings__tc-name", name),
        el(doc, "span", value === "Not found" || value === "Missing" ? "lh-coding-settings__tc-miss" : "lh-coding-settings__tc-ok", value),
      );
      toolchainList.append(row);
    }
  };

  const save = async (next: CodingConfig) => {
    saveBtn.disabled = true;
    statusEl.textContent = "Saving…";
    try {
      const res = await ctx.call("set_config", next) as { config: CodingConfig };
      if (!signal.aborted) {
        applyConfig(res.config);
        statusEl.textContent = "Saved.";
      }
    } catch (err) {
      if (!signal.aborted) statusEl.textContent = err instanceof Error ? err.message : "Could not save settings.";
    } finally {
      if (!signal.aborted) saveBtn.disabled = false;
    }
  };

  saveBtn.addEventListener("click", () => {
    const secs = Number(timeoutInput.value);
    const timeoutMs = Number.isFinite(secs) ? Math.min(30_000, Math.max(1_000, Math.round(secs * 1000))) : DEFAULT_CODING_CONFIG.timeoutMs;
    void save({
      compiler: compilerSelect.value === "clang" ? "clang" as CCompilerPreference : "gcc",
      cStandard: stdSelect.value === "c17" || stdSelect.value === "c11" ? stdSelect.value as CStandard : "c23",
      cFlags: flagsInput.value.trim(),
      sanitizers: sanCheck.checked,
      timeoutMs,
    });
  }, { signal });

  resetBtn.addEventListener("click", () => {
    void save({ ...DEFAULT_CODING_CONFIG });
  }, { signal });

  void (async () => {
    try {
      const data = await ctx.call("get_config", {}) as ConfigResponse;
      if (signal.aborted) return;
      applyConfig(data.config);
      renderToolchain(data.toolchain);
      statusEl.textContent = "";
    } catch (err) {
      if (!signal.aborted) statusEl.textContent = err instanceof Error ? err.message : "Could not load toolchain settings.";
    }
  })();

  return () => {
    root.remove();
  };
}
