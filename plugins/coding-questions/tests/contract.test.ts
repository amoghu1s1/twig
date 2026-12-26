import assert from "node:assert/strict";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import type { PluginBackendContextV2, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { definition, instructions, practiceInstructions, probeInstructions, problemDefinition, isReady, normalizeLineEndings, readTests } from "../src/contract.ts";
import { findLanguage } from "../src/editor.ts";

const question = Compile(definition.questionSchema);
const answer = Compile(definition.answerSchema);
const tests = { program: "node", args: ["-"], code: "process.exit(0);" };
const modelSolution = "```c\nint example(void) {\n    return 42;\n}\n```\n\nReturn the requested value.";

test("teacher/probe question and practice problem register via v2 with role-scoped instructions, warrant hook, RPCs, and cleanup", () => {
  const calls: Array<{ kind: string; value: unknown }> = [];
  const disposals: string[] = [];
  const cleanup = activate({
    apiVersion: 2,
    dataDirectory: "/tmp/coding-contract-fixture",
    config: { get: () => ({}), set: () => {}, patch: (p: Record<string, unknown>) => p },
    rpc: {
      register(value: { name: string }) { calls.push({ kind: "rpc", value: value.name }); return () => { disposals.push(`rpc:${value.name}`); }; },
      registerStream(value: { name: string }) { calls.push({ kind: "stream", value: value.name }); return () => { disposals.push(`stream:${value.name}`); }; },
    },
    warrant: {
      registerHook(opts: { id: string }) { calls.push({ kind: "warrant", value: opts.id }); return () => { disposals.push(`warrant:${opts.id}`); }; },
    },
    registerQuestionType(value: PluginQuestionTypeDefinition) { calls.push({ kind: "question", value }); return () => { disposals.push("question"); }; },
    registerProblemType(value: unknown) { calls.push({ kind: "problem", value }); return () => { disposals.push("problem"); }; },
    registerInstructions(value: { agents: string[]; text: string }) { calls.push({ kind: "instructions", value }); return () => { disposals.push(`instructions:${value.agents.join(",")}`); }; },
  } as unknown as PluginBackendContextV2);

  const registered = calls.find((c) => c.kind === "question")!.value as PluginQuestionTypeDefinition;
  assert.equal(typeof registered.gradeAnswer, "function");
  const { gradeAnswer: _grader, ...rest } = registered;
  assert.deepEqual(rest, definition);
  assert.equal(definition.teach.toolName, "coding_question");
  assert.equal(definition.probe.toolName, "coding_question");
  assert.equal(definition.showThinking, true);

  const problem = calls.find((c) => c.kind === "problem")!.value as typeof problemDefinition & { processSubmission: unknown };
  assert.equal(typeof problem.processSubmission, "function");
  assert.equal(problemDefinition.tool.toolName, "coding_problem");

  const inst = calls.filter((c) => c.kind === "instructions").map((c) => c.value);
  assert.deepEqual(inst, [
    { agents: ["teacher"], text: instructions },
    { agents: ["prober"], text: probeInstructions },
    { agents: ["practice"], text: practiceInstructions },
  ]);
  assert.ok(calls.some((c) => c.kind === "warrant" && c.value === "coding-questions-warrant"));
  const rpcs = calls.filter((c) => c.kind === "rpc").map((c) => c.value);
  assert.deepEqual(rpcs, ["get_config", "set_config", "list_languages", "run_code"]);
  assert.ok(calls.some((c) => c.kind === "stream" && c.value === "run_code_stream"));

  cleanup();
  assert.equal(disposals.length, 11);
  assert.equal(disposals.at(-1), "question");
});

test("practice requires language and tests, shares the code schema and keeps the solution in host common fields", () => {
  const problem = Compile(problemDefinition.problemSchema);
  assert.equal(problem.Check({ language: "unknown-language", tests }), true);
  assert.equal(problem.Check({ language: "c23", starterCode: "", tests }), true);
  for (const value of [{ language: "Python" }, { language: " ", tests }, { language: "Python", tests, modelSolution }, { language: "Python", tests, statement: "not payload" }, { language: "Python", tests: { ...tests, args: [1] } }]) assert.equal(problem.Check(value), false);
  assert.deepEqual(problemDefinition.submissionSchema, definition.answerSchema);
  assert.match(practiceInstructions, /repeated submissions/);
  assert.match(practiceInstructions, /Only the existing conclude tool/);
  assert.match(practiceInstructions, /Never execute the model solution/);
  assert.match(practiceInstructions, /30s/);
  assert.match(instructions, /TWIG_CC/);
  assert.match(instructions, /-std=/);
});

test("optional/empty starter code and arbitrary language, not a restricted language enum", () => {
  for (const value of [{ language: "c23", tests, modelSolution }, { language: "unknown-language", starterCode: "", tests, modelSolution }, { language: "C++", starterCode: "  int x;\r\n", tests, modelSolution }]) assert.equal(question.Check(value), true);
  for (const value of [{}, { language: " \n", tests, modelSolution }, { language: 4, tests, modelSolution }, { language: "js", starterCode: null, tests, modelSolution }, { language: "js", hiddenReference: "no", tests, modelSolution }]) assert.equal(question.Check(value), false);
});

test("grader recipe narrowing preserves literal strings/arguments and rejects unavailable input", () => {
  const recipe = { program: "/a path/runtime", args: ["-", "$literal", ""], code: "  exact test\r\n\n" };
  Object.freeze(recipe.args);
  Object.freeze(recipe);
  assert.deepEqual(readTests({ language: "anything", tests: recipe }), recipe);
  for (const payload of [undefined, null, [], {}, { tests: null }, { tests: false }, { tests: {} }, { tests: { ...recipe, program: " \n" } }, { tests: { ...recipe, args: [1] } }, { tests: { ...recipe, code: " \n" } }]) assert.throws(() => readTests(payload), /unavailable|invalid/);
});

test("readiness and saved answer schema agree; never trim code", () => {
  for (const code of ["", " ", "\t\n\r", "\u00a0"]) {
    assert.equal(isReady(code), false); assert.equal(answer.Check(code), false);
  }
  for (const code of ["0", "  x  \n", "\treturn false;\n\n", "<script>literal text</script>"]) {
    assert.equal(isReady(code), true); assert.equal(answer.Check(code), true);
    assert.equal(normalizeLineEndings(code), code);
  }
  for (const value of [null, false, {}, ["code"], 0]) assert.equal(answer.Check(value), false);
  assert.equal(normalizeLineEndings("  a\r\nb\rc\n\n"), "  a\nb\nc\n\n");
});

test("full standard catalog resolves C23 aliases and language names without fuzzy guessing", () => {
  for (const name of ["c", "c23", "c17", "c11", "modern c", "python", " JAVASCRIPT ", "TypeScript", "C++", "cpp", "sql", "Rust", "yaml", "shell", "LaTeX"]) {
    assert.ok(findLanguage(name), name);
  }
  assert.equal(findLanguage("not-a-known-language"), null);
  assert.equal(findLanguage("python-maybe"), null);
});
