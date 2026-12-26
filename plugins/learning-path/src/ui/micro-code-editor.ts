/** CodeMirror 6 editor + C23-aware diagnostics + live Run/Check runner for lp_micro_code. */
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { standardKeymap, history, historyKeymap, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import { bracketMatching, indentUnit, LanguageDescription, syntaxHighlighting, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { linter, type Diagnostic } from "@codemirror/lint";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";

const DIAG_LANGS = new Set(["Python", "JavaScript", "TypeScript", "C", "C++", "Java", "Rust", "Go", "JSON"]);
const C23_TOKENS = [
	"constexpr", "nullptr", "typeof_unqual", "typeof", "thread_local",
	"alignas", "alignof", "static_assert", "bool", "true", "false",
	"auto", "_BitInt", "unreachable",
];
const C23_TOKEN_RE = new RegExp(`\\b(?:${C23_TOKENS.join("|")})\\b|#embed\\b|0[bB][01']+|[0-9']+u?wb\\b|\\[\\[[^\\]]+\\]\\]`, "u");

function findLang(name: string): LanguageDescription | null {
	const trimmed = name.trim();
	const lower = trimmed.toLowerCase();
	const normalized = lower === "c23" || lower === "c17" || lower === "c11" || lower === "c99" || lower === "modern c"
		? "c"
		: trimmed;
	return LanguageDescription.matchLanguageName(languages, normalized, false);
}

function isC23FalsePositive(source: string, from: number, to: number): boolean {
	const lineStart = Math.max(0, source.lastIndexOf("\n", Math.max(0, from - 1)) + 1);
	const nextNewline = source.indexOf("\n", to);
	const lineEnd = nextNewline === -1 ? source.length : nextNewline;
	const line = source.slice(lineStart, lineEnd);
	if (!C23_TOKEN_RE.test(line)) return false;
	const snippet = source.slice(Math.max(lineStart, from - 16), Math.min(lineEnd, to + 16));
	if (C23_TOKEN_RE.test(snippet)) return true;
	if (/\[\[[^\]]+\]\]/.test(line) && from >= lineStart + line.indexOf("[[")) return true;
	if (/^\s*#\s*embed\b/.test(line)) return true;
	if (/^\s*(?:static\s+)?constexpr\b|_BitInt\s*\(/.test(line)) return true;
	if (/\btypeof(?:_unqual)?\s*\(/.test(line)) return true;
	if (/^\s*(?:const\s+|constexpr\s+|static\s+)*auto\s+[A-Za-z_]\w*\s*=/.test(line)) return true;
	return false;
}

function c23Linter(languageName: string) {
	const isC = languageName === "C" || languageName === "C++";
	return linter((view) => {
		const tree = syntaxTree(view.state);
		const complete = syntaxTreeAvailable(view.state);
		const source = isC ? view.state.doc.toString() : "";
		const diagnostics: Diagnostic[] = [];
		const seen = new Set<string>();
		tree.iterate({
			enter(node) {
				if (!node.type.isError || (!complete && node.to >= tree.length)) return;
				if (isC && isC23FalsePositive(source, node.from, node.to)) return;
				const key = `${node.from}:${node.to}`;
				if (seen.has(key)) return;
				seen.add(key);
				diagnostics.push({ from: node.from, to: node.to, severity: "error", message: "Syntax problem." });
			},
		});
		return diagnostics;
	}, {
		delay: 300,
		needsRefresh: (update) => syntaxTree(update.startState) !== syntaxTree(update.state),
	});
}

export interface MicroCodeRunCaseResult {
	input: string;
	expected: string;
	actual: string;
	passed: boolean;
	exitCode: number | null;
	error?: string;
}

export interface MicroCodeRunResult {
	status: "passed" | "failed" | "error";
	language: string;
	exitCode: number | null;
	stdout: string;
	stderr: string;
	compileError?: string;
	message?: string;
	timedOut: boolean;
	durationMs: number;
	compilerUsed?: string;
	cases?: MicroCodeRunCaseResult[];
	allPassed?: boolean;
}

/** Call coding-questions v2's `run_code` RPC via Twig's standard plugin transport. */
export async function runMicroCodeViaPlugin(input: {
	language: string;
	code: string;
	cases?: Array<{ input: string; expected: string }>;
	signal?: AbortSignal;
}): Promise<MicroCodeRunResult> {
	const res = await fetch("/api/plugins/coding-questions/call", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		signal: input.signal,
		body: JSON.stringify({
			operation: "run_code",
			input: {
				language: input.language,
				code: input.code,
				...(input.cases && input.cases.length > 0 ? { cases: input.cases } : {}),
			},
		}),
	});
	const data = await res.json().catch(() => null) as { result?: MicroCodeRunResult; error?: string } | null;
	if (!res.ok) {
		const msg = res.status === 404 || res.status === 409
			? "Enable the Coding questions plugin to run code here."
			: data?.error ?? `Runner returned HTTP ${res.status}.`;
		return {
			status: "error",
			language: input.language,
			exitCode: null,
			stdout: "",
			stderr: "",
			timedOut: false,
			durationMs: 0,
			message: msg,
		};
	}
	if (!data?.result) {
		return {
			status: "error",
			language: input.language,
			exitCode: null,
			stdout: "",
			stderr: "",
			timedOut: false,
			durationMs: 0,
			message: "Empty response from coding-questions runner.",
		};
	}
	return data.result;
}

export function renderMicroCodeRunOutput(doc: Document, target: HTMLElement, res: MicroCodeRunResult): void {
	target.replaceChildren();
	target.hidden = false;
	const meta = doc.createElement("div");
	meta.style.cssText = `font-size:11px;font-weight:500;margin-bottom:6px;color:${
		res.status === "passed" ? "var(--lh-success)"
			: res.status === "failed" ? "var(--lh-error)"
				: "var(--muted-foreground)"
	};`;
	const summary = res.timedOut
		? "Timed out"
		: res.compileError
			? "Compile error"
			: res.cases && res.cases.length > 0
				? `${res.cases.filter((c) => c.passed).length}/${res.cases.length} cases passed · ${res.durationMs}ms`
				: res.status === "passed"
					? `Passed (exit 0) · ${res.durationMs}ms`
					: res.status === "failed"
						? `Failed (exit ${res.exitCode ?? "?"}) · ${res.durationMs}ms`
						: res.message ?? "Could not run";
	meta.textContent = res.compilerUsed ? `${summary} · ${res.compilerUsed}` : summary;
	target.append(meta);

	if (res.stdout) {
		const pre = doc.createElement("pre");
		pre.style.cssText = "margin:4px 0 0;max-height:10rem;overflow:auto;white-space:pre-wrap;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--foreground);";
		pre.textContent = res.stdout;
		target.append(pre);
	}
	const errText = res.compileError ?? res.stderr;
	if (errText) {
		const pre = doc.createElement("pre");
		pre.style.cssText = "margin:4px 0 0;max-height:10rem;overflow:auto;white-space:pre-wrap;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--lh-error);";
		pre.textContent = errText;
		target.append(pre);
	}
	if (res.cases && res.cases.length > 0) {
		const list = doc.createElement("div");
		list.style.cssText = "display:flex;flex-direction:column;gap:4px;margin-top:6px;font-family:var(--font-mono);font-size:11.5px;";
		res.cases.forEach((tc, i) => {
			const row = doc.createElement("div");
			row.style.cssText = `padding:6px 8px;border-radius:6px;border:1px solid var(--lh-border-subtle);background:var(--card);color:${tc.passed ? "var(--lh-success)" : "var(--lh-error)"};`;
			row.textContent = tc.passed
				? `Case ${i + 1}: PASS`
				: `Case ${i + 1}: FAIL — expected "${tc.expected.trim()}", got "${tc.actual}"${tc.error ? ` (${tc.error})` : ""}`;
			list.append(row);
		});
		target.append(list);
	}
}

export interface MicroCodeEditorHandle {
	readonly view: EditorView;
	readonly element: HTMLElement;
	getValue(): string;
	setValue(next: string): void;
	setEditable(editable: boolean): void;
	indent(): void;
	newlineAndIndent(): void;
	focus(): void;
	dispose(): void;
}

export function createMicroCodeEditor(
	doc: Document,
	options: {
		language: string;
		value: string;
		editable: boolean;
		onChange?: (code: string) => void;
	},
): MicroCodeEditorHandle {
	const wrap = doc.createElement("div");
	wrap.className = "lp-widget-cm";
	wrap.style.cssText = "overflow:hidden;border:1px solid var(--border);border-radius:8px;background:var(--lh-surface-sunken);color:var(--foreground);";

	const header = doc.createElement("div");
	header.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:4px 10px;border-bottom:1px solid var(--lh-border-subtle);color:var(--muted-foreground);font-family:var(--font-mono);font-size:11px;";
	const langLabel = doc.createElement("span");
	langLabel.textContent = options.language || "text";
	const status = doc.createElement("span");
	status.setAttribute("role", "status");
	header.append(langLabel, status);
	wrap.append(header);

	const hasRealDom = typeof doc.defaultView?.getSelection === "function";
	if (!hasRealDom) {
		const ta = doc.createElement("textarea");
		ta.className = "lp-widget-textarea lp-widget-code";
		ta.rows = 6;
		ta.spellcheck = false;
		ta.value = options.value;
		ta.readOnly = !options.editable;
		ta.disabled = !options.editable;
		ta.setAttribute("aria-label", options.editable ? "Micro-code editor" : "Submitted code");
		ta.style.cssText = "width:100%;min-height:112px;padding:8px;border:0;background:transparent;color:var(--foreground);font-family:var(--font-mono);font-size:12.5px;line-height:1.5;resize:vertical;";
		if (options.onChange) ta.addEventListener("input", () => options.onChange!(ta.value));
		wrap.append(ta);
		status.textContent = options.language ? "" : "Plain text";
		return {
			view: null as unknown as EditorView,
			element: wrap,
			getValue: () => ta.value,
			setValue(next: string) { if (ta.value !== next) ta.value = next; },
			setEditable(editable: boolean) { ta.readOnly = !editable; ta.disabled = !editable; },
			indent() {},
			newlineAndIndent() {},
			focus() { ta.focus(); },
			dispose() { wrap.remove(); },
		};
	}

	let disposed = false;
	let applying = false;
	const editableComp = new Compartment();
	const langComp = new Compartment();
	const reservedKeys = new Set(["Tab", "Shift-Tab", "Enter", "Shift-Enter", "Mod-Enter", "Escape"]);

	const view = new EditorView({
		parent: wrap,
		state: EditorState.create({
			doc: options.value,
			extensions: [
				lineNumbers(),
				history(),
				drawSelection(),
				bracketMatching(),
				EditorState.tabSize.of(4),
				indentUnit.of("    "),
				syntaxHighlighting(oneDarkHighlightStyle),
				EditorView.theme({
					"&": { backgroundColor: "transparent", color: "inherit", fontSize: "12.5px" },
					"&.cm-focused": { outline: "none" },
					".cm-scroller": { minHeight: "112px", maxHeight: "22rem", overflow: "auto", fontFamily: "var(--font-mono)", lineHeight: "1.55", fontVariantLigatures: "var(--lh-code-ligatures, none)" },
					".cm-content": { padding: "6px 0", caretColor: "var(--foreground)" },
					".cm-line": { padding: "0 10px" },
					".cm-gutters": { backgroundColor: "transparent", color: "var(--muted-foreground)", border: "none" },
					".cm-cursor": { borderLeftColor: "var(--foreground)" },
				}),
				EditorView.contentAttributes.of({ "aria-label": options.editable ? "Micro-code editor" : "Submitted code" }),
				editableComp.of([EditorState.readOnly.of(!options.editable), EditorView.editable.of(options.editable)]),
				langComp.of([]),
				keymap.of([...standardKeymap, ...historyKeymap].filter((b) => ![b.key, b.mac, b.win, b.linux].some((k) => k !== undefined && reservedKeys.has(k)))),
				EditorView.updateListener.of((u) => {
					if (u.docChanged && !disposed && !applying && options.onChange) {
						options.onChange(u.state.doc.toString());
					}
				}),
			],
		}),
	});

	const desc = findLang(options.language);
	if (!desc) {
		status.textContent = "Plain text";
	} else {
		status.textContent = "Loading…";
		void desc.load().then((support) => {
			if (disposed) return;
			view.dispatch({
				effects: langComp.reconfigure([
					support.language,
					...(options.editable && DIAG_LANGS.has(desc.name) ? [c23Linter(desc.name)] : []),
				]),
			});
			status.textContent = "";
		}).catch(() => {
			if (!disposed) status.textContent = "Plain text";
		});
	}

	return {
		view,
		element: wrap,
		getValue: () => view.state.doc.toString(),
		setValue(next: string) {
			if (disposed || view.state.doc.toString() === next) return;
			applying = true;
			try {
				view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
			} finally {
				applying = false;
			}
		},
		setEditable(editable: boolean) {
			if (disposed) return;
			view.dispatch({
				effects: editableComp.reconfigure([EditorState.readOnly.of(!editable), EditorView.editable.of(editable)]),
			});
		},
		indent() { if (!disposed) indentMore(view); },
		newlineAndIndent() { if (!disposed) insertNewlineAndIndent(view); },
		focus() { if (!disposed) view.focus(); },
		dispose() {
			if (disposed) return;
			disposed = true;
			view.destroy();
			wrap.remove();
		},
	};
}
