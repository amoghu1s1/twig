import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { standardKeymap, history, historyKeymap, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import { bracketMatching, indentUnit, LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import type {
  PluginQuestionAnswerState,
  PluginQuestionEditorHandle,
  PluginQuestionEditorProps,
  PluginProblemEditorHandle,
  PluginProblemEditorProps,
} from "learnharness-plugin-api";
import type { RunCodeResult } from "./config.ts";
import { isReady, normalizeLineEndings, type CodingPayload, type CodingQuestionPayload } from "./contract.ts";
import { supportsSyntaxDiagnostics, syntaxDiagnosticsExtension } from "./diagnostics.ts";
import type { CodingTests } from "./test-result.ts";

export function findLanguage(name: string): LanguageDescription | null {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  // Map Modern C aliases cleanly to the bundled C grammar.
  const normalized = lower === "c23" || lower === "c17" || lower === "c11" || lower === "c99" || lower === "modern c"
    ? "c"
    : trimmed;
  return LanguageDescription.matchLanguageName(languages, normalized, false);
}

function codeFromAnswer(answer: PluginQuestionAnswerState): string {
  if (answer.status === "empty") return "";
  if (typeof answer.value !== "string") throw new Error("Coding answers must be strings.");
  return normalizeLineEndings(answer.value);
}

export type LiveRunCallback = (input: {
  language: string;
  code: string;
  tests?: CodingTests;
  signal: AbortSignal;
}) => Promise<RunCodeResult>;

function renderRunOutput(doc: Document, target: HTMLElement, res: RunCodeResult): void {
  target.replaceChildren();
  target.hidden = false;
  const meta = doc.createElement("div");
  meta.className = `lh-coding-run__meta lh-coding-run__meta--${res.status}`;
  const summary = res.timedOut
    ? "Timed out"
    : res.compileError
      ? "Compile error"
      : res.status === "passed"
        ? `Passed (exit 0) · ${res.durationMs}ms`
        : res.status === "failed"
          ? `Failed (exit ${res.exitCode ?? "?"}) · ${res.durationMs}ms`
          : res.message ?? "Could not run";
  meta.textContent = res.compilerUsed ? `${summary} · ${res.compilerUsed}` : summary;
  target.append(meta);

  if (res.stdout) {
    const pre = doc.createElement("pre");
    pre.className = "lh-coding-run__stream";
    pre.textContent = res.stdout;
    target.append(pre);
  }
  const errText = res.compileError ?? res.stderr;
  if (errText) {
    const pre = doc.createElement("pre");
    pre.className = "lh-coding-run__stream lh-coding-run__stream--err";
    pre.textContent = errText;
    target.append(pre);
  }
  if (!res.stdout && !errText && res.message && res.status !== "error") {
    const p = doc.createElement("p");
    p.className = "lh-coding-run__msg";
    p.textContent = res.message;
    target.append(p);
  }
}

/** Every editor is owned by one host mount; no global editor or plugin draft store. */
function createCodeView(
  container: HTMLElement,
  language: string,
  code: string,
  active: boolean,
  onChange?: (code: string) => void,
  liveRun?: { tests?: CodingTests; run: LiveRunCallback; signal: AbortSignal },
) {
  const document = container.ownerDocument;
  const frame = document.createElement("div");
  frame.className = "lh-coding-question";
  const header = document.createElement("div");
  header.className = "lh-coding-question__header";
  const label = document.createElement("span");
  label.textContent = language;
  const right = document.createElement("div");
  right.className = "lh-coding-question__actions";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  right.append(status);

  let runBtn: HTMLButtonElement | undefined;
  let runOutput: HTMLDivElement | undefined;
  let runAbort: AbortController | undefined;

  if (onChange && liveRun) {
    runBtn = document.createElement("button");
    runBtn.type = "button";
    runBtn.className = "lh-coding-run-btn";
    runBtn.textContent = liveRun.tests ? "Run tests" : "Run";
    runBtn.disabled = !active;
    right.append(runBtn);
    runOutput = document.createElement("div");
    runOutput.className = "lh-coding-run";
    runOutput.hidden = true;
  }

  header.append(label, right);
  frame.append(header);
  container.append(frame);

  let disposed = false;
  let applyingControlledUpdate = false;
  const editable = new Compartment();
  const languageSupport = new Compartment();
  const reservedKeys = new Set(["Tab", "Shift-Tab", "Enter", "Shift-Enter", "Mod-Enter", "Escape"]);
  const view = new EditorView({
    parent: frame,
    state: EditorState.create({
      doc: normalizeLineEndings(code),
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        bracketMatching(),
        EditorState.tabSize.of(4),
        indentUnit.of("    "),
        syntaxHighlighting(oneDarkHighlightStyle),
        EditorView.contentAttributes.of({ "aria-label": onChange ? "Code answer" : "Submitted code" }),
        editable.of([EditorState.readOnly.of(!active), EditorView.editable.of(active)]),
        languageSupport.of([]),
        keymap.of([...standardKeymap, ...historyKeymap].filter(binding => ![binding.key, binding.mac, binding.win, binding.linux].some(key => key !== undefined && reservedKeys.has(key)))),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !disposed && !applyingControlledUpdate && onChange) onChange(update.state.doc.toString());
        }),
      ],
    }),
  });

  if (runOutput) frame.append(runOutput);

  if (runBtn && liveRun && runOutput) {
    const btn = runBtn;
    const out = runOutput;
    btn.addEventListener("click", () => {
      if (disposed || !active) return;
      const currentCode = view.state.doc.toString();
      if (!isReady(currentCode)) {
        out.hidden = false;
        out.replaceChildren();
        const p = document.createElement("div");
        p.className = "lh-coding-run__meta lh-coding-run__meta--error";
        p.textContent = "Write some code first.";
        out.append(p);
        return;
      }
      runAbort?.abort();
      const ctrl = new AbortController();
      runAbort = ctrl;
      const onParentAbort = () => ctrl.abort();
      liveRun.signal.addEventListener("abort", onParentAbort, { once: true });
      btn.disabled = true;
      btn.textContent = "Running…";
      void liveRun.run({
        language,
        code: currentCode,
        tests: liveRun.tests,
        signal: ctrl.signal,
      }).then((res) => {
        if (disposed || ctrl.signal.aborted) return;
        renderRunOutput(document, out, res);
      }).catch((err: unknown) => {
        if (disposed || ctrl.signal.aborted) return;
        out.hidden = false;
        out.replaceChildren();
        const p = document.createElement("div");
        p.className = "lh-coding-run__meta lh-coding-run__meta--error";
        p.textContent = err instanceof Error ? err.message : "Run failed.";
        out.append(p);
      }).finally(() => {
        liveRun.signal.removeEventListener("abort", onParentAbort);
        if (!disposed) {
          btn.disabled = !active;
          btn.textContent = liveRun.tests ? "Run tests" : "Run";
        }
      });
    });
  }

  const languageDescription = findLanguage(language);
  if (!languageDescription) status.textContent = "Plain text";
  else {
    status.textContent = "Loading highlighting…";
    void languageDescription.load().then(support => {
      if (disposed) return;
      view.dispatch({
        effects: languageSupport.reconfigure([
          support.language,
          ...(onChange && supportsSyntaxDiagnostics(languageDescription.name)
            ? [syntaxDiagnosticsExtension(languageDescription.name)]
            : []),
        ]),
      });
      status.textContent = "";
    }).catch(() => {
      if (!disposed) status.textContent = "Plain text";
    });
  }

  return {
    view,
    update(code: string, nextActive: boolean) {
      if (disposed) return;
      const nextCode = normalizeLineEndings(code);
      const codeChanged = view.state.doc.toString() !== nextCode;
      const activeChanged = active !== nextActive;
      if (!codeChanged && !activeChanged) return;
      applyingControlledUpdate = true;
      try {
        view.dispatch({
          ...(codeChanged ? { changes: { from: 0, to: view.state.doc.length, insert: nextCode } } : {}),
          ...(activeChanged ? { effects: editable.reconfigure([EditorState.readOnly.of(!nextActive), EditorView.editable.of(nextActive)]) } : {}),
        });
        active = nextActive;
        if (runBtn) runBtn.disabled = !active;
      } finally { applyingControlledUpdate = false; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      runAbort?.abort();
      view.destroy();
      frame.remove();
    },
  };
}

type CodeEditorProps = Pick<PluginQuestionEditorProps, "answer" | "active" | "signal" | "onChange"> & {
  readonly input: { payload: Pick<CodingPayload, "language" | "starterCode"> & { tests?: CodingTests } };
};

function mountCodeEditor(container: HTMLElement, props: CodeEditorProps, onRun?: LiveRunCallback): PluginQuestionEditorHandle {
  let disposed = false;
  let active = props.active;
  const initialCode = props.answer.status === "empty" ? normalizeLineEndings(props.input.payload.starterCode ?? "") : codeFromAnswer(props.answer);
  const publish = (code: string) => {
    if (!disposed && !props.signal.aborted) props.onChange({ status: isReady(code) ? "ready" : "unready", value: code });
  };
  const editor = createCodeView(
    container,
    props.input.payload.language,
    initialCode,
    active,
    code => { if (active) publish(code); },
    onRun ? { tests: props.input.payload.tests, run: onRun, signal: props.signal } : undefined,
  );
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else {
    props.signal.addEventListener("abort", dispose, { once: true });
    publish(initialCode);
  }
  return {
    update(next) {
      if (disposed) return;
      active = next.active;
      editor.update(codeFromAnswer(next.answer), active);
    },
    focus() { if (!disposed && active) editor.view.focus(); },
    handleKeyDown(key) {
      if (disposed || !active || props.signal.aborted) return "pass";
      if (key === "Tab") { indentMore(editor.view); return "handled"; }
      if (key === "Enter" || key === "Shift+Enter") { insertNewlineAndIndent(editor.view); return "handled"; }
      return "pass";
    },
    dispose,
  };
}

export function mountAnswerEditor(
  container: HTMLElement,
  props: PluginQuestionEditorProps<CodingQuestionPayload>,
  onRun?: LiveRunCallback,
): PluginQuestionEditorHandle {
  return mountCodeEditor(container, props, onRun);
}

/** Adapt only the public controlled-state vocabulary; no fabricated question identity. */
export function mountSubmissionEditor(
  container: HTMLElement,
  props: PluginProblemEditorProps<CodingPayload>,
  onRun?: LiveRunCallback,
): PluginProblemEditorHandle {
  const handle = mountCodeEditor(container, {
    input: props.input, signal: props.signal, active: props.active,
    answer: props.submission, onChange: props.onChange,
  }, onRun);
  return {
    ...handle,
    update(next) { handle.update({ answer: next.submission, active: next.active }); },
  };
}

export function mountAnswered(container: HTMLElement, props: {
  readonly input: { payload: Pick<CodingPayload, "language"> };
  readonly signal: AbortSignal;
  readonly answer: string;
}): () => void {
  const editor = createCodeView(container, props.input.payload.language, props.answer, false);
  const dispose = () => {
    props.signal.removeEventListener("abort", dispose);
    editor.dispose();
  };
  if (props.signal.aborted) dispose();
  else props.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
