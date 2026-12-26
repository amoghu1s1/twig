import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_CODING_CONFIG, normalizeConfig } from "../src/config.ts";
import { isC23FalsePositive } from "../src/diagnostics.ts";
import { detectToolchain, runCode } from "../src/runner.ts";

test("isC23FalsePositive filters valid C23 constructs while keeping ordinary lines flagged", () => {
  const src = [
    "constexpr int x = 42;",
    "auto p = nullptr;",
    "_BitInt(128) big = 7wb;",
    "typeof(x) y = 0b1011;",
    "[[nodiscard]] int f(void);",
    "int broken = ",
  ].join("\n");
  assert.equal(isC23FalsePositive(src, 0, 9), true);
  assert.equal(isC23FalsePositive(src, src.indexOf("nullptr"), src.indexOf("nullptr") + 7), true);
  assert.equal(isC23FalsePositive(src, src.indexOf("7wb"), src.indexOf("7wb") + 3), true);
  assert.equal(isC23FalsePositive(src, src.indexOf("0b1011"), src.indexOf("0b1011") + 6), true);
  assert.equal(isC23FalsePositive(src, src.indexOf("int f"), src.indexOf("int f") + 5), true);
  assert.equal(isC23FalsePositive(src, src.indexOf("broken"), src.indexOf("broken") + 6), false);
});

test("config normalization clamps timeout and enforces safe defaults", () => {
  const cfg = normalizeConfig({ compiler: "clang", cStandard: "c23", timeoutMs: 999_999, sanitizers: true });
  assert.equal(cfg.compiler, "clang");
  assert.equal(cfg.cStandard, "c23");
  assert.equal(cfg.timeoutMs, 30_000);
  assert.equal(cfg.sanitizers, true);
  assert.deepEqual(normalizeConfig(null), DEFAULT_CODING_CONFIG);
});

test("runCode compiles and runs Modern C23 with edge cases inside bwrap (Linux)", async (t) => {
  const tc = await detectToolchain();
  if (process.platform !== "linux" || !tc.sandboxAvailable || !tc.compilers.gcc) {
    t.skip("Linux bwrap + gcc required");
    return;
  }
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "coding-c23-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const code = `
#include <stdio.h>
#include <stdbit.h>
#include <stdckdint.h>
int main(void) {
    unsigned x = 0;
    if (scanf("%u", &x) != 1) return 2;
    constexpr int bonus = 1;
    int out = 0;
    if (ckd_add(&out, (int)stdc_count_ones(x), bonus)) return 3;
    auto p = nullptr;
    (void)p;
    printf("%d\\n", out);
    return 0;
}
`;
  const res = await runCode({
    dataDirectory: dataDir,
    language: "c23",
    code,
    cases: [
      { input: "11\n", expected: "4" },
      { input: "0\n", expected: "1" },
    ],
    config: DEFAULT_CODING_CONFIG,
  });
  assert.equal(res.status, "passed", JSON.stringify(res));
  assert.equal(res.allPassed, true);
  assert.equal(res.cases?.length, 2);
  assert.equal(res.compilerUsed, "gcc");
});
