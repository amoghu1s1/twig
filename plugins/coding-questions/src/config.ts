export type CCompilerPreference = "gcc" | "clang";
export type CStandard = "c23" | "c17" | "c11";

export interface CodingConfig {
  compiler: CCompilerPreference;
  cStandard: CStandard;
  cFlags: string;
  sanitizers: boolean;
  timeoutMs: number;
}

export const DEFAULT_CODING_CONFIG: CodingConfig = {
  compiler: "gcc",
  cStandard: "c23",
  cFlags: "-Wall -Wextra -Wpedantic",
  sanitizers: false,
  timeoutMs: 30_000,
};

export interface ToolchainInfo {
  platform: string;
  sandboxAvailable: boolean;
  compilers: Record<string, string | null>;
  runtimes: Record<string, string | null>;
}

export interface RunCaseInput {
  input: string;
  expected: string;
}

export interface RunCaseResult {
  input: string;
  expected: string;
  actual: string;
  passed: boolean;
  exitCode: number | null;
  error?: string;
}

export interface RunCodeResult {
  status: "passed" | "failed" | "error";
  language: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  compileError?: string;
  message?: string;
  timedOut: boolean;
  durationMs: number;
  compilerUsed?: string;
  cases?: RunCaseResult[];
  allPassed?: boolean;
}

export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 30_000;

export function normalizeConfig(raw: unknown): CodingConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_CODING_CONFIG };
  const input = raw as Record<string, unknown>;
  const compiler: CCompilerPreference = input.compiler === "clang" ? "clang" : "gcc";
  const cStandard: CStandard =
    input.cStandard === "c17" || input.cStandard === "c11" ? input.cStandard : "c23";
  const cFlags = typeof input.cFlags === "string" ? input.cFlags.trim().slice(0, 256) : DEFAULT_CODING_CONFIG.cFlags;
  const sanitizers = typeof input.sanitizers === "boolean" ? input.sanitizers : DEFAULT_CODING_CONFIG.sanitizers;
  const timeoutRaw = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
    ? Math.round(input.timeoutMs)
    : DEFAULT_CODING_CONFIG.timeoutMs;
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, timeoutRaw));
  return { compiler, cStandard, cFlags, sanitizers, timeoutMs };
}

/** Split whitespace-separated compiler flags safely (no shell expansion). */
export function splitCompilerFlags(flags: string): string[] {
  return flags
    .split(/\s+/)
    .map((f) => f.trim())
    .filter((f) => f.length > 0 && !f.includes("\0") && /^-[A-Za-z0-9_=.,+-]+$/.test(f));
}

export function compilerEnvFor(config: CodingConfig): Record<string, string> {
  const effectiveFlags = [
    ...splitCompilerFlags(config.cFlags),
    ...(config.sanitizers ? ["-fsanitize=address,undefined"] : []),
  ].join(" ");
  return {
    TWIG_CC: config.compiler,
    TWIG_CSTD: config.cStandard,
    TWIG_CFLAGS: effectiveFlags,
    TWIG_SANITIZERS: config.sanitizers ? "1" : "0",
    TWIG_TIMEOUT_MS: String(config.timeoutMs),
  };
}
