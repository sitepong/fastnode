import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock }));
vi.mock("../../src/xcode/platform.js", () => ({ requireMacOS: () => {}, isMacOS: () => true }));

import {
  parseTestResults,
  parseXCResultTestResultsJson,
  generateJUnitXml,
  parseDuration,
  extractDuration,
  relativeToWorkingDirectory,
  type XCTestResults,
} from "../../src/trainer/index.js";

type Call = string[];
function respond(handler: (args: Call) => string | Error) {
  execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
    const cb = rest[rest.length - 1] as (e: Error | null, r?: { stdout: string; stderr: string }) => void;
    const out = handler(args);
    if (out instanceof Error) cb(out);
    else cb(null, { stdout: out, stderr: "" });
  });
}

const newFormat: XCTestResults = {
  testNodes: [
    {
      nodeType: "Test Plan",
      name: "Plan",
      children: [
        {
          nodeType: "Unit test bundle",
          name: "AppTests",
          children: [
            {
              nodeType: "Test Suite",
              name: "LoginTests",
              children: [
                {
                  nodeType: "Test Case",
                  name: "testOK()",
                  nodeIdentifier: "LoginTests/testOK()",
                  result: "Passed",
                  duration: "0,5s",
                  durationInSeconds: 0.512,
                },
                {
                  nodeType: "Test Case",
                  name: "testBad()",
                  nodeIdentifier: "LoginTests/testBad()",
                  result: "Failed",
                  duration: "1m 5s",
                  children: [
                    { nodeType: "Failure Message", name: "LoginTests.swift:42: XCTAssertTrue failed" },
                  ],
                },
                {
                  nodeType: "Test Suite",
                  name: "Nested",
                  children: [
                    {
                      nodeType: "Test Case",
                      name: "testSkip()",
                      nodeIdentifier: "LoginTests/Nested/testSkip()",
                      result: "Skipped",
                      durationInSeconds: 0,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe("parseDuration / extractDuration", () => {
  it("parses localized and minute durations", () => {
    expect(parseDuration("22s")).toBe(22);
    expect(parseDuration("0,011s")).toBeCloseTo(0.011);
    expect(parseDuration("1m 5s")).toBe(65);
    expect(parseDuration(undefined)).toBe(0);
  });
  it("prefers durationInSeconds, handles null", () => {
    expect(extractDuration({ durationInSeconds: 1.25, duration: "1s" })).toBe(1.25);
    expect(extractDuration({ durationInSeconds: null, duration: "2s" })).toBe(2);
  });
});

describe("parseXCResultTestResultsJson", () => {
  it("emits one suite per nested suite with classnames from identifiers", () => {
    const suites = parseXCResultTestResultsJson(newFormat);
    expect(suites.map((s) => s.name)).toEqual(["AppTests.LoginTests", "AppTests.LoginTests.Nested"]);
    const [login, nested] = suites;
    expect(login.tests).toBe(2);
    expect(login.failures).toBe(1);
    expect(login.testCases[0].time).toBeCloseTo(0.512);
    expect(login.testCases[1].time).toBe(65);
    expect(login.testCases[1].className).toBe("LoginTests");
    expect(login.testCases[1].fileName).toBe("LoginTests.swift");
    expect(login.testCases[1].lineNumber).toBe(42);
    expect(nested.testCases[0].failure).toBe("skipped");
    expect(nested.testCases[0].className).toBe("LoginTests.Nested");
  });

  it("flattens nested suites into one per bundle", () => {
    const suites = parseXCResultTestResultsJson(newFormat, { flattenNestedTestsuites: true });
    expect(suites).toHaveLength(1);
    expect(suites[0].name).toBe("AppTests");
    expect(suites[0].tests).toBe(3);
    expect(suites[0].failures).toBe(1);
  });

  it("merges per-device children and keeps repetitions and argument failures", () => {
    const json: XCTestResults = {
      testNodes: [
        {
          nodeType: "Test Plan",
          children: [
            {
              nodeType: "Unit test bundle",
              name: "B",
              children: [
                {
                  nodeType: "Test Case",
                  name: "testArg(x:)",
                  nodeIdentifier: "S/testArg(x:)",
                  result: "Failed",
                  children: [
                    {
                      nodeType: "Device",
                      name: "iPhone 16",
                      children: [{ nodeType: "Arguments", name: "1", result: "Passed", children: [] }],
                    },
                    {
                      nodeType: "Device",
                      name: "iPhone 17",
                      children: [
                        {
                          nodeType: "Arguments",
                          name: "1",
                          result: "Failed",
                          children: [
                            {
                              nodeType: "Failure Message",
                              name: "boom",
                              sourceLocation: { filePath: "/elsewhere/S.swift", lineNumber: 7 },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
                {
                  nodeType: "Test Case",
                  name: "testFlaky()",
                  nodeIdentifier: "S/testFlaky()",
                  result: "Passed",
                  children: [
                    { nodeType: "Repetition", name: "Retry 1", result: "Failed", durationInSeconds: 1, children: [{ nodeType: "Failure Message", name: "flaky" }] },
                    { nodeType: "Repetition", name: "Retry 2", result: "Passed", durationInSeconds: 2 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const [suite] = parseXCResultTestResultsJson(json);
    const arg = suite.testCases[0];
    expect(arg.name).toBe("testArg(1)");
    expect(arg.failure).toBe("boom");
    expect(arg.fileName).toBe("/elsewhere/S.swift");
    expect(arg.lineNumber).toBe(7);
    expect(suite.testCases.slice(1).map((t) => t.failure)).toEqual(["flaky", null]);
    expect(suite.testCases.slice(1).map((t) => t.time)).toEqual([1, 2]);
  });
});

describe("relativeToWorkingDirectory", () => {
  it("strips the cwd prefix (resolving symlinks) and leaves outside paths", () => {
    const cwd = realpathSync(process.cwd());
    expect(relativeToWorkingDirectory(join(cwd, "src", "x.ts"))).toBe(join("src", "x.ts"));
    expect(relativeToWorkingDirectory("/nope/x.swift")).toBe("/nope/x.swift");
  });
});

describe("generateJUnitXml", () => {
  it("writes file and line on <failure>", () => {
    const xml = generateJUnitXml([
      {
        name: "S",
        tests: 1,
        failures: 1,
        time: 1,
        testCases: [{ name: "t", className: "S", time: 1, failure: "bad", fileName: "a/S.swift", lineNumber: 3 }],
      },
    ]);
    expect(xml).toContain('<failure message="bad" file="a/S.swift" line="3">');
  });
  it("omits file/line when unknown", () => {
    const xml = generateJUnitXml([
      { name: "S", tests: 1, failures: 1, time: 1, testCases: [{ name: "t", className: "S", time: 1, failure: "bad" }] },
    ]);
    expect(xml).toContain('<failure message="bad">');
  });
});

describe("parseTestResults with xcresulttool", () => {
  let dir: string;
  let bundle: string;
  beforeEach(() => {
    execFileMock.mockReset();
    dir = mkdtempSync(join(tmpdir(), "trainer-"));
    bundle = join(dir, "r.xcresult");
    mkdirSync(bundle);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const legacyRoot = JSON.stringify({ actions: { _values: [{ actionResult: { testsRef: { id: { _value: "ref1" } } } }] } });
  const legacyTests = JSON.stringify({
    subtests: {
      _values: [
        {
          name: { _value: "Suite" },
          subtests: {
            _values: [
              { name: { _value: "t1" }, testStatus: { _value: "Success" }, duration: { _value: "0.1" } },
              {
                name: { _value: "t2" },
                testStatus: { _value: "Failure" },
                summaries: { _values: [{ failureSummaries: { _values: [{ message: { _value: "no" }, fileName: { _value: "/x/T.swift" }, lineNumber: { _value: "9" } }] } }] },
              },
            ],
          },
        },
      ],
    },
  });

  function legacyHandler(versionLine: string, calls: Call[]) {
    return (args: Call) => {
      calls.push(args);
      if (args[1] === "version") return versionLine;
      if (args.includes("test-results")) return JSON.stringify(newFormat);
      return args.includes("--id") ? legacyTests : legacyRoot;
    };
  }

  it("uses `get test-results tests` on xcresulttool >= 23021", async () => {
    const calls: Call[] = [];
    respond(legacyHandler("xcresulttool version 23021, format version 3.53 (current)", calls));
    const res = await parseTestResults({ path: bundle, outputDirectory: dir });
    expect(calls[1]).toEqual(["xcresulttool", "get", "test-results", "tests", "--path", bundle]);
    expect(res.totalTests).toBe(3);
    expect(readFileSync(res.junitPath, "utf-8")).toContain('file="LoginTests.swift" line="42"');
  });

  it("forceLegacyXcresulttool uses --legacy on new xcresulttool", async () => {
    const calls: Call[] = [];
    respond(legacyHandler("xcresulttool version 23500", calls));
    const res = await parseTestResults({ path: bundle, outputDirectory: dir, forceLegacyXcresulttool: true });
    expect(calls.some((c) => c.includes("test-results"))).toBe(false);
    expect(calls[1]).toContain("--legacy");
    expect(res.totalTests).toBe(2);
    expect(res.testSuites[0].testCases[1].fileName).toBe("/x/T.swift");
    expect(res.testSuites[0].testCases[1].lineNumber).toBe(9);
  });

  it("uses the legacy reader without --legacy on old xcresulttool", async () => {
    const calls: Call[] = [];
    respond(legacyHandler("xcresulttool version 22608", calls));
    const res = await parseTestResults({ path: bundle, outputDirectory: dir });
    expect(calls.some((c) => c.includes("test-results"))).toBe(false);
    expect(calls.slice(1).every((c) => !c.includes("--legacy"))).toBe(true);
    expect(res.totalTests).toBe(2);
  });

  it("falls back to --legacy when the new command fails", async () => {
    const calls: Call[] = [];
    const base = legacyHandler("xcresulttool version 23021", calls);
    respond((args) => (args.includes("test-results") ? new Error("unsupported") : base(args)));
    const res = await parseTestResults({ path: bundle, outputDirectory: dir });
    expect(calls.filter((c) => c.includes("--legacy")).length).toBe(2);
    expect(res.totalTests).toBe(2);
  });

  it("reads the version on every call (no caching)", async () => {
    const calls: Call[] = [];
    respond(legacyHandler("xcresulttool version 23021", calls));
    await parseTestResults({ path: bundle, outputDirectory: dir });
    await parseTestResults({ path: bundle, outputDirectory: dir });
    expect(calls.filter((c) => c[1] === "version").length).toBe(2);
  });
});
