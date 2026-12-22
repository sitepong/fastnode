import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("../../src/xcode/platform.js", () => ({ requireMacOS: () => {}, isMacOS: () => true }));

import { runTests, parseTestCounts } from "../../src/scan/index.js";

function fakeProc(code: number, out: string) {
  const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  setTimeout(() => {
    proc.stdout.emit("data", Buffer.from(out));
    proc.emit("close", code);
  }, 1);
  return proc;
}

const log = [
  "Test Suite 'LoginTests' passed.",
  "\t Executed 2 tests, with 0 failures (0 unexpected) in 0.1 (0.1) seconds",
  "Test Suite 'ProfileTests' failed.",
  "\t Executed 3 tests, with 1 failure (1 unexpected) in 0.2 (0.2) seconds",
  "Test Suite 'All tests' failed.",
  "\t Executed 5 tests, with 1 failure (1 unexpected) in 0.3 (0.3) seconds",
].join("\n");

describe("parseTestCounts", () => {
  it("uses the last (summary) line, not the first suite's", () => {
    expect(parseTestCounts(log)).toEqual({ total: 5, failures: 1, skipped: 0 });
  });
  it("reads skipped counts", () => {
    expect(parseTestCounts("Executed 7 tests, with 2 tests skipped and 0 failures (0 unexpected)")).toEqual({
      total: 7,
      failures: 0,
      skipped: 2,
    });
  });
  it("returns zeros with no summary", () => {
    expect(parseTestCounts("** BUILD FAILED **")).toEqual({ total: 0, failures: 0, skipped: 0 });
  });
});

describe("runTests", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "scan-"));
    spawnMock.mockReset();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("fails when xcodebuild exits non-zero even with no failing tests", async () => {
    spawnMock.mockImplementation(() =>
      fakeProc(65, "Executed 2 tests, with 0 failures (0 unexpected)\n** TEST FAILED **"),
    );
    const res = await runTests({ scheme: "A", outputDirectory: dir });
    expect(res.success).toBe(false);
    expect(res.exitCode).toBe(65);
    expect(res.failures).toBe(0);
  });

  it("fails on a build failure with no test output", async () => {
    spawnMock.mockImplementation(() => fakeProc(65, "** BUILD FAILED **"));
    const res = await runTests({ scheme: "A", outputDirectory: dir });
    expect(res.success).toBe(false);
    expect(res.totalTests).toBe(0);
  });

  it("succeeds on exit 0 and reports the total", async () => {
    spawnMock.mockImplementation(() =>
      fakeProc(0, "Executed 2 tests, with 0 failures (0 unexpected)\nExecuted 4 tests, with 0 failures (0 unexpected)"),
    );
    const res = await runTests({ scheme: "A", outputDirectory: dir, collectTestDiagnostics: "never" });
    expect(res.success).toBe(true);
    expect(res.totalTests).toBe(4);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain("-collect-test-diagnostics");
  });
});
