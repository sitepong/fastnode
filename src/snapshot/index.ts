import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, readdirSync, copyFileSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { requireMacOS } from "../xcode/platform.js";
import {
  findDevice,
  bootSimulator,
  shutdownAll,
  localizeSimulator,
  overrideStatusBar,
  eraseSimulator,
} from "./simulator.js";
import type { SimDevice } from "./simulator.js";
import { splitXcargs } from "../gym/xcargs.js";

const execFileAsync = promisify(execFile);

// ── Re-export simulator utilities ──────────────────────────────────────────

export {
  listSimulators,
  findDevice,
  bootSimulator,
  shutdownAll,
  eraseSimulator,
  localizeSimulator,
  setInterfaceStyle,
  overrideStatusBar,
} from "./simulator.js";

export type { SimDevice } from "./simulator.js";

// ── Types ──────────────────────────────────────────────────────────────────

export interface SnapshotOptions {
  scheme?: string;
  workspace?: string;
  project?: string;
  devices: string[];
  languages: string[];
  outputDirectory?: string;
  clearPreviousScreenshots?: boolean;
  launchArguments?: string[];
  concurrent?: boolean;
  numberOfRetries?: number;
  darkMode?: boolean;
  overrideStatusBar?: boolean;
  eraseSimulatorBeforeRun?: boolean;
  derivedDataPath?: string;
  testPlan?: string;
  configuration?: string;
  /** Extra xcodebuild args: a shell-style string (quotes respected) or an already split array. */
  xcargs?: string | string[];
  /** Run the simulator under Rosetta 2 on Apple Silicon (`ARCHS=x86_64`). */
  runRosettaSimulator?: boolean;
  onOutput?: (chunk: string) => void;
}

export interface ScreenshotResult {
  success: boolean;
  screenshots: Record<string, Record<string, string[]>>;
  failedDevices: string[];
}

// ── Main Entry Point ───────────────────────────────────────────────────────

/**
 * Capture screenshots across a device x language matrix.
 *
 * Mirrors Fastlane snapshot's runner:
 *  1. Validate macOS
 *  2. Build device x language matrix
 *  3. For each combination: boot sim, set locale, run xcodebuild test, collect screenshots
 *  4. Return aggregated ScreenshotResult
 */
export async function captureScreenshots(
  options: SnapshotOptions,
): Promise<ScreenshotResult> {
  requireMacOS("Screenshot capture");

  // Validate required options
  if (!options.scheme && !options.workspace && !options.project) {
    throw new Error(
      "At least one of scheme, workspace, or project must be specified",
    );
  }
  if (options.devices.length === 0) {
    throw new Error("At least one device must be specified");
  }
  if (options.languages.length === 0) {
    throw new Error("At least one language must be specified");
  }

  const outputDir = options.outputDirectory ?? join(process.cwd(), "screenshots");
  const retries = options.numberOfRetries ?? 1;

  // Clear previous screenshots if requested
  if (options.clearPreviousScreenshots && existsSync(outputDir)) {
    const { rm } = await import("node:fs/promises");
    await rm(outputDir, { recursive: true, force: true });
  }

  mkdirSync(outputDir, { recursive: true });

  const screenshots: Record<string, Record<string, string[]>> = {};
  const failedDevices: string[] = [];

  // Build the device x language matrix
  const matrix = buildMatrix(options.devices, options.languages);

  if (options.concurrent) {
    // Run all combinations in parallel
    const results = await Promise.allSettled(
      matrix.map((entry) =>
        runSingleCombination(entry, options, outputDir, retries),
      ),
    );

    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      const entry = matrix[i];
      if (result.status === "fulfilled") {
        mergeScreenshots(screenshots, result.value);
      } else {
        const key = entry.device + " / " + entry.language;
        failedDevices.push(key);
      }
    }
  } else {
    // Run sequentially
    for (const entry of matrix) {
      try {
        const result = await runSingleCombination(
          entry,
          options,
          outputDir,
          retries,
        );
        mergeScreenshots(screenshots, result);
      } catch {
        const key = entry.device + " / " + entry.language;
        failedDevices.push(key);
      }
    }
  }

  return {
    success: failedDevices.length === 0,
    screenshots,
    failedDevices,
  };
}

// ── Internal: Matrix Construction ──────────────────────────────────────────

interface MatrixEntry {
  device: string;
  language: string;
}

function buildMatrix(devices: string[], languages: string[]): MatrixEntry[] {
  const entries: MatrixEntry[] = [];
  for (const device of devices) {
    for (const language of languages) {
      entries.push({ device, language });
    }
  }
  return entries;
}

// ── Internal: Single Combination Runner ────────────────────────────────────

async function runSingleCombination(
  entry: MatrixEntry,
  options: SnapshotOptions,
  outputDir: string,
  retries: number,
): Promise<Record<string, Record<string, string[]>>> {
  const { device: deviceName, language } = entry;

  // Find the simulator device
  const simDevice = await findDevice(deviceName);
  if (!simDevice) {
    throw new Error("Simulator device not found: " + deviceName);
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await runOnSimulator(simDevice, language, options, outputDir);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      options.onOutput?.(
        "Attempt " + (attempt + 1) + " failed for " + deviceName + " / " + language + ": " + lastError.message + "\n",
      );
    }
  }

  throw lastError ?? new Error("All retries exhausted");
}

async function runOnSimulator(
  simDevice: SimDevice,
  language: string,
  options: SnapshotOptions,
  outputDir: string,
): Promise<Record<string, Record<string, string[]>>> {
  const udid = simDevice.udid;
  const deviceName = simDevice.name;

  // Erase simulator if requested
  if (options.eraseSimulatorBeforeRun) {
    await eraseSimulator(udid);
  }

  // Shut down, localize, then boot
  try {
    await execFileAsync("xcrun", ["simctl", "shutdown", udid]);
  } catch {
    // May already be shutdown
  }

  await localizeSimulator(udid, language);
  await bootSimulator(udid);

  // Override status bar for clean screenshots
  if (options.overrideStatusBar !== false) {
    try {
      await overrideStatusBar(udid);
    } catch {
      // Status bar override may fail on older simulators
    }
  }

  // Set dark mode if requested
  if (options.darkMode) {
    try {
      const { setInterfaceStyle } = await import("./simulator.js");
      await setInterfaceStyle(udid, "dark");
    } catch {
      // Dark mode may not be available
    }
  }

  // Determine the derived data path (used to find screenshots)
  const derivedDataPath =
    options.derivedDataPath ??
    join(outputDir, ".derived-data", deviceName + "-" + language);
  mkdirSync(derivedDataPath, { recursive: true });

  // Run xcodebuild test
  const exitCode = await runXcodebuildTest(
    udid,
    derivedDataPath,
    options,
  );

  if (exitCode !== 0 && exitCode !== 65) {
    // Exit code 65 = test failures but screenshots may still exist
    throw new Error(
      "xcodebuild test failed with exit code " + exitCode,
    );
  }

  // Collect screenshots from derived data and the simulator's data dir
  const deviceOutputDir = join(outputDir, deviceName, language);
  mkdirSync(deviceOutputDir, { recursive: true });

  const collectedPaths = collectScreenshots(derivedDataPath, deviceOutputDir);

  // Also collect from the simulator's screenshot directory
  const simScreenshotDir = getSimulatorScreenshotDir(udid);
  if (existsSync(simScreenshotDir)) {
    const simPaths = collectScreenshots(simScreenshotDir, deviceOutputDir);
    collectedPaths.push(...simPaths);
  }

  const result: Record<string, Record<string, string[]>> = {};
  if (!result[deviceName]) result[deviceName] = {};
  result[deviceName][language] = collectedPaths;

  return result;
}

// ── Internal: xcodebuild test ──────────────────────────────────────────────

function runXcodebuildTest(
  udid: string,
  derivedDataPath: string,
  options: SnapshotOptions,
): Promise<number> {
  return new Promise((resolve) => {
    const args = buildXcodebuildArgs(udid, derivedDataPath, options);

    const proc = spawn("xcodebuild", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";

    proc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      options.onOutput?.(text);
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      options.onOutput?.(text);
    });

    proc.on("close", (code) => {
      resolve(code ?? 1);
    });

    proc.on("error", () => {
      resolve(1);
    });
  });
}

export function buildXcodebuildArgs(
  udid: string,
  derivedDataPath: string,
  options: SnapshotOptions,
): string[] {
  const args: string[] = [];

  if (options.workspace) {
    args.push("-workspace", options.workspace);
  } else if (options.project) {
    args.push("-project", options.project);
  }

  if (options.scheme) {
    args.push("-scheme", options.scheme);
  }

  if (options.configuration) {
    args.push("-configuration", options.configuration);
  }

  args.push(
    "-destination",
    "platform=iOS Simulator,id=" + udid,
    "-derivedDataPath",
    derivedDataPath,
    "test",
  );

  if (options.testPlan) {
    args.push("-testPlan", options.testPlan);
  }

  // Append launch arguments as build settings
  if (options.launchArguments && options.launchArguments.length > 0) {
    const launchArgsStr = options.launchArguments
      .map((a) => "'" + a + "'")
      .join(" ");
    args.push("SNAPSHOT_LAUNCH_ARGUMENTS=" + launchArgsStr);
  }

  // Explicitly run the simulator in Rosetta (needed for Xcode 14.3 and up)
  if (options.runRosettaSimulator) {
    args.push("ARCHS=x86_64");
  }

  args.push(...splitXcargs(options.xcargs));

  return args;
}

// ── Internal: Screenshot Collection ────────────────────────────────────────

function collectScreenshots(
  sourceDir: string,
  destDir: string,
): string[] {
  const collected: string[] = [];

  if (!existsSync(sourceDir)) return collected;

  const screenshotExtensions = new Set([".png", ".jpg", ".jpeg"]);

  function walk(dir: string): void {
    let entries: string[];
    try {
      entries = readdirSync(dir, { withFileTypes: true }).map((e) => {
        if (e.isDirectory()) {
          walk(join(dir, e.name));
          return "";
        }
        return e.name;
      }).filter(Boolean);
    } catch {
      return;
    }

    for (const name of entries) {
      const ext = extname(name).toLowerCase();
      if (screenshotExtensions.has(ext)) {
        const srcPath = join(dir, name);
        const destPath = join(destDir, basename(name));
        try {
          copyFileSync(srcPath, destPath);
          collected.push(destPath);
        } catch {
          // Skip files we can't copy
        }
      }
    }
  }

  walk(sourceDir);
  return collected;
}

function getSimulatorScreenshotDir(udid: string): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "/tmp";
  return join(
    home,
    "Library",
    "Developer",
    "CoreSimulator",
    "Devices",
    udid,
    "data",
    "tmp",
    "Screenshots",
  );
}

// ── Internal: Merge screenshot results ─────────────────────────────────────

function mergeScreenshots(
  target: Record<string, Record<string, string[]>>,
  source: Record<string, Record<string, string[]>>,
): void {
  for (const [device, languages] of Object.entries(source)) {
    if (!target[device]) target[device] = {};
    for (const [lang, paths] of Object.entries(languages)) {
      if (!target[device][lang]) target[device][lang] = [];
      target[device][lang].push(...paths);
    }
  }
}
