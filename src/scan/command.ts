import { splitXcargs } from "../gym/xcargs.js";

export interface TestCommandOptions {
  scheme?: string;
  workspace?: string;
  project?: string;
  destination?: string;
  devices?: string[];
  testPlan?: string;
  onlyTesting?: string[];
  skipTesting?: string[];
  configuration?: string;
  derivedDataPath?: string;
  resultBundlePath?: string;
  codeCoverage?: boolean;
  /** Extra xcodebuild args: a shell-style string (quotes respected) or an already split array. */
  xcargs?: string | string[];
  clean?: boolean;
  /**
   * `-collect-test-diagnostics`: whether verbose, long-running diagnostics
   * (sysdiagnoses, log archives) are collected. Unset uses the test plan's value.
   */
  collectTestDiagnostics?: CollectTestDiagnostics;
  // ── Parallel testing (Fastlane scan parity) ──────────────────────────────
  /** Enable `-parallel-testing-enabled YES`. */
  parallelTesting?: boolean;
  /** Sets `-parallel-testing-worker-count`. */
  concurrentWorkers?: number;
  /** Sets `-maximum-concurrent-test-simulator-destinations`. */
  maxConcurrentSimulators?: number;
  /** Explicitly disable concurrent destinations (`-disable-concurrent-destination-testing`). */
  disableConcurrentTesting?: boolean;
  // ── Sanitizers ───────────────────────────────────────────────────────────
  addressSanitizer?: boolean;
  threadSanitizer?: boolean;
  undefinedBehaviorSanitizer?: boolean;
}

export type CollectTestDiagnostics = "on-failure" | "never";

/**
 * The `-destination` for a simulator given by name, or by "Name (version)"
 * (e.g. "iPhone 16 (18.2)" → `platform=iOS Simulator,name=iPhone 16,OS=18.2`),
 * so one simulator is picked when several share a name.
 */
export function simulatorDestination(device: string): string {
  const match = /^(.*\S)\s*\(([\d.]+)\)\s*$/.exec(device.trim());
  if (match) {
    return `platform=iOS Simulator,name=${match[1]},OS=${match[2]}`;
  }
  return `platform=iOS Simulator,name=${device.trim()}`;
}

export function buildTestCommand(options: TestCommandOptions): string[] {
  const args: string[] = [];

  if (options.clean) args.push("clean");
  args.push("test");

  if (options.workspace) args.push("-workspace", options.workspace);
  else if (options.project) args.push("-project", options.project);

  if (options.scheme) args.push("-scheme", options.scheme);

  // Destination
  if (options.destination) {
    args.push("-destination", options.destination);
  } else if (options.devices && options.devices.length > 0) {
    for (const device of options.devices) {
      args.push("-destination", simulatorDestination(device));
    }
  }

  if (options.testPlan) args.push("-testPlan", options.testPlan);
  if (options.configuration) args.push("-configuration", options.configuration);
  if (options.derivedDataPath) args.push("-derivedDataPath", options.derivedDataPath);
  if (options.resultBundlePath) args.push("-resultBundlePath", options.resultBundlePath);

  if (options.codeCoverage) args.push("-enableCodeCoverage", "YES");

  if (options.onlyTesting) {
    for (const test of options.onlyTesting) {
      args.push("-only-testing:" + test);
    }
  }
  if (options.skipTesting) {
    for (const test of options.skipTesting) {
      args.push("-skip-testing:" + test);
    }
  }

  // Parallel testing flags (xcodebuild native, not xcargs)
  if (options.parallelTesting !== undefined) {
    args.push("-parallel-testing-enabled", options.parallelTesting ? "YES" : "NO");
  }
  if (options.concurrentWorkers !== undefined) {
    args.push("-parallel-testing-worker-count", String(options.concurrentWorkers));
  }
  if (options.maxConcurrentSimulators !== undefined) {
    args.push(
      "-maximum-concurrent-test-simulator-destinations",
      String(options.maxConcurrentSimulators)
    );
  }
  if (options.disableConcurrentTesting) {
    args.push("-disable-concurrent-destination-testing");
  }

  // Runtime sanitizers
  if (options.addressSanitizer !== undefined) {
    args.push("-enableAddressSanitizer", options.addressSanitizer ? "YES" : "NO");
  }
  if (options.threadSanitizer !== undefined) {
    args.push("-enableThreadSanitizer", options.threadSanitizer ? "YES" : "NO");
  }
  if (options.undefinedBehaviorSanitizer !== undefined) {
    args.push(
      "-enableUndefinedBehaviorSanitizer",
      options.undefinedBehaviorSanitizer ? "YES" : "NO"
    );
  }

  if (options.collectTestDiagnostics !== undefined) {
    if (options.collectTestDiagnostics !== "on-failure" && options.collectTestDiagnostics !== "never") {
      throw new Error(
        `Invalid collectTestDiagnostics '${String(options.collectTestDiagnostics)}', must be on-failure or never`,
      );
    }
    args.push("-collect-test-diagnostics", options.collectTestDiagnostics);
  }

  args.push(...splitXcargs(options.xcargs));

  return args;
}
