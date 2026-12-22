import { describe, it, expect } from "vitest";
import { buildTestCommand } from "../../src/scan/command.js";

describe("buildTestCommand", () => {
  it("builds basic test command with scheme", () => {
    const args = buildTestCommand({ scheme: "MyApp" });
    expect(args).toContain("test");
    expect(args).toContain("-scheme");
    expect(args).toContain("MyApp");
  });

  it("includes workspace", () => {
    const args = buildTestCommand({ workspace: "App.xcworkspace", scheme: "MyApp" });
    expect(args).toContain("-workspace");
    expect(args).toContain("App.xcworkspace");
  });

  it("includes project instead of workspace", () => {
    const args = buildTestCommand({ project: "App.xcodeproj", scheme: "MyApp" });
    expect(args).toContain("-project");
    expect(args).toContain("App.xcodeproj");
  });

  it("prefers workspace over project", () => {
    const args = buildTestCommand({
      workspace: "App.xcworkspace",
      project: "App.xcodeproj",
      scheme: "MyApp",
    });
    expect(args).toContain("-workspace");
    expect(args).not.toContain("-project");
  });

  it("includes clean before test", () => {
    const args = buildTestCommand({ scheme: "MyApp", clean: true });
    expect(args[0]).toBe("clean");
    expect(args[1]).toBe("test");
  });

  it("does not include clean when false", () => {
    const args = buildTestCommand({ scheme: "MyApp", clean: false });
    expect(args[0]).toBe("test");
  });

  it("includes explicit destination", () => {
    const args = buildTestCommand({ scheme: "X", destination: "platform=iOS Simulator,name=iPhone 15" });
    expect(args).toContain("-destination");
    expect(args).toContain("platform=iOS Simulator,name=iPhone 15");
  });

  it("builds destination from device names", () => {
    const args = buildTestCommand({ scheme: "X", devices: ["iPhone 15", "iPad Air"] });
    const destIndices = args.reduce<number[]>((acc, v, i) => v === "-destination" ? [...acc, i] : acc, []);
    expect(destIndices.length).toBe(2);
    expect(args[destIndices[0] + 1]).toContain("iPhone 15");
    expect(args[destIndices[1] + 1]).toContain("iPad Air");
  });

  it("prefers explicit destination over devices", () => {
    const args = buildTestCommand({
      scheme: "X",
      destination: "generic/platform=iOS",
      devices: ["iPhone 15"],
    });
    const destIndices = args.reduce<number[]>((acc, v, i) => v === "-destination" ? [...acc, i] : acc, []);
    expect(destIndices.length).toBe(1);
    expect(args[destIndices[0] + 1]).toBe("generic/platform=iOS");
  });

  it("does not add destination with empty devices array", () => {
    const args = buildTestCommand({ scheme: "X", devices: [] });
    expect(args).not.toContain("-destination");
  });

  it("includes test plan", () => {
    const args = buildTestCommand({ scheme: "X", testPlan: "FullTests" });
    expect(args).toContain("-testPlan");
    expect(args).toContain("FullTests");
  });

  it("includes only-testing filters", () => {
    const args = buildTestCommand({ scheme: "X", onlyTesting: ["Tests/ClassA/testOne", "Tests/ClassB/testTwo"] });
    expect(args).toContain("-only-testing:Tests/ClassA/testOne");
    expect(args).toContain("-only-testing:Tests/ClassB/testTwo");
  });

  it("includes skip-testing filters", () => {
    const args = buildTestCommand({ scheme: "X", skipTesting: ["Tests/Slow"] });
    expect(args).toContain("-skip-testing:Tests/Slow");
  });

  it("includes both only-testing and skip-testing", () => {
    const args = buildTestCommand({
      scheme: "X",
      onlyTesting: ["A/B"],
      skipTesting: ["C/D"],
    });
    expect(args).toContain("-only-testing:A/B");
    expect(args).toContain("-skip-testing:C/D");
  });

  it("includes configuration", () => {
    const args = buildTestCommand({ scheme: "X", configuration: "Debug" });
    expect(args).toContain("-configuration");
    expect(args).toContain("Debug");
  });

  it("includes derived data path", () => {
    const args = buildTestCommand({ scheme: "X", derivedDataPath: "/tmp/dd" });
    expect(args).toContain("-derivedDataPath");
    expect(args).toContain("/tmp/dd");
  });

  it("includes result bundle path", () => {
    const args = buildTestCommand({ scheme: "X", resultBundlePath: "/tmp/result.xcresult" });
    expect(args).toContain("-resultBundlePath");
    expect(args).toContain("/tmp/result.xcresult");
  });

  it("enables code coverage", () => {
    const args = buildTestCommand({ scheme: "X", codeCoverage: true });
    expect(args).toContain("-enableCodeCoverage");
    expect(args).toContain("YES");
  });

  it("does not include code coverage when false", () => {
    const args = buildTestCommand({ scheme: "X", codeCoverage: false });
    expect(args).not.toContain("-enableCodeCoverage");
  });

  it("includes xcargs split by whitespace", () => {
    const args = buildTestCommand({ scheme: "X", xcargs: "SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG OTHER_FLAG=1" });
    expect(args).toContain("SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG");
    expect(args).toContain("OTHER_FLAG=1");
  });

  it("handles single xcarg", () => {
    const args = buildTestCommand({ scheme: "X", xcargs: "ENABLE_TESTABILITY=YES" });
    expect(args).toContain("ENABLE_TESTABILITY=YES");
  });

  it("builds empty command with no options", () => {
    const args = buildTestCommand({});
    expect(args[0]).toBe("test");
    expect(args).toHaveLength(1);
  });

  it("builds full command with all options", () => {
    const args = buildTestCommand({
      clean: true,
      workspace: "App.xcworkspace",
      scheme: "AppTests",
      destination: "platform=iOS Simulator,name=iPhone 15",
      testPlan: "FullTests",
      configuration: "Debug",
      derivedDataPath: "/dd",
      resultBundlePath: "/result",
      codeCoverage: true,
      onlyTesting: ["Suite/test1"],
      skipTesting: ["Suite/test2"],
      xcargs: "FLAG=1",
    });

    expect(args[0]).toBe("clean");
    expect(args[1]).toBe("test");
    expect(args).toContain("-workspace");
    expect(args).toContain("-scheme");
    expect(args).toContain("-destination");
    expect(args).toContain("-testPlan");
    expect(args).toContain("-configuration");
    expect(args).toContain("-derivedDataPath");
    expect(args).toContain("-resultBundlePath");
    expect(args).toContain("-enableCodeCoverage");
    expect(args).toContain("-only-testing:Suite/test1");
    expect(args).toContain("-skip-testing:Suite/test2");
    expect(args).toContain("FLAG=1");
  });

  // ── Parallel testing flags ──────────────────────────────────────────────
  it("emits parallel-testing-enabled flag", () => {
    const args = buildTestCommand({ scheme: "X", parallelTesting: true });
    expect(args).toContain("-parallel-testing-enabled");
    expect(args[args.indexOf("-parallel-testing-enabled") + 1]).toBe("YES");
  });

  it("emits parallel worker count", () => {
    const args = buildTestCommand({ scheme: "X", concurrentWorkers: 4 });
    expect(args).toContain("-parallel-testing-worker-count");
    expect(args[args.indexOf("-parallel-testing-worker-count") + 1]).toBe("4");
  });

  it("emits max concurrent simulators", () => {
    const args = buildTestCommand({ scheme: "X", maxConcurrentSimulators: 3 });
    expect(args).toContain("-maximum-concurrent-test-simulator-destinations");
  });

  it("disables concurrent destination testing", () => {
    const args = buildTestCommand({ scheme: "X", disableConcurrentTesting: true });
    expect(args).toContain("-disable-concurrent-destination-testing");
  });

  // ── Sanitizers ──────────────────────────────────────────────────────────
  it("enables address sanitizer", () => {
    const args = buildTestCommand({ scheme: "X", addressSanitizer: true });
    expect(args).toContain("-enableAddressSanitizer");
    expect(args[args.indexOf("-enableAddressSanitizer") + 1]).toBe("YES");
  });

  it("enables thread sanitizer", () => {
    const args = buildTestCommand({ scheme: "X", threadSanitizer: true });
    expect(args).toContain("-enableThreadSanitizer");
  });

  it("enables undefined behavior sanitizer", () => {
    const args = buildTestCommand({
      scheme: "X",
      undefinedBehaviorSanitizer: true,
    });
    expect(args).toContain("-enableUndefinedBehaviorSanitizer");
  });
});

import { simulatorDestination } from "../../src/scan/command.js";

describe("fastlane parity: devices, diagnostics, xcargs", () => {
  it("turns 'Name (version)' into name=…,OS=…", () => {
    expect(simulatorDestination("iPhone 16 (18.2)")).toBe("platform=iOS Simulator,name=iPhone 16,OS=18.2");
    expect(simulatorDestination("iPad Pro 13-inch (M4) (17.5)")).toBe(
      "platform=iOS Simulator,name=iPad Pro 13-inch (M4),OS=17.5",
    );
    expect(simulatorDestination("iPhone 16")).toBe("platform=iOS Simulator,name=iPhone 16");
    expect(simulatorDestination("iPad Pro 13-inch (M4)")).toBe("platform=iOS Simulator,name=iPad Pro 13-inch (M4)");
    const args = buildTestCommand({ scheme: "A", devices: ["iPhone 16 (18.2)"] });
    expect(args).toContain("platform=iOS Simulator,name=iPhone 16,OS=18.2");
  });

  it("adds -collect-test-diagnostics", () => {
    const args = buildTestCommand({ scheme: "A", collectTestDiagnostics: "never" });
    const i = args.indexOf("-collect-test-diagnostics");
    expect(args[i + 1]).toBe("never");
    expect(buildTestCommand({ scheme: "A", collectTestDiagnostics: "on-failure" })).toContain("on-failure");
    expect(buildTestCommand({ scheme: "A" })).not.toContain("-collect-test-diagnostics");
    expect(() =>
      buildTestCommand({ scheme: "A", collectTestDiagnostics: "always" as unknown as "never" }),
    ).toThrow(/Invalid collectTestDiagnostics/);
  });

  it("keeps quoted xcargs together and accepts arrays", () => {
    expect(buildTestCommand({ scheme: "A", xcargs: 'OTHER_SWIFT_FLAGS="$(inherited) -DX"' }).slice(-1)).toEqual([
      "OTHER_SWIFT_FLAGS=$(inherited) -DX",
    ]);
    expect(buildTestCommand({ scheme: "A", xcargs: ["A=b c"] }).slice(-1)).toEqual(["A=b c"]);
  });
});
