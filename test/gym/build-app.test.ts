import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("../../src/xcode/platform.js", () => ({ requireMacOS: () => {}, isMacOS: () => true }));
vi.mock("../../src/gym/detect.js", () => ({
  detectValues: async (o: { scheme: string }) => ({
    workspace: "App.xcworkspace",
    project: undefined,
    scheme: o.scheme,
    configuration: "Release",
  }),
}));

import { buildApp, compressDsyms } from "../../src/gym/index.js";

type Spawned = { cmd: string; args: string[]; opts: { cwd?: string } };

function fakeProc(code: number, out = "") {
  const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  setTimeout(() => {
    if (out) proc.stdout.emit("data", Buffer.from(out));
    proc.emit("close", code);
  }, 2);
  return proc;
}

describe("gym buildApp", () => {
  let dir: string;
  let calls: Spawned[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gym-"));
    calls = [];
    spawnMock.mockReset();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function handle(exit: (c: Spawned) => number) {
    spawnMock.mockImplementation((cmd: string, args: string[], opts: { cwd?: string }) => {
      const c = { cmd, args, opts };
      calls.push(c);
      return fakeProc(exit(c), cmd === "zip" ? "zip error: disk full" : "");
    });
  }

  it("zips *.dSYM folders with zip -r and returns buildTime", async () => {
    const archivePath = join(dir, "App.xcarchive");
    mkdirSync(join(archivePath, "dSYMs", "App.app.dSYM"), { recursive: true });
    mkdirSync(join(archivePath, "dSYMs", "Ext.appex.dSYM"), { recursive: true });
    writeFileSync(join(archivePath, "dSYMs", "notes.txt"), "x");
    handle(() => 0);
    const res = await buildApp({ scheme: "App", outputDirectory: dir, archivePath, onWarning: () => {} });
    expect(res.success).toBe(true);
    const zip = calls.find((c) => c.cmd === "zip")!;
    expect(zip.args).toEqual(["-r", "-q", join(dir, "App.app.dSYM.zip"), "App.app.dSYM", "Ext.appex.dSYM"]);
    expect(zip.opts.cwd).toBe(join(archivePath, "dSYMs"));
    expect(res.dsymPath).toBe(join(dir, "App.app.dSYM.zip"));
    expect(typeof res.buildTime).toBe("number");
    expect(res.buildTime).toBeGreaterThanOrEqual(0);
  });

  it("fails when zip fails instead of reporting no dSYMs", async () => {
    const archivePath = join(dir, "App.xcarchive");
    mkdirSync(join(archivePath, "dSYMs", "App.app.dSYM"), { recursive: true });
    handle((c) => (c.cmd === "zip" ? 12 : 0));
    await expect(buildApp({ scheme: "App", outputDirectory: dir, archivePath, onWarning: () => {} })).rejects.toThrow(
      /Could not compress the dSYM\(s\).*zip exit code 12/s,
    );
  });

  it("returns no dSYM when the archive has no dSYMs folder", async () => {
    handle(() => 0);
    const res = await buildApp({ scheme: "App", outputDirectory: dir, archivePath: join(dir, "none.xcarchive"), onWarning: () => {} });
    expect(res.dsymPath).toBeNull();
    expect(calls.some((c) => c.cmd === "zip")).toBe(false);
  });

  it("times the archive step even when it fails", async () => {
    handle((c) => (c.args[0] === "archive" ? 65 : 0));
    const res = await buildApp({ scheme: "App", outputDirectory: dir, onWarning: () => {} });
    expect(res.success).toBe(false);
    expect(res.exitCode).toBe(65);
    expect(res.buildTime).not.toBeNull();
  });

  it("defaults to app-store-connect and warns on deprecated names", async () => {
    handle(() => 0);
    const warnings: string[] = [];
    await buildApp({ scheme: "App", outputDirectory: dir, onWarning: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
    await buildApp({ scheme: "App", outputDirectory: dir, exportMethod: "ad-hoc", onWarning: (m) => warnings.push(m) });
    expect(warnings).toEqual(["The export method 'ad-hoc' is deprecated since Xcode 16, use 'release-testing' instead"]);
  });

  it("passes quoted xcargs as single arguments", async () => {
    handle(() => 0);
    await buildApp({
      scheme: "App",
      outputDirectory: dir,
      clean: true,
      xcargs: 'OTHER_SWIFT_FLAGS="$(inherited) -DX" -quiet',
      onWarning: () => {},
    });
    const xcode = calls.filter((c) => c.cmd === "xcodebuild");
    expect(xcode).toHaveLength(3);
    for (const c of xcode) {
      expect(c.args.slice(-2)).toEqual(["OTHER_SWIFT_FLAGS=$(inherited) -DX", "-quiet"]);
    }
  });
});

describe("compressDsyms", () => {
  it("returns null when no .dSYM folders exist", async () => {
    const d = mkdtempSync(join(tmpdir(), "dsym-"));
    try {
      expect(await compressDsyms(d, join(d, "out.zip"))).toBeNull();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
