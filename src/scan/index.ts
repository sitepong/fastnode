import { spawn } from "node:child_process";
import { join } from "node:path";
import { mkdirSync, existsSync } from "node:fs";
import { requireMacOS } from "../xcode/platform.js";
import { buildTestCommand, type CollectTestDiagnostics } from "./command.js";
import { parseFailedTests } from "./retry.js";

export type { FailedTest } from "./retry.js";
export { buildTestCommand, simulatorDestination } from "./command.js";
export type { CollectTestDiagnostics } from "./command.js";
export { parseFailedTests } from "./retry.js";

export interface ScanOptions {
  scheme?: string;
  workspace?: string;
  project?: string;
  devices?: string[];
  testPlan?: string;
  onlyTesting?: string[];
  skipTesting?: string[];
  configuration?: string;
  outputDirectory?: string;
  clean?: boolean;
  codeCoverage?: boolean;
  derivedDataPath?: string;
  resultBundlePath?: string;
  maxRetries?: number;
  /** Extra xcodebuild args: a shell-style string (quotes respected) or an already split array. */
  xcargs?: string | string[];
  /** `-collect-test-diagnostics on-failure|never`. */
  collectTestDiagnostics?: CollectTestDiagnostics;
  onOutput?: (chunk: string) => void;
}

export interface TestResult {
  success: boolean;
  totalTests: number;
  failures: number;
  skipped: number;
  retries: number;
  duration: number;
  reportPaths: string[];
  output: string;
  /** Exit code of the last xcodebuild run. */
  exitCode: number;
}

export async function runTests(options: ScanOptions): Promise<TestResult> {
  requireMacOS("scan");

  const outputDir = options.outputDirectory ?? join(process.cwd(), "test_output");
  mkdirSync(outputDir, { recursive: true });

  const resultBundlePath = options.resultBundlePath ?? join(outputDir, "result.xcresult");
  const maxRetries = options.maxRetries ?? 0;
  let retryCount = 0;
  let lastOutput = "";
  let lastExitCode = 1;
  let currentOnlyTesting = options.onlyTesting;

  const startTime = Date.now();

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const args = buildTestCommand({
      ...options,
      resultBundlePath: attempt === 0 ? resultBundlePath : `${resultBundlePath}-retry-${attempt}`,
      onlyTesting: currentOnlyTesting,
    });

    const result = await runXcodebuild(args, options.onOutput);
    lastOutput = result.output;
    lastExitCode = result.exitCode;

    if (result.exitCode === 0) {
      // Tests passed
      break;
    }

    if (attempt < maxRetries) {
      // Parse failures for retry
      const failed = parseFailedTests(result.output);
      if (failed.length === 0) break; // No parseable failures

      currentOnlyTesting = failed.map((f) => f.onlyTestingArg);
      retryCount++;
    }
  }

  // Parse test counts from output
  const counts = parseTestCounts(lastOutput);
  const duration = (Date.now() - startTime) / 1000;

  return {
    // A build failure or crash can leave no "Executed" line (or a passing
    // one): success also needs xcodebuild itself to have succeeded.
    success: lastExitCode === 0 && counts.failures === 0,
    totalTests: counts.total,
    failures: counts.failures,
    skipped: counts.skipped,
    retries: retryCount,
    duration,
    reportPaths: existsSync(resultBundlePath) ? [resultBundlePath] : [],
    output: lastOutput,
    exitCode: lastExitCode,
  };
}

function runXcodebuild(
  args: string[],
  onOutput?: (chunk: string) => void
): Promise<{ exitCode: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn("xcodebuild", args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";

    child.stdout.on("data", (data: Buffer) => {
      const chunk = data.toString();
      output += chunk;
      onOutput?.(chunk);
    });
    child.stderr.on("data", (data: Buffer) => {
      const chunk = data.toString();
      output += chunk;
      onOutput?.(chunk);
    });
    child.on("error", (err) => resolve({ exitCode: 1, output: output + String(err) }));
    child.on("close", (code) => resolve({ exitCode: code ?? 1, output }));
  });
}

/**
 * Read the test counts from xcodebuild output. Each suite prints its own
 * "Executed N tests, with M failures" line and the overall summary comes
 * last, so the last line is the total.
 */
export function parseTestCounts(output: string): { total: number; failures: number; skipped: number } {
  // Match: "Executed N tests, with [K tests skipped and] M failures (X unexpected) in Y (Z) seconds"
  const re = /Executed (\d+) tests?, with (?:(\d+) tests? skipped and )?(\d+) failures?/g;
  let last: RegExpExecArray | null = null;
  for (let m = re.exec(output); m; m = re.exec(output)) last = m;
  if (last) {
    return {
      total: parseInt(last[1], 10),
      failures: parseInt(last[3], 10),
      skipped: last[2] ? parseInt(last[2], 10) : 0,
    };
  }
  return { total: 0, failures: 0, skipped: 0 };
}
