import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, stat } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { join, extname, basename, dirname, resolve, sep } from "node:path";
import { detectDeviceFromDimensions, detectDeviceFromFilename, type DeviceFrame } from "./devices.js";

export { DEVICE_FRAMES, detectDeviceFromDimensions, detectDeviceFromFilename } from "./devices.js";
export type { DeviceFrame } from "./devices.js";

const execFileAsync = promisify(execFile);

export interface FrameitOptions {
  screenshotsPath: string;
  outputPath?: string;
  forceDeviceType?: string;
  useDeviceOuterShadow?: boolean;
  whiteBackground?: boolean;
  /** How many screenshots to frame at the same time (default 1). */
  concurrentWorkers?: number;
  /** Receives warnings and the unsupported-size summary. Defaults to console.warn. */
  onWarning?: (message: string) => void;
  /** List each unsupported screenshot's path in the summary. */
  verbose?: boolean;
}

export interface FrameitResult {
  /** Paths of the framed PNGs written. */
  framed: string[];
  /** Screenshots whose size matched no device. */
  unsupported: string[];
  /** Screenshots that failed to frame, with the error. */
  errors: Array<{ path: string; error: string }>;
}

/** Play Store images supply keeps directly in `<locale>/images`; never screenshots. */
export const ANDROID_STORE_IMAGE_NAMES = ["featureGraphic", "icon", "promoGraphic", "tvBanner"] as const;

const LOCALE_RE = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/i;

/**
 * Whether a path is an asset that is never a screenshot: anything inside an
 * `.xcassets` catalog, or a Play Store image (featureGraphic, icon,
 * promoGraphic, tvBanner) directly in supply's `<locale>/images` folder.
 */
export function isNonScreenshotAssetPath(path: string): boolean {
  const full = resolve(path);
  if (full.split(sep).some((c) => c.endsWith(".xcassets"))) return true;

  const name = basename(full, extname(full));
  if (!(ANDROID_STORE_IMAGE_NAMES as readonly string[]).includes(name)) return false;
  const parent = dirname(full);
  if (basename(parent) !== "images") return false;
  return LOCALE_RE.test(basename(dirname(parent)));
}

/** Run `worker` over `items` with at most `limit` running at once. */
async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(runners);
}

function cpuCount(): number {
  try {
    return availableParallelism();
  } catch {
    return cpus().length || 1;
  }
}

export async function frameScreenshots(options: FrameitOptions): Promise<FrameitResult> {
  const inputDir = options.screenshotsPath;
  const outputDir = options.outputPath ?? inputDir;
  const warn = options.onWarning ?? ((m: string) => console.warn(m));

  const requestedWorkers = options.concurrentWorkers ?? 1;
  if (!Number.isInteger(requestedWorkers) || requestedWorkers < 1) {
    throw new Error("concurrentWorkers must be at least 1");
  }
  const cpusAvailable = cpuCount();
  if (requestedWorkers > cpusAvailable) {
    warn(
      `concurrentWorkers is ${requestedWorkers}, but there are ${cpusAvailable} CPUs: more workers than CPUs don't frame faster, and each one uses several hundred MB of memory`,
    );
  }

  const entries = await readdir(inputDir);
  const imageFiles = entries.filter((f) =>
    [".png", ".jpg", ".jpeg"].includes(extname(f).toLowerCase()) &&
    !f.includes("_framed") &&
    !isNonScreenshotAssetPath(join(inputDir, f))
  );

  const result: FrameitResult = { framed: [], unsupported: [], errors: [] };

  await runPool(imageFiles, requestedWorkers, async (file) => {
    const filePath = join(inputDir, file);
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) return;

    // Detect device from filename or dimensions
    let device = detectDeviceFromFilename(file);
    if (!device) {
      const dims = await getImageDimensions(filePath);
      if (dims) {
        device = detectDeviceFromDimensions(dims.width, dims.height);
      }
    }

    if (!device) {
      result.unsupported.push(filePath);
      return;
    }

    // Frame the screenshot using ImageMagick
    const outputFile = join(
      outputDir,
      basename(file, extname(file)) + "_framed.png"
    );

    try {
      await compositeScreenshot(filePath, device, outputFile, options);
      result.framed.push(outputFile);
    } catch (err) {
      result.errors.push({ path: filePath, error: err instanceof Error ? err.message : String(err) });
    }
  });

  result.framed.sort();
  result.unsupported.sort();
  result.errors.sort((a, b) => a.path.localeCompare(b.path));

  const summary = unsupportedSizesSummary(result.unsupported, options.verbose ?? false);
  if (summary) warn(summary);

  return result;
}

/** One summary line for screenshots of unsupported sizes (paths listed when verbose). */
export function unsupportedSizesSummary(paths: string[], verbose: boolean): string | null {
  const count = paths.length;
  if (count === 0) return null;
  const image = count === 1 ? "image" : "images";
  const size = count === 1 ? "size" : "sizes";
  if (verbose) {
    return `Skipped ${count} ${image} with unsupported screen ${size}:\n` +
      [...paths].sort().map((p) => "  " + p).join("\n");
  }
  const their = count === 1 ? "its path" : "their paths";
  return `Skipped ${count} ${image} with unsupported screen ${size}; run with verbose to list ${their}`;
}

async function getImageDimensions(
  filePath: string
): Promise<{ width: number; height: number } | null> {
  try {
    const { stdout } = await execFileAsync("identify", ["-format", "%wx%h", filePath]);
    const [w, h] = String(stdout).trim().split("x").map(Number);
    if (w && h) return { width: w, height: h };
  } catch {
    // ImageMagick not available
  }
  return null;
}

/**
 * Without the date and time chunks, framing the same screenshot again writes
 * the same file. ImageMagick 6 writes the date properties despite the define
 * unless they are removed first.
 */
export const PNG_WITHOUT_DATES = [
  "+set", "date:create",
  "+set", "date:modify",
  "+set", "date:timestamp",
  "-define", "png:exclude-chunks=date,time",
] as const;

export function compositeArgs(
  screenshotPath: string,
  device: DeviceFrame,
  outputPath: string,
  options: Pick<FrameitOptions, "whiteBackground">,
): string[] {
  // Create a canvas of the device frame size, composite the screenshot at the offset
  const bgColor = options.whiteBackground ? "white" : "none";
  return [
    "-size", `${device.width}x${device.height}`,
    `xc:${bgColor}`,
    screenshotPath,
    "-geometry", `${device.screenWidth}x${device.screenHeight}+${device.screenOffsetX}+${device.screenOffsetY}`,
    "-composite",
    ...PNG_WITHOUT_DATES,
    outputPath,
  ];
}

async function compositeScreenshot(
  screenshotPath: string,
  device: DeviceFrame,
  outputPath: string,
  options: FrameitOptions
): Promise<void> {
  await execFileAsync("convert", compositeArgs(screenshotPath, device, outputPath, options));
}
