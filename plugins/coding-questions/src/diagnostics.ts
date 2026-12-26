import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { linter, type Diagnostic } from "@codemirror/lint";
import type { EditorState, Extension } from "@codemirror/state";

const supportedLanguages = new Set([
  "Python", "JavaScript", "TypeScript", "C", "C++", "Java", "Rust", "Go", "JSON",
]);

/** C23 keywords, literals, directives, and attributes that older Lezer C/C++
 *  grammars can falsely mark as error nodes. Real structural errors (missing
 *  semicolons, unmatched braces) remain underlined. */
const C23_TOKENS = [
  "constexpr",
  "nullptr",
  "typeof_unqual",
  "typeof",
  "thread_local",
  "alignas",
  "alignof",
  "static_assert",
  "bool",
  "true",
  "false",
  "auto",
  "_BitInt",
  "unreachable",
  "#embed",
] as const;

const C23_TOKEN_RE = new RegExp(`\\b(?:${C23_TOKENS.filter((t) => !t.startsWith("#")).join("|")})\\b|#embed\\b|0[bB][01']+|[0-9']+u?wb\\b|\\[\\[[^\\]]+\\]\\]`, "u");

/** Uses the catalog's canonical name so aliases inherit exactly the same policy. */
export function supportsSyntaxDiagnostics(languageName: string): boolean {
  return supportedLanguages.has(languageName);
}

/** True when a Lezer error span falls inside a valid C23 construct on that line. */
export function isC23FalsePositive(source: string, from: number, to: number): boolean {
  const lineStart = Math.max(0, source.lastIndexOf("\n", Math.max(0, from - 1)) + 1);
  const nextNewline = source.indexOf("\n", to);
  const lineEnd = nextNewline === -1 ? source.length : nextNewline;
  const line = source.slice(lineStart, lineEnd);
  if (!C23_TOKEN_RE.test(line)) return false;

  const snippet = source.slice(Math.max(lineStart, from - 16), Math.min(lineEnd, to + 16));
  if (C23_TOKEN_RE.test(snippet)) return true;

  // Attribute specifiers like [[nodiscard]] or [[maybe_unused("reason")]]
  // can cause Lezer to flag the declarator immediately following them.
  if (/\[\[[^\]]+\]\]/.test(line) && from >= lineStart + line.indexOf("[[")) return true;

  // Preprocessor #embed directives often cause the entire directive line to be flagged.
  if (/^\s*#\s*embed\b/.test(line)) return true;

  // `constexpr ... = ...;` or `_BitInt(N) name = ...;` can confuse Lezer across the declaration.
  if (/^\s*(?:static\s+)?constexpr\b|_BitInt\s*\(/.test(line)) return true;

  // `typeof(...) name` / `typeof_unqual(...) name` declarators.
  if (/\btypeof(?:_unqual)?\s*\(/.test(line)) return true;

  // `auto x = ...;` C23 type-inferred declarations.
  if (/^\s*(?:const\s+|constexpr\s+|static\s+)*auto\s+[A-Za-z_]\w*\s*=/.test(line)) return true;

  return false;
}

/** Parser feedback only: never execute code, infer types, or reject an answer. */
export function syntaxDiagnostics(state: EditorState, languageName?: string): Diagnostic[] {
  // Large documents may never be parsed in full while the viewport stays at
  // the top. Use the available tree, excluding recovery at its unfinished edge.
  const tree = syntaxTree(state);
  const complete = syntaxTreeAvailable(state);
  const isC = languageName === "C" || languageName === "C++";
  const source = isC ? state.doc.toString() : "";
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
}

export function syntaxDiagnosticsExtension(languageName?: string): Extension {
  return linter(view => syntaxDiagnostics(view.state, languageName), {
    delay: 300,
    needsRefresh: update => syntaxTree(update.startState) !== syntaxTree(update.state),
  });
}
