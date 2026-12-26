import type { PluginBackendContextV2 } from "learnharness-plugin-api";
import { normalizeConfig, type CodingConfig, type RunCaseInput } from "./config.ts";
import { definition, instructions, practiceInstructions, probeInstructions, problemDefinition, readTests } from "./contract.ts";
import { detectToolchain, runCode, runTests } from "./runner.ts";
import type { CodingTests } from "./test-result.ts";

function getConfig(ctx: PluginBackendContextV2): CodingConfig {
  return normalizeConfig(ctx.config.get());
}

function readOptionalTests(value: unknown): CodingTests | undefined {
  if (value === undefined || value === null) return undefined;
  return readTests({ tests: value });
}

function readOptionalCases(value: unknown): RunCaseInput[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: RunCaseInput[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.input === "string" && typeof rec.expected === "string") {
      out.push({ input: rec.input, expected: rec.expected });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function activate(ctx: PluginBackendContextV2): () => void {
  const disposers: Array<() => void> = [];

  // 1. Teaching & Probe question type: coding_question
  disposers.push(
    ctx.registerQuestionType({
      ...definition,
      gradeAnswer(context) {
        if (typeof context.answer !== "string") throw new Error("Coding answers must be strings.");
        return runTests({
          dataDirectory: ctx.dataDirectory,
          questionId: context.questionId,
          answer: context.answer,
          tests: readTests(context.input.payload),
          signal: context.signal,
          config: getConfig(ctx),
        });
      },
    }),
  );

  // 2. Practice problem type: coding_problem
  disposers.push(
    ctx.registerProblemType({
      ...problemDefinition,
      processSubmission(context) {
        if (typeof context.submission !== "string") throw new Error("Coding submissions must be strings.");
        return runTests({
          dataDirectory: ctx.dataDirectory,
          questionId: context.problemId,
          answer: context.submission,
          tests: readTests(context.input.payload),
          signal: context.signal,
          config: getConfig(ctx),
        });
      },
    }),
  );

  // 3. Agent instructions (teacher, probe, and practice)
  disposers.push(ctx.registerInstructions({ agents: ["teacher"], text: instructions }));
  disposers.push(ctx.registerInstructions({ agents: ["prober"], text: probeInstructions }));
  disposers.push(ctx.registerInstructions({ agents: ["practice"], text: practiceInstructions }));

  // 4. Warrant hook (v2): count coding_question as a warranted teaching/diagnostic step
  disposers.push(
    ctx.warrant.registerHook({ id: "coding-questions-warrant" }, (hookCtx) => {
      if (hookCtx.toolName === "coding_question") {
        return {
          warranted: true,
          reason: "coding_question verifies understanding through executed code and test output.",
        };
      }
      return undefined;
    }),
  );

  // 5. Typed v2 RPCs for Settings and live pre-submit Run (also used by lp_micro_code)
  disposers.push(
    ctx.rpc.register({
      name: "get_config",
      async handler() {
        return {
          config: getConfig(ctx),
          toolchain: await detectToolchain(),
        };
      },
    }),
  );

  disposers.push(
    ctx.rpc.register({
      name: "set_config",
      handler(input) {
        const next = normalizeConfig(input);
        ctx.config.set(next as unknown as Record<string, unknown>);
        return { config: next };
      },
    }),
  );

  disposers.push(
    ctx.rpc.register({
      name: "list_languages",
      async handler() {
        const toolchain = await detectToolchain();
        return {
          config: getConfig(ctx),
          languages: ["c", "c23", "cpp", "python", "javascript"],
          toolchain,
        };
      },
    }),
  );

  disposers.push(
    ctx.rpc.register({
      name: "run_code",
      async handler(input, callCtx) {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error("run_code expects an object payload.");
        }
        const rec = input as Record<string, unknown>;
        const language = typeof rec.language === "string" && rec.language.trim() ? rec.language.trim() : "c";
        const code = typeof rec.code === "string" ? rec.code : "";
        if (!code.trim()) throw new Error("Cannot run empty code.");
        const stdin = typeof rec.stdin === "string" ? rec.stdin : undefined;
        const tests = readOptionalTests(rec.tests);
        const cases = readOptionalCases(rec.cases);
        return runCode({
          dataDirectory: ctx.dataDirectory,
          language,
          code,
          stdin,
          tests,
          cases,
          signal: callCtx.signal,
          config: getConfig(ctx),
        });
      },
    }),
  );

  // 6. Streaming RPC (SSE): emits phase status + result chunk for live UX
  disposers.push(
    ctx.rpc.registerStream({
      name: "run_code_stream",
      async *stream(input, callCtx) {
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          yield { event: "error", data: { message: "run_code_stream expects an object payload." } };
          return;
        }
        const rec = input as Record<string, unknown>;
        const language = typeof rec.language === "string" && rec.language.trim() ? rec.language.trim() : "c";
        const code = typeof rec.code === "string" ? rec.code : "";
        if (!code.trim()) {
          yield { event: "error", data: { message: "Cannot run empty code." } };
          return;
        }
        yield { event: "status", data: { phase: "running", language } };
        const result = await runCode({
          dataDirectory: ctx.dataDirectory,
          language,
          code,
          stdin: typeof rec.stdin === "string" ? rec.stdin : undefined,
          tests: readOptionalTests(rec.tests),
          cases: readOptionalCases(rec.cases),
          signal: callCtx.signal,
          config: getConfig(ctx),
        });
        yield { event: "result", data: result };
      },
    }),
  );

  return () => {
    for (let i = disposers.length - 1; i >= 0; i--) {
      try { disposers[i]!(); } catch { /* ignore */ }
    }
  };
}
