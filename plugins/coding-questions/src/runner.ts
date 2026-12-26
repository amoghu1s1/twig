import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  compilerEnvFor,
  DEFAULT_CODING_CONFIG,
  splitCompilerFlags,
  type CodingConfig,
  type RunCaseInput,
  type RunCaseResult,
  type RunCodeResult,
  type ToolchainInfo,
} from "./config.ts";
import type { CodingTestResult, CodingTests } from "./test-result.ts";

const OUTPUT_LIMIT = 64 * 1024;
const ALLOWED_RUNTIMES = new Set([
  "node", "deno", "bun", "tsx", "python", "python3", "pytest",
  "ruby", "perl", "php", "go", "cargo", "rustc", "java", "javac",
  "gcc", "g++", "clang", "clang++", "dotnet", "swift", "sh", "bash",
]);

function safeChildEnv(cwd: string, config: CodingConfig): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV ?? "production",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    LANG: process.env.LANG ?? "C.UTF-8",
    HOME: cwd,
    TMPDIR: cwd,
    ...compilerEnvFor(config),
  };
}

function normalizeProgramName(program: string): string {
  const base = path.basename(program).toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

export async function findBwrapSandbox(): Promise<string | null> {
  if (process.platform !== "linux") return null;
  const dirs = (process.env.PATH ?? "/usr/bin:/bin").split(path.delimiter).filter(Boolean);
  for (const candidate of [...dirs.map((d) => path.join(d, "bwrap")), "/usr/bin/bwrap"]) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch { /* try next */ }
  }
  return null;
}

export async function resolveExecutable(program: string): Promise<string | null> {
  if (!program || program.includes("\0")) return null;
  if (path.isAbsolute(program)) {
    try {
      await access(program, constants.X_OK);
      return program;
    } catch { return null; }
  }
  const dirs = (process.env.PATH ?? "/usr/bin:/bin").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, program);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch { /* try next */ }
  }
  return null;
}

export async function detectToolchain(): Promise<ToolchainInfo> {
  const bwrap = process.platform === "linux" ? await findBwrapSandbox() : null;
  const probe = async (name: string): Promise<string | null> => {
    const resolved = await resolveExecutable(name);
    if (!resolved) return null;
    return resolved;
  };
  const [gcc, clang, gxx, clangxx, python3, node, sh, rustc, go] = await Promise.all([
    probe("gcc"),
    probe("clang"),
    probe("g++"),
    probe("clang++"),
    probe("python3"),
    probe("node"),
    probe("sh"),
    probe("rustc"),
    probe("go"),
  ]);
  return {
    platform: process.platform,
    sandboxAvailable: process.platform === "linux" ? bwrap !== null : false,
    compilers: { gcc, clang, "g++": gxx, "clang++": clangxx, rustc, go },
    runtimes: { python3, node, sh },
  };
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Test run aborted", "AbortError");
}

function capture() {
  const bytes = Buffer.alloc(OUTPUT_LIMIT);
  let length = 0;
  let truncated = false;
  return {
    append(chunk: Buffer) {
      const remaining = OUTPUT_LIMIT - length;
      const count = Math.min(remaining, chunk.length);
      chunk.copy(bytes, length, 0, count);
      length += count;
      if (chunk.length > remaining) truncated = true;
    },
    text() {
      let end = length;
      if (truncated && end > 0) {
        let start = end - 1;
        while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
        const lead = bytes[start]!;
        const width = lead >= 0xf0 && lead <= 0xf4 ? 4
          : lead >= 0xe0 && lead <= 0xef ? 3
          : lead >= 0xc2 && lead <= 0xdf ? 2 : 1;
        if (end - start < width) end = start;
      }
      return bytes.subarray(0, end).toString("utf8");
    },
    truncated: () => truncated,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RawExecResult {
  status: CodingTestResult["status"];
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  message?: string;
  timedOut: boolean;
}

async function execSandboxed(
  cwd: string,
  executable: string,
  args: readonly string[],
  options: {
    stdin?: string;
    signal?: AbortSignal;
    timeoutMs: number;
    config: CodingConfig;
    allowAnyInCwd?: boolean;
  },
): Promise<RawExecResult> {
  checkAbort(options.signal);
  const stdout = capture();
  const stderr = capture();
  const make = (status: CodingTestResult["status"], exitCode: number | null, timedOut: boolean, message?: string): RawExecResult => ({
    status, exitCode, stdout: stdout.text(), stderr: stderr.text(),
    stdoutTruncated: stdout.truncated(), stderrTruncated: stderr.truncated(),
    timedOut,
    ...(message === undefined ? {} : { message }),
  });

  if (typeof executable !== "string" || !executable || executable.includes("\0")) {
    return make("error", null, false, "Could not launch process: invalid executable name");
  }
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    return make("error", null, false, "Could not launch process: invalid arguments");
  }
  const inCwd = options.allowAnyInCwd && path.resolve(executable).startsWith(path.resolve(cwd) + path.sep);
  if (!inCwd && !ALLOWED_RUNTIMES.has(normalizeProgramName(executable))) {
    return make("error", null, false, `Could not launch process: executable "${path.basename(executable)}" is not an allowed runtime`);
  }

  let command = executable;
  let commandArgs: string[] = [...args];
  if (process.platform === "linux") {
    const bwrap = await findBwrapSandbox();
    if (!bwrap) {
      return make("error", null, false, "Could not launch process: bubblewrap (bwrap) sandbox is unavailable");
    }
    const resolved = inCwd ? path.resolve(executable) : await resolveExecutable(executable);
    if (!resolved) {
      return make("error", null, false, `Could not launch process: executable "${executable}" not found`);
    }
    const sandboxArgs = [
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--ro-bind", "/usr", "/usr",
      "--ro-bind-try", "/lib", "/lib",
      "--ro-bind-try", "/lib64", "/lib64",
      "--ro-bind-try", "/bin", "/bin",
      "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
      "--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
      "--ro-bind-try", "/etc/ssl", "/etc/ssl",
      "--dev", "/dev",
      "--proc", "/proc",
    ];
    if (!inCwd && !["/usr", "/bin", "/lib", "/lib64"].some((prefix) => resolved.startsWith(`${prefix}/`))) {
      sandboxArgs.push("--ro-bind", path.dirname(resolved), path.dirname(resolved));
    }
    sandboxArgs.push("--bind", cwd, cwd, "--chdir", cwd, "--", resolved, ...args);
    command = bwrap;
    commandArgs = sandboxArgs;
  }

  let child;
  try {
    child = spawn(command, commandArgs, {
      cwd,
      env: safeChildEnv(cwd, options.config),
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    checkAbort(options.signal);
    return make("error", null, false, `Could not launch process: ${errorMessage(error)}`);
  }

  return new Promise<RawExecResult>((resolve, reject) => {
    let timedOut = false;
    let launchError: Error | undefined;
    let rootExited = false;
    let pipesClosed = false;
    let finishing = false;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let termination: Promise<void> | undefined;
    const terminate = (): Promise<void> => {
      if (termination) return termination;
      if (child.pid === undefined) return Promise.resolve();
      if (process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* group already gone */ }
        if (!rootExited) child.kill("SIGKILL");
        termination = Promise.resolve();
      } else {
        termination = new Promise<void>((done) => {
          const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, shell: false });
          killer.on("error", () => { child.kill("SIGKILL"); });
          killer.on("close", () => { child.kill("SIGKILL"); done(); });
        });
      }
      return termination;
    };
    const finalize = () => {
      if (finishing || !rootExited || (!pipesClosed && !timedOut && !options.signal?.aborted)) return;
      finishing = true;
      clearTimeout(timer);
      void (async () => {
        try {
          await terminate();
          checkAbort(options.signal);
          if (timedOut) resolve(make("error", exitCode, true, `Process exceeded the ${Math.round(options.timeoutMs / 1000)} second timeout`));
          else if (launchError) resolve(make("error", null, false, `Could not launch process: ${launchError.message}`));
          else if (exitSignal !== null) resolve(make("error", exitCode, false, `Process terminated by signal ${exitSignal}`));
          else if (exitCode === null) resolve(make("error", null, false, "Process exited without an exit code"));
          else resolve(make(exitCode === 0 ? "passed" : "failed", exitCode, false));
        } catch (error) { reject(error); }
        finally { options.signal?.removeEventListener("abort", onAbort); }
      })();
    };
    const stop = () => {
      void terminate();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      finalize();
    };
    const onAbort = () => { stop(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => { stdout.append(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr.append(chunk); });
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      launchError = error;
      if (child.pid === undefined) rootExited = true;
      void terminate();
      finalize();
    });
    child.on("exit", (code, observedSignal) => {
      rootExited = true;
      exitCode = code;
      exitSignal = observedSignal;
      void terminate();
      finalize();
    });
    child.on("close", (code, observedSignal) => {
      if (!rootExited) {
        rootExited = true;
        exitCode = code;
        exitSignal = observedSignal;
      }
      pipesClosed = true;
      finalize();
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin, "utf8");
    else child.stdin.end();
    if (options.signal?.aborted) onAbort();
  });
}

/** Run the teacher's process recipe verbatim, without interpreting its language. */
export async function runTests({ dataDirectory, questionId, answer, tests, signal, config = DEFAULT_CODING_CONFIG }: {
  dataDirectory: string;
  questionId: string;
  answer: string;
  tests: CodingTests;
  signal?: AbortSignal;
  config?: CodingConfig;
}): Promise<CodingTestResult> {
  checkAbort(signal);
  if (!questionId || questionId === "." || questionId === ".." || /[/\\\0]/u.test(questionId) || path.isAbsolute(questionId)) {
    throw new Error("questionId must be a single safe path segment");
  }
  const runsDirectory = path.resolve(dataDirectory, "test-runs");
  const questionDirectory = path.resolve(runsDirectory, questionId);
  if (path.dirname(questionDirectory) !== runsDirectory) {
    throw new Error("questionId must be a single safe path segment");
  }
  let workspace: string | undefined;
  try {
    await mkdir(questionDirectory, { recursive: true });
    checkAbort(signal);
    workspace = await mkdtemp(path.join(questionDirectory, "attempt-"));
    checkAbort(signal);
    await writeFile(path.join(workspace, "answer.txt"), answer, "utf8");
    checkAbort(signal);
    const raw = await execSandboxed(workspace, tests.program, tests.args, {
      stdin: tests.code,
      signal,
      timeoutMs: config.timeoutMs,
      config,
    });
    return {
      status: raw.status,
      exitCode: raw.exitCode,
      stdout: raw.stdout,
      stderr: raw.stderr,
      stdoutTruncated: raw.stdoutTruncated,
      stderrTruncated: raw.stderrTruncated,
      ...(raw.message === undefined ? {} : { message: raw.message }),
    };
  } finally {
    let rmError: unknown;
    try {
      if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
    } catch (error) {
      rmError = error;
    }
    if (rmError !== undefined) {
      console.error("[coding-questions] failed to clean up test workspace:", rmError);
      throw rmError;
    }
    checkAbort(signal);
  }
}

export function canonicalLanguageKey(language: string): "c" | "cpp" | "python" | "javascript" | "other" {
  const norm = language.trim().toLowerCase();
  if (norm === "c" || norm === "c23" || norm === "c17" || norm === "c11" || norm === "c99" || norm === "c89" || norm === "gcc" || norm === "clang" || norm === "modern c") return "c";
  if (norm === "cpp" || norm === "c++" || norm === "cxx" || norm === "cc" || norm === "c++20" || norm === "c++23") return "cpp";
  if (norm === "python" || norm === "python3" || norm === "py") return "python";
  if (norm === "javascript" || norm === "js" || norm === "node" || norm === "mjs") return "javascript";
  return "other";
}

function stripWorkspace(text: string, cwd: string): string {
  return text.split(cwd + path.sep).join("").split(cwd).join("");
}

/** Compile and run standalone code (or run against explicit tests / edge cases) inside bwrap. */
export async function runCode({
  dataDirectory,
  language,
  code,
  stdin,
  tests,
  cases,
  signal,
  config = DEFAULT_CODING_CONFIG,
}: {
  dataDirectory: string;
  language: string;
  code: string;
  stdin?: string;
  tests?: CodingTests;
  cases?: RunCaseInput[];
  signal?: AbortSignal;
  config?: CodingConfig;
}): Promise<RunCodeResult> {
  const started = Date.now();
  const duration = () => Date.now() - started;

  // If a full teacher test recipe is supplied, run it verbatim against answer.txt.
  if (tests) {
    const runsDirectory = path.resolve(dataDirectory, "live-runs");
    let workspace: string | undefined;
    try {
      await mkdir(runsDirectory, { recursive: true });
      workspace = await mkdtemp(path.join(runsDirectory, "run-"));
      await writeFile(path.join(workspace, "answer.txt"), code, "utf8");
      const raw = await execSandboxed(workspace, tests.program, tests.args, {
        stdin: tests.code,
        signal,
        timeoutMs: config.timeoutMs,
        config,
      });
      return {
        status: raw.status,
        language,
        exitCode: raw.exitCode,
        stdout: stripWorkspace(raw.stdout, workspace),
        stderr: stripWorkspace(raw.stderr, workspace),
        stdoutTruncated: raw.stdoutTruncated,
        stderrTruncated: raw.stderrTruncated,
        timedOut: raw.timedOut,
        durationMs: duration(),
        ...(raw.message ? { message: raw.message } : {}),
      };
    } finally {
      if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
  }

  const kind = canonicalLanguageKey(language);
  const runsDirectory = path.resolve(dataDirectory, "live-runs");
  let workspace: string | undefined;
  try {
    await mkdir(runsDirectory, { recursive: true });
    workspace = await mkdtemp(path.join(runsDirectory, "run-"));

    let runExecutable: string;
    let runArgs: string[] = [];
    let allowAnyInCwd = false;
    let compilerUsed: string | undefined;
    let compileWarnings = "";

    if (kind === "c" || kind === "cpp") {
      const candidates = kind === "c"
        ? (config.compiler === "clang" ? ["clang", "gcc"] : ["gcc", "clang"])
        : (config.compiler === "clang" ? ["clang++", "g++"] : ["g++", "clang++"]);
      let resolvedCompiler: string | null = null;
      for (const candidate of candidates) {
        const found = await resolveExecutable(candidate);
        if (found) {
          resolvedCompiler = candidate;
          break;
        }
      }
      if (!resolvedCompiler) {
        return {
          status: "error",
          language,
          exitCode: null,
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          timedOut: false,
          durationMs: duration(),
          message: `No ${kind === "c" ? "C" : "C++"} compiler found on PATH (tried ${candidates.join(", ")}).`,
        };
      }
      compilerUsed = resolvedCompiler;
      const ext = kind === "c" ? "c" : "cpp";
      const srcPath = path.join(workspace, `main.${ext}`);
      const binPath = path.join(workspace, process.platform === "win32" ? "program.exe" : "program");
      await writeFile(srcPath, code, "utf8");
      const flags = [
        kind === "c" ? `-std=${config.cStandard}` : "-std=c++20",
        ...splitCompilerFlags(config.cFlags),
        ...(config.sanitizers ? ["-fsanitize=address,undefined"] : []),
        "-O0",
        "-pipe",
        srcPath,
        "-o",
        binPath,
      ];
      const compile = await execSandboxed(workspace, resolvedCompiler, flags, {
        signal,
        timeoutMs: Math.max(config.timeoutMs, 15_000),
        config,
      });
      const compileOut = stripWorkspace(compile.stderr || compile.stdout, workspace).trimEnd();
      if (compile.status !== "passed") {
        return {
          status: "failed",
          language,
          exitCode: compile.exitCode,
          stdout: stripWorkspace(compile.stdout, workspace),
          stderr: compileOut,
          compileError: compileOut || compile.message || "Compilation failed.",
          stdoutTruncated: compile.stdoutTruncated,
          stderrTruncated: compile.stderrTruncated,
          timedOut: compile.timedOut,
          durationMs: duration(),
          compilerUsed,
          ...(compile.message ? { message: compile.message } : {}),
        };
      }
      compileWarnings = compileOut;
      runExecutable = binPath;
      allowAnyInCwd = true;
    } else if (kind === "python") {
      const srcPath = path.join(workspace, "main.py");
      await writeFile(srcPath, code, "utf8");
      runExecutable = "python3";
      runArgs = [srcPath];
    } else if (kind === "javascript") {
      const srcPath = path.join(workspace, "main.js");
      await writeFile(srcPath, code, "utf8");
      runExecutable = "node";
      runArgs = [srcPath];
    } else {
      return {
        status: "error",
        language,
        exitCode: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        durationMs: duration(),
        message: `Live standalone Run is not configured for "${language}". Supply a test recipe to execute it.`,
      };
    }

    if (cases && cases.length > 0) {
      const caseResults: RunCaseResult[] = [];
      let allPassed = true;
      for (const tc of cases) {
        checkAbort(signal);
        const raw = await execSandboxed(workspace, runExecutable, runArgs, {
          stdin: tc.input,
          signal,
          timeoutMs: config.timeoutMs,
          config,
          allowAnyInCwd,
        });
        const actual = stripWorkspace(raw.stdout, workspace).trim();
        const expected = tc.expected.trim();
        const errText = stripWorkspace(raw.stderr, workspace).trim();
        const passed = raw.status === "passed" && actual === expected;
        if (!passed) allPassed = false;
        caseResults.push({
          input: tc.input,
          expected: tc.expected,
          actual,
          passed,
          exitCode: raw.exitCode,
          ...(raw.message ? { error: raw.message } : errText ? { error: errText } : {}),
        });
      }
      return {
        status: allPassed ? "passed" : "failed",
        language,
        exitCode: allPassed ? 0 : 1,
        stdout: "",
        stderr: compileWarnings,
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        durationMs: duration(),
        ...(compilerUsed ? { compilerUsed } : {}),
        cases: caseResults,
        allPassed,
      };
    }

    const run = await execSandboxed(workspace, runExecutable, runArgs, {
      stdin,
      signal,
      timeoutMs: config.timeoutMs,
      config,
      allowAnyInCwd,
    });
    const combinedStderr = [compileWarnings, stripWorkspace(run.stderr, workspace).trimEnd()].filter(Boolean).join("\n");
    return {
      status: run.status,
      language,
      exitCode: run.exitCode,
      stdout: stripWorkspace(run.stdout, workspace),
      stderr: combinedStderr,
      stdoutTruncated: run.stdoutTruncated,
      stderrTruncated: run.stderrTruncated,
      timedOut: run.timedOut,
      durationMs: duration(),
      ...(compilerUsed ? { compilerUsed } : {}),
      ...(run.message ? { message: run.message } : {}),
    };
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }
}
