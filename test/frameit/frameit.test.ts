import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock }));

import {
  frameScreenshots,
  compositeArgs,
  isNonScreenshotAssetPath,
  unsupportedSizesSummary,
  DEVICE_FRAMES,
} from "../../src/frameit/index.js";

describe("compositeArgs", () => {
  it("writes PNGs without date/time chunks, before the output path", () => {
    const device = DEVICE_FRAMES.find((d) => d.id === "iphone-17")!;
    const args = compositeArgs("in.png", device, "out.png", {});
    const tail = args.slice(-9);
    expect(tail).toEqual([
      "+set", "date:create", "+set", "date:modify", "+set", "date:timestamp",
      "-define", "png:exclude-chunks=date,time", "out.png",
    ]);
  });
});

describe("isNonScreenshotAssetPath", () => {
  it("skips xcassets and supply store images", () => {
    expect(isNonScreenshotAssetPath("/a/Assets.xcassets/AppIcon.appiconset/icon.png")).toBe(true);
    expect(isNonScreenshotAssetPath("/m/en-US/images/featureGraphic.png")).toBe(true);
    expect(isNonScreenshotAssetPath("/m/de-DE/images/icon.png")).toBe(true);
    expect(isNonScreenshotAssetPath("/m/en-US/images/tvBanner.png")).toBe(true);
  });
  it("keeps screenshots", () => {
    expect(isNonScreenshotAssetPath("/m/en-US/images/phoneScreenshots/1.png")).toBe(false);
    expect(isNonScreenshotAssetPath("/shots/en-US/icon.png")).toBe(false);
    expect(isNonScreenshotAssetPath("/shots/iPhone 17-home.png")).toBe(false);
  });
});

describe("unsupportedSizesSummary", () => {
  it("summarizes once, singular and plural", () => {
    expect(unsupportedSizesSummary([], false)).toBeNull();
    expect(unsupportedSizesSummary(["/a.png"], false)).toBe(
      "Skipped 1 image with unsupported screen size; run with verbose to list its path",
    );
    expect(unsupportedSizesSummary(["/b.png", "/a.png"], true)).toBe(
      "Skipped 2 images with unsupported screen sizes:\n  /a.png\n  /b.png",
    );
  });
});

describe("frameScreenshots", () => {
  let dir: string;
  beforeEach(() => {
    execFileMock.mockReset();
    dir = mkdtempSync(join(tmpdir(), "frameit-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup(names: string[]) {
    for (const n of names) writeFileSync(join(dir, n), "x");
  }

  it("frames concurrently up to concurrentWorkers and summarizes unsupported sizes", async () => {
    setup(["iPhone 17-1.png", "iPhone 17-2.png", "iPhone 17-3.png", "iPhone 17-4.png", "weird.png", "other.png"]);
    let running = 0;
    let peak = 0;
    execFileMock.mockImplementation((cmd: string, _args: string[], cb: (e: Error | null, r?: unknown) => void) => {
      if (cmd === "identify") return cb(null, { stdout: "10x10", stderr: "" });
      running++;
      peak = Math.max(peak, running);
      setTimeout(() => {
        running--;
        cb(null, { stdout: "", stderr: "" });
      }, 10);
    });
    const warnings: string[] = [];
    const res = await frameScreenshots({ screenshotsPath: dir, concurrentWorkers: 2, onWarning: (m) => warnings.push(m) });
    expect(res.framed).toHaveLength(4);
    expect(peak).toBe(2);
    expect(res.unsupported.map((p) => p.slice(dir.length + 1))).toEqual(["other.png", "weird.png"]);
    expect(warnings.filter((w) => w.startsWith("Skipped"))).toEqual([
      "Skipped 2 images with unsupported screen sizes; run with verbose to list their paths",
    ]);
  });

  it("frames one at a time by default and reports convert errors", async () => {
    setup(["iPhone 17-1.png", "iPhone 17-2.png"]);
    let running = 0;
    let peak = 0;
    execFileMock.mockImplementation((_cmd: string, _args: string[], cb: (e: Error | null, r?: unknown) => void) => {
      running++;
      peak = Math.max(peak, running);
      setTimeout(() => {
        running--;
        cb(new Error("convert: not found"));
      }, 5);
    });
    const res = await frameScreenshots({ screenshotsPath: dir, onWarning: () => {} });
    expect(peak).toBe(1);
    expect(res.errors).toHaveLength(2);
    expect(res.framed).toHaveLength(0);
  });

  it("skips supply store images in <locale>/images", async () => {
    const images = join(dir, "en-US", "images");
    mkdirSync(images, { recursive: true });
    writeFileSync(join(images, "featureGraphic.png"), "x");
    writeFileSync(join(images, "icon.png"), "x");
    execFileMock.mockImplementation((_c: string, _a: string[], cb: (e: Error | null, r?: unknown) => void) =>
      cb(null, { stdout: "1x1", stderr: "" }),
    );
    const warnings: string[] = [];
    const res = await frameScreenshots({ screenshotsPath: images, onWarning: (m) => warnings.push(m) });
    expect(res.unsupported).toEqual([]);
    expect(execFileMock).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);
  });

  it("rejects concurrentWorkers below 1", async () => {
    await expect(frameScreenshots({ screenshotsPath: dir, concurrentWorkers: 0 })).rejects.toThrow(
      "concurrentWorkers must be at least 1",
    );
  });
});
