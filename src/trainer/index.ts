import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync, writeFileSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { requireMacOS } from "../xcode/platform.js";
import * as plist from "plist";

const execFileAsync = promisify(execFile);

// ── Types ──────────────────────────────────────────────────────────────────

export interface TrainerOptions {
  path?: string;
  outputDirectory?: string;
  outputFilename?: string;
  failBuildOnError?: boolean;
  xcpretty?: boolean;
  /**
   * Always read the bundle with `xcresulttool get --format json --legacy`
   * instead of `xcresulttool get test-results tests` (Xcode 16+).
   */
  forceLegacyXcresulttool?: boolean;
  /**
   * Write each test target as one <testsuite> holding all of its test cases,
   * instead of one per nested test suite. The nesting stays in each test
   * case's className. No effect with the legacy parser, whose output is flat.
   */
  flattenNestedTestsuites?: boolean;
}

export interface JUnitResult {
  success: boolean;
  totalTests: number;
  failures: number;
  skipped: number;
  /** Total number of retried test attempts across all suites. */
  retries: number;
  numberOfRetries: number;
  /** Count of unique tests after collapsing retries. */
  numberOfTestsExcludingRetries: number;
  /** Count of unique failing tests after collapsing retries (last attempt wins). */
  numberOfFailuresExcludingRetries: number;
  junitPath: string;
  testSuites: TestSuite[];
}

export interface TestSuite {
  name: string;
  tests: number;
  failures: number;
  time: number;
  testCases: TestCase[];
}

export interface TestCase {
  name: string;
  className: string;
  time: number;
  failure: string | null;
  /** Source file of the (first) failure, relative to the cwd when inside it. */
  fileName?: string;
  /** Line of the (first) failure. */
  lineNumber?: number;
}

// ── xcresulttool JSON shapes ───────────────────────────────────────────────

interface XCResultValue {
  _value?: string;
  _values?: XCResultValue[];
  _type?: { _name?: string };
}

interface XCResultActionRecord {
  actionResult?: {
    testsRef?: { id?: XCResultValue };
  };
}

interface XCResultActionsInvocation {
  actions?: {
    _values?: XCResultActionRecord[];
  };
}

interface XCResultTestNode {
  name?: XCResultValue;
  identifier?: XCResultValue;
  duration?: XCResultValue;
  testStatus?: XCResultValue;
  subtests?: { _values?: XCResultTestNode[] };
  summaries?: {
    _values?: Array<{
      failureSummaries?: {
        _values?: Array<{
          message?: XCResultValue;
          fileName?: XCResultValue;
          lineNumber?: XCResultValue;
        }>;
      };
    }>;
  };
}

interface XCResultTestPlan {
  subtests?: { _values?: XCResultTestNode[] };
  name?: XCResultValue;
}

// ── plist test results shape ───────────────────────────────────────────────

interface PlistTestSuite {
  TestName?: string;
  TestIdentifier?: string;
  Duration?: number;
  TestStatus?: string;
  Subtests?: PlistTestSuite[];
  FailureSummaries?: Array<{
    Message?: string;
    FileName?: string;
    LineNumber?: number;
  }>;
}

// ── Main Entry Point ───────────────────────────────────────────────────────

/**
 * Parse test results from either .xcresult bundles or .plist files,
 * generate JUnit XML, and return structured results.
 *
 * Mirrors Fastlane trainer's test_parser.rb logic.
 */
export async function parseTestResults(
  options: TrainerOptions,
): Promise<JUnitResult> {
  const inputPath = options.path ?? findTestResults();
  const outputDir = options.outputDirectory ?? process.cwd();
  const outputFilename = options.outputFilename ?? "report.junit";
  const junitPath = join(outputDir, outputFilename);

  if (!existsSync(inputPath)) {
    throw new Error("Test results not found at: " + inputPath);
  }

  let testSuites: TestSuite[];

  if (inputPath.endsWith(".xcresult")) {
    requireMacOS("xcresult parsing");
    testSuites = await parseXCResult(inputPath, options);
  } else if (inputPath.endsWith(".plist")) {
    testSuites = parsePlistResults(inputPath);
  } else {
    // Try to detect: if it's a directory, it might be an xcresult bundle
    const stat = await import("node:fs").then((fs) =>
      fs.statSync(inputPath),
    );
    if (stat.isDirectory()) {
      requireMacOS("xcresult parsing");
      testSuites = await parseXCResult(inputPath, options);
    } else {
      // Attempt plist parsing as fallback
      testSuites = parsePlistResults(inputPath);
    }
  }

  // Compute aggregated stats
  let totalTests = 0;
  let failures = 0;
  let skipped = 0;

  for (const suite of testSuites) {
    totalTests += suite.tests;
    failures += suite.failures;
    for (const tc of suite.testCases) {
      if (tc.time === 0 && tc.failure === null) {
        // Heuristic: zero-duration passing tests are often skipped
      }
    }
  }

  // Count skipped tests (tests with name containing "skipped" or with specific markers)
  for (const suite of testSuites) {
    for (const tc of suite.testCases) {
      if (tc.failure === "skipped" || tc.failure === "disabled") {
        skipped++;
      }
    }
  }

  // Retry detection: xcresult emits one TestCase per attempt of the same
  // (className, name). The final attempt wins for pass/fail. Count the
  // retry attempts that preceded it and compute retry-adjusted totals.
  const { numberOfRetries, numberOfTestsExcludingRetries, numberOfFailuresExcludingRetries } =
    computeRetryStats(testSuites);

  // Generate JUnit XML
  const junitXml = generateJUnitXml(testSuites);
  writeFileSync(junitPath, junitXml, "utf-8");

  const success = numberOfFailuresExcludingRetries === 0;

  if (!success && options.failBuildOnError) {
    throw new Error(
      "Tests failed: " + numberOfFailuresExcludingRetries + " failure(s) out of " +
        numberOfTestsExcludingRetries + " test(s)",
    );
  }

  return {
    success,
    totalTests,
    failures,
    skipped,
    retries: numberOfRetries,
    numberOfRetries,
    numberOfTestsExcludingRetries,
    numberOfFailuresExcludingRetries,
    junitPath,
    testSuites,
  };
}

function computeRetryStats(testSuites: TestSuite[]): {
  numberOfRetries: number;
  numberOfTestsExcludingRetries: number;
  numberOfFailuresExcludingRetries: number;
} {
  let numberOfRetries = 0;
  let uniqueTests = 0;
  let uniqueFailures = 0;

  for (const suite of testSuites) {
    const attemptsByKey = new Map<string, TestCase[]>();
    for (const tc of suite.testCases) {
      const key = `${tc.className}::${tc.name}`;
      const arr = attemptsByKey.get(key) ?? [];
      arr.push(tc);
      attemptsByKey.set(key, arr);
    }
    for (const attempts of attemptsByKey.values()) {
      uniqueTests++;
      numberOfRetries += Math.max(0, attempts.length - 1);
      const last = attempts[attempts.length - 1];
      // Only real failures count — not "skipped" markers.
      if (last.failure !== null && last.failure !== "skipped" && last.failure !== "disabled") {
        uniqueFailures++;
      }
    }
  }

  return {
    numberOfRetries,
    numberOfTestsExcludingRetries: uniqueTests,
    numberOfFailuresExcludingRetries: uniqueFailures,
  };
}

// ── xcresult Parsing ───────────────────────────────────────────────────────

/** xcresulttool 23021 (Xcode 16) added `get test-results` and requires `--legacy` for `get --format json`. */
const XCRESULTTOOL_TEST_RESULTS_VERSION = 23021;

/**
 * Read `xcrun xcresulttool version`, e.g. "xcresulttool version 23021, format version 3.53 (current)".
 * Returns null when it cannot be read.
 */
export async function getXcresulttoolVersion(): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("xcrun", ["xcresulttool", "version"]);
    const match = /xcresulttool version (\d+)/.exec(String(stdout));
    return match ? parseInt(match[1], 10) : null;
  } catch {
    return null;
  }
}

async function parseXCResult(
  xcresultPath: string,
  options: TrainerOptions = {},
): Promise<TestSuite[]> {
  const version = await getXcresulttoolVersion();
  const supportsTestResults =
    version === null || version >= XCRESULTTOOL_TEST_RESULTS_VERSION;

  if (supportsTestResults && !options.forceLegacyXcresulttool) {
    try {
      const json = await xcresulttoolTestResults(xcresultPath);
      return parseXCResultTestResultsJson(JSON.parse(json) as XCTestResults, {
        flattenNestedTestsuites: options.flattenNestedTestsuites,
      });
    } catch {
      // Older xcresulttool (or an old bundle format): fall back to the legacy reader
    }
  }

  return parseLegacyXCResult(xcresultPath, version);
}

async function parseLegacyXCResult(
  xcresultPath: string,
  version: number | null,
): Promise<TestSuite[]> {
  const get = (id?: string) => xcresulttoolGetLegacy(xcresultPath, version, id);

  // Step 1: Get the top-level invocation record
  const rootJson = await get();
  const root = JSON.parse(rootJson) as XCResultActionsInvocation;

  const actions = root.actions?._values ?? [];
  const testSuites: TestSuite[] = [];

  for (const action of actions) {
    const testsRefId = action.actionResult?.testsRef?.id?._value;
    if (!testsRefId) continue;

    // Step 2: Get the test plan run summaries using the ref id
    const testsJson = await get(testsRefId);
    const testsRoot = JSON.parse(testsJson) as XCResultTestPlan;

    // Step 3: Walk the test tree to extract suites and cases
    const topNodes = testsRoot.subtests?._values ?? [];
    for (const node of topNodes) {
      extractTestSuites(node, testSuites);
    }
  }

  return testSuites;
}

function extractTestSuites(
  node: XCResultTestNode,
  suites: TestSuite[],
  parentName?: string,
): void {
  const name = node.name?._value ?? node.identifier?._value ?? "Unknown";
  const subtests = node.subtests?._values;

  if (subtests && subtests.length > 0) {
    // Check if children are leaf test cases or more groups
    const hasLeafTests = subtests.some(
      (s) => !s.subtests || !s.subtests._values || s.subtests._values.length === 0,
    );

    if (hasLeafTests) {
      // This node is a test suite containing test cases
      const testCases: TestCase[] = [];

      for (const sub of subtests) {
        if (sub.subtests?._values && sub.subtests._values.length > 0) {
          // Nested group -- recurse
          extractTestSuites(sub, suites, name);
        } else {
          // Leaf test case
          testCases.push(extractTestCase(sub, name));
        }
      }

      if (testCases.length > 0) {
        suites.push(makeSuite(parentName ? parentName + "." + name : name, testCases));
      }
    } else {
      // All children are groups -- recurse deeper
      for (const sub of subtests) {
        extractTestSuites(sub, suites, name);
      }
    }
  }
}

function extractTestCase(
  node: XCResultTestNode,
  className: string,
): TestCase {
  const name = node.name?._value ?? node.identifier?._value ?? "Unknown";
  const duration = node.duration?._value ? parseFloat(node.duration._value) : 0;
  const status = node.testStatus?._value ?? "";

  let failure: string | null = null;
  let fileName: string | undefined;
  let lineNumber: number | undefined;

  if (status === "Failure") {
    // Extract failure message from summaries
    const summaries = node.summaries?._values ?? [];
    const failureMessages: string[] = [];

    for (const summary of summaries) {
      const failureSummaries = summary.failureSummaries?._values ?? [];
      for (const fs of failureSummaries) {
        const msg = fs.message?._value ?? "Test failed";
        const file = fs.fileName?._value ?? "";
        const line = fs.lineNumber?._value ?? "";
        if (file) {
          failureMessages.push(msg + " (" + file + ":" + line + ")");
          if (fileName === undefined) {
            fileName = relativeToWorkingDirectory(file);
            const n = parseInt(line, 10);
            lineNumber = Number.isFinite(n) ? n : undefined;
          }
        } else {
          failureMessages.push(msg);
        }
      }
    }

    failure = failureMessages.length > 0
      ? failureMessages.join("\n")
      : "Test failed";
  } else if (status === "Skipped") {
    failure = "skipped";
  }

  return withLocation({ name, className, time: duration, failure }, fileName, lineNumber);
}

async function xcresulttoolTestResults(xcresultPath: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "xcrun",
    ["xcresulttool", "get", "test-results", "tests", "--path", xcresultPath],
    { maxBuffer: 50 * 1024 * 1024 },
  );
  return String(stdout);
}

async function xcresulttoolGetLegacy(
  xcresultPath: string,
  version: number | null,
  id?: string,
): Promise<string> {
  const baseArgs = ["xcresulttool", "get", "--format", "json", "--path", xcresultPath];
  if (id) baseArgs.push("--id", id);

  const run = async (legacy: boolean) => {
    const args = legacy ? [...baseArgs, "--legacy"] : baseArgs;
    const { stdout } = await execFileAsync("xcrun", args, {
      maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large results
    });
    return String(stdout);
  };

  if (version !== null) {
    return run(version >= XCRESULTTOOL_TEST_RESULTS_VERSION);
  }
  // Unknown version: Xcode 16+ needs --legacy, older xcresulttool rejects it
  try {
    return await run(true);
  } catch {
    return run(false);
  }
}

// ── xcresulttool `get test-results tests` (Xcode 16+) ──────────────────────

export interface XCTestNode {
  name?: string;
  nodeType?: string;
  nodeIdentifier?: string;
  result?: string;
  duration?: string;
  durationInSeconds?: number | null;
  tags?: string[];
  details?: string;
  sourceLocation?: { filePath?: string; lineNumber?: number };
  children?: XCTestNode[];
}

export interface XCTestResults {
  testNodes?: XCTestNode[];
  devices?: Array<Record<string, unknown>>;
  testPlanConfigurations?: Array<Record<string, unknown>>;
}

const SUITE_NODE_TYPES = new Set(["Test Suite", "Unit test bundle", "UI test bundle"]);
const FAILURE_LOCATION_REGEX = /^([^:\n]+):(\d+): /;

/**
 * Convert the JSON of `xcresulttool get test-results tests` into test suites.
 * Mirrors fastlane trainer's XCResult::TestPlan / TestSuite / TestCase.
 *
 * By default every suite that holds test cases is its own TestSuite named by
 * its path from the test bundle (e.g. "AppTests.LoginTests"). With
 * `flattenNestedTestsuites` there is one TestSuite per test bundle.
 */
export function parseXCResultTestResultsJson(
  json: XCTestResults,
  options: { flattenNestedTestsuites?: boolean } = {},
): TestSuite[] {
  const testPlan = json.testNodes?.find((n) => n.nodeType === "Test Plan");
  const bundles = testPlan
    ? testPlan.children ?? []
    : (json.testNodes ?? []).filter((n) => SUITE_NODE_TYPES.has(n.nodeType ?? ""));

  const suites: TestSuite[] = [];
  for (const bundle of bundles) {
    if (!SUITE_NODE_TYPES.has(bundle.nodeType ?? "")) continue;
    const bundleName = bundle.name ?? "Unknown";
    if (options.flattenNestedTestsuites) {
      const all: TestCase[] = [];
      collectSuiteCases(bundle, [], (_path, cases) => all.push(...cases));
      suites.push(makeSuite(bundleName, all));
    } else {
      collectSuiteCases(bundle, [], (path, cases) => {
        if (cases.length > 0) suites.push(makeSuite(path.join("."), cases));
      });
    }
  }
  return suites;
}

function collectSuiteCases(
  node: XCTestNode,
  parentPath: string[],
  emit: (path: string[], cases: TestCase[]) => void,
): void {
  const path = [...parentPath, node.name ?? "Unknown"];
  const cases: TestCase[] = [];
  const subSuites: XCTestNode[] = [];
  for (const child of node.children ?? []) {
    if (child.nodeType === "Test Case") {
      cases.push(...testCasesFromNode(child, path.join(".")));
    } else if (SUITE_NODE_TYPES.has(child.nodeType ?? "")) {
      subSuites.push(child);
    }
  }
  emit(path, cases);
  for (const sub of subSuites) collectSuiteCases(sub, path, emit);
}

function childrenOfType(node: XCTestNode | undefined, ...types: string[]): XCTestNode[] {
  return (node?.children ?? []).filter((c) => types.includes(c.nodeType ?? ""));
}

/**
 * With several run destinations, each device's results are in a `Device`
 * child of the test case. Read them as children of the test case, with one
 * `Arguments` node per argument across devices.
 */
function mergeDevices(node: XCTestNode): XCTestNode {
  const devices = childrenOfType(node, "Device");
  if (devices.length === 0) return node;

  const merged = new Map<string, XCTestNode>();
  const children = (node.children ?? []).filter((c) => !devices.includes(c));
  for (const device of devices) {
    const occurrences = new Map<string, number>();
    for (const child of device.children ?? []) {
      if (child.nodeType !== "Arguments") {
        children.push(child);
        continue;
      }
      const n = (occurrences.get(child.name ?? "") ?? 0) + 1;
      occurrences.set(child.name ?? "", n);
      const key = JSON.stringify([child.name ?? "", n]);
      const existing = merged.get(key);
      if (existing) {
        existing.children = [...(existing.children ?? []), ...(child.children ?? [])];
        if (child.result === "Failed") existing.result = "Failed";
      } else {
        const copy = { ...child, children: [...(child.children ?? [])] };
        merged.set(key, copy);
        children.push(copy);
      }
    }
  }
  return { ...node, children };
}

function testCasesFromNode(rawNode: XCTestNode, fallbackClassName: string): TestCase[] {
  const node = mergeDevices(rawNode);
  const argumentNodes = childrenOfType(node, "Arguments");
  const targets: Array<XCTestNode | null> = argumentNodes.length > 0 ? argumentNodes : [null];
  const className = classNameFromIdentifier(node.nodeIdentifier) ?? fallbackClassName;
  const baseName = node.name ?? "Unknown";

  const cases: TestCase[] = [];
  for (const arg of targets) {
    const attrs = arg ?? node;
    const name = arg
      ? /\(.*\)/.test(baseName)
        ? baseName.replace(/\(.*\)/, "(" + (arg.name ?? "") + ")")
        : baseName + " (" + (arg.name ?? "") + ")"
      : baseName;

    const repetitions = childrenOfType(attrs, "Repetition", "Test Case Run");
    if (repetitions.length > 0) {
      // One TestCase per attempt; the last attempt decides pass/fail.
      for (const rep of repetitions) {
        cases.push(buildCase(name, className, extractDuration(rep), rep.result, rep));
      }
    } else {
      cases.push(buildCase(name, className, extractDuration(node), attrs.result, attrs));
    }
  }
  return cases;
}

function buildCase(
  name: string,
  className: string,
  time: number,
  result: string | undefined,
  messagesNode: XCTestNode,
): TestCase {
  if (result === "Failed") {
    const failureNodes = childrenOfType(messagesNode, "Failure Message");
    const messages = failureNodes.map((n) => n.name ?? "Test failed");
    let fileName: string | undefined;
    let lineNumber: number | undefined;
    for (const fn of failureNodes) {
      const loc = fn.sourceLocation;
      if (loc?.filePath) {
        fileName = relativeToWorkingDirectory(loc.filePath);
        lineNumber = loc.lineNumber;
        break;
      }
      const m = FAILURE_LOCATION_REGEX.exec(fn.name ?? "");
      if (m) {
        fileName = m[1];
        lineNumber = parseInt(m[2], 10);
        break;
      }
    }
    return withLocation(
      { name, className, time, failure: messages.length > 0 ? messages.join("\n") : "Test failed" },
      fileName,
      lineNumber,
    );
  }
  if (result === "Skipped") {
    return { name, className, time, failure: "skipped" };
  }
  return { name, className, time, failure: null };
}

function classNameFromIdentifier(identifier: string | undefined): string | null {
  if (!identifier) return null;
  const parts = identifier.split("/");
  if (parts.length < 2) return null;
  return parts.slice(0, -1).join(".");
}

/**
 * `durationInSeconds` exists from Xcode 16.3; older bundles only have the
 * rounded, localized duration string ("1m 5s", "22s", "0,011s").
 */
export function extractDuration(node: { durationInSeconds?: number | null; duration?: string }): number {
  if (typeof node.durationInSeconds === "number") return node.durationInSeconds;
  return parseDuration(node.duration);
}

export function parseDuration(duration: string | undefined): number {
  if (!duration) return 0;
  const num = (s: string | undefined) => (s ? parseFloat(s.replace(",", ".")) || 0 : 0);
  if (duration.includes("m")) {
    const parts = duration.split(/\s+/);
    const minutes = num(parts.find((p) => p.includes("m"))?.replace("m", ""));
    const seconds = num(parts.find((p) => p.endsWith("s") && !p.includes("m"))?.replace(/s$/, ""));
    return minutes * 60 + seconds;
  }
  return num(duration.replace(/s$/, ""));
}

/**
 * Make a path relative to the working directory if it is inside it.
 * Symlinks are resolved first (Xcode can record /tmp/… for /private/tmp/…).
 */
export function relativeToWorkingDirectory(path: string): string {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const prefix = real(process.cwd()).replace(/\/+$/, "") + sep;
  const resolved = real(path);
  return resolved.startsWith(prefix) ? resolved.slice(prefix.length) : path;
}

function withLocation(tc: TestCase, fileName?: string, lineNumber?: number): TestCase {
  if (fileName !== undefined) tc.fileName = fileName;
  if (lineNumber !== undefined && Number.isFinite(lineNumber)) tc.lineNumber = lineNumber;
  return tc;
}

function makeSuite(name: string, testCases: TestCase[]): TestSuite {
  return {
    name,
    tests: testCases.length,
    failures: testCases.filter((tc) => tc.failure !== null && tc.failure !== "skipped").length,
    time: testCases.reduce((acc, tc) => acc + tc.time, 0),
    testCases,
  };
}


// ── Plist Parsing ──────────────────────────────────────────────────────────

function parsePlistResults(plistPath: string): TestSuite[] {
  const raw = readFileSync(plistPath, "utf-8");
  const parsed = plist.parse(raw);

  // The plist can be either a single test suite dict or an array
  const suites: TestSuite[] = [];

  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      extractPlistSuites(entry as PlistTestSuite, suites);
    }
  } else {
    extractPlistSuites(parsed as PlistTestSuite, suites);
  }

  return suites;
}

function extractPlistSuites(
  node: PlistTestSuite,
  suites: TestSuite[],
  parentName?: string,
): void {
  const name =
    node.TestName ?? node.TestIdentifier ?? "Unknown";
  const subtests = node.Subtests;

  if (subtests && subtests.length > 0) {
    const hasLeafTests = subtests.some(
      (s) => !s.Subtests || s.Subtests.length === 0,
    );

    if (hasLeafTests) {
      const testCases: TestCase[] = [];

      for (const sub of subtests) {
        if (sub.Subtests && sub.Subtests.length > 0) {
          extractPlistSuites(sub, suites, name);
        } else {
          testCases.push(extractPlistTestCase(sub, name));
        }
      }

      if (testCases.length > 0) {
        const failureCount = testCases.filter(
          (tc) => tc.failure !== null && tc.failure !== "skipped",
        ).length;
        const totalTime = testCases.reduce((acc, tc) => acc + tc.time, 0);

        suites.push({
          name: parentName ? parentName + "." + name : name,
          tests: testCases.length,
          failures: failureCount,
          time: totalTime,
          testCases,
        });
      }
    } else {
      for (const sub of subtests) {
        extractPlistSuites(sub, suites, name);
      }
    }
  }
}

function extractPlistTestCase(
  node: PlistTestSuite,
  className: string,
): TestCase {
  const name =
    node.TestName ?? node.TestIdentifier ?? "Unknown";
  const duration = node.Duration ?? 0;
  const status = node.TestStatus ?? "";

  let failure: string | null = null;

  if (status === "Failure") {
    const summaries = node.FailureSummaries ?? [];
    const messages = summaries.map((s) => {
      const msg = s.Message ?? "Test failed";
      const file = s.FileName ?? "";
      const line = s.LineNumber ?? "";
      return file ? msg + " (" + file + ":" + line + ")" : msg;
    });
    failure = messages.length > 0 ? messages.join("\n") : "Test failed";
    const located = summaries.find((s) => s.FileName);
    if (located?.FileName) {
      return withLocation(
        { name, className, time: duration, failure },
        relativeToWorkingDirectory(located.FileName),
        located.LineNumber,
      );
    }
  } else if (status === "Skipped") {
    failure = "skipped";
  }

  return { name, className, time: duration, failure };
}

// ── JUnit XML Generation ───────────────────────────────────────────────────

/**
 * Generate a JUnit XML string from test suites.
 * Mirrors Fastlane trainer's junit_generator.rb output format.
 */
export function generateJUnitXml(testSuites: TestSuite[]): string {
  const totalTests = testSuites.reduce((acc, s) => acc + s.tests, 0);
  const totalFailures = testSuites.reduce((acc, s) => acc + s.failures, 0);
  const totalTime = testSuites.reduce((acc, s) => acc + s.time, 0);

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    '<testsuites tests="' + totalTests +
    '" failures="' + totalFailures +
    '" time="' + totalTime.toFixed(3) + '">',
  );

  for (const suite of testSuites) {
    lines.push(
      '  <testsuite name="' + escapeXmlAttr(suite.name) +
      '" tests="' + suite.tests +
      '" failures="' + suite.failures +
      '" time="' + suite.time.toFixed(3) + '">',
    );

    for (const tc of suite.testCases) {
      if (tc.failure === "skipped") {
        lines.push(
          '    <testcase classname="' + escapeXmlAttr(tc.className) +
          '" name="' + escapeXmlAttr(tc.name) +
          '" time="' + tc.time.toFixed(3) + '">',
        );
        lines.push("      <skipped/>");
        lines.push("    </testcase>");
      } else if (tc.failure !== null) {
        lines.push(
          '    <testcase classname="' + escapeXmlAttr(tc.className) +
          '" name="' + escapeXmlAttr(tc.name) +
          '" time="' + tc.time.toFixed(3) + '">',
        );
        const location =
          (tc.fileName !== undefined ? ' file="' + escapeXmlAttr(tc.fileName) + '"' : "") +
          (tc.lineNumber !== undefined ? ' line="' + tc.lineNumber + '"' : "");
        lines.push(
          '      <failure message="' + escapeXmlAttr(tc.failure) + '"' + location + '>',
        );
        lines.push("        " + escapeXmlContent(tc.failure));
        lines.push("      </failure>");
        lines.push("    </testcase>");
      } else {
        lines.push(
          '    <testcase classname="' + escapeXmlAttr(tc.className) +
          '" name="' + escapeXmlAttr(tc.name) +
          '" time="' + tc.time.toFixed(3) + '"/>',
        );
      }
    }

    lines.push("  </testsuite>");
  }

  lines.push("</testsuites>");

  return lines.join("\n") + "\n";
}

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Auto-detect test results path. Searches common locations.
 */
function findTestResults(): string {
  const cwd = process.cwd();

  // Check for xcresult in common derived data locations
  const derivedDataPath = join(
    process.env.HOME ?? "/tmp",
    "Library",
    "Developer",
    "Xcode",
    "DerivedData",
  );

  if (existsSync(derivedDataPath)) {
    try {
      const projects = readdirSync(derivedDataPath);
      for (const project of projects) {
        const logsDir = join(
          derivedDataPath,
          project,
          "Logs",
          "Test",
        );
        if (!existsSync(logsDir)) continue;

        const entries = readdirSync(logsDir);
        const xcresults = entries
          .filter((e) => e.endsWith(".xcresult"))
          .map((e) => ({
            name: e,
            path: join(logsDir, e),
          }));

        if (xcresults.length > 0) {
          // Return the most recently modified one
          return xcresults[xcresults.length - 1].path;
        }
      }
    } catch {
      // Ignore errors scanning derived data
    }
  }

  // Check for plist in current directory
  const plistFiles = safeReaddir(cwd).filter(
    (f) => f.endsWith(".plist") && f.includes("Test"),
  );
  if (plistFiles.length > 0) {
    return join(cwd, plistFiles[0]);
  }

  throw new Error(
    "Could not auto-detect test results. Please specify the path option.",
  );
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeXmlContent(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
