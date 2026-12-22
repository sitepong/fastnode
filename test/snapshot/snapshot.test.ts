import { describe, it, expect, vi, beforeEach } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: execFileMock, spawn: vi.fn() }));
vi.mock("../../src/xcode/platform.js", () => ({ requireMacOS: () => {}, isMacOS: () => true }));

import { bootSimulator } from "../../src/snapshot/simulator.js";
import { buildXcodebuildArgs } from "../../src/snapshot/index.js";

const UDID = "AAAA-1111";
function devicesJson(state: string) {
  return JSON.stringify({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
        { udid: UDID, name: "iPhone 16", state, isAvailable: true, deviceTypeIdentifier: "x" },
      ],
    },
  });
}

describe("bootSimulator", () => {
  beforeEach(() => {
    execFileMock.mockReset();
  });

  function respond(state: string, bootstatus: (cb: (e: unknown, r?: unknown) => void) => void) {
    const calls: string[][] = [];
    execFileMock.mockImplementation((_cmd: string, args: string[], ...rest: unknown[]) => {
      calls.push(args);
      const cb = rest[rest.length - 1] as (e: unknown, r?: unknown) => void;
      if (args[1] === "list") return cb(null, { stdout: devicesJson(state), stderr: "" });
      if (args[1] === "bootstatus") return bootstatus(cb);
      cb(null, { stdout: "", stderr: "" });
    });
    return calls;
  }

  it("boots headlessly and waits with simctl bootstatus -b", async () => {
    const calls = respond("Shutdown", (cb) => cb(null, { stdout: "Device booted", stderr: "" }));
    await bootSimulator(UDID);
    expect(calls).toContainEqual(["simctl", "bootstatus", UDID, "-b"]);
    expect(calls.some((c) => c[1] === "boot")).toBe(false);
  });

  it("throws with simctl's output when the boot fails", async () => {
    respond("Shutdown", (cb) =>
      cb(Object.assign(new Error("Command failed"), { stdout: "", stderr: "Unable to boot device in current state" })),
    );
    await expect(bootSimulator(UDID)).rejects.toThrow(
      `Unable to boot iPhone 16 (${UDID}): Unable to boot device in current state`,
    );
  });

  it("does nothing when already booted", async () => {
    const calls = respond("Booted", () => {
      throw new Error("should not run");
    });
    await bootSimulator(UDID);
    expect(calls.every((c) => c[1] === "list")).toBe(true);
  });
});

describe("snapshot buildXcodebuildArgs", () => {
  const base = { devices: ["iPhone 16"], languages: ["en-US"], scheme: "App" };

  it("adds ARCHS=x86_64 with runRosettaSimulator", () => {
    expect(buildXcodebuildArgs(UDID, "/dd", { ...base, runRosettaSimulator: true })).toContain("ARCHS=x86_64");
    expect(buildXcodebuildArgs(UDID, "/dd", base)).not.toContain("ARCHS=x86_64");
  });

  it("keeps quoted xcargs together", () => {
    const args = buildXcodebuildArgs(UDID, "/dd", { ...base, xcargs: 'OTHER_SWIFT_FLAGS="$(inherited) -DX"' });
    expect(args[args.length - 1]).toBe("OTHER_SWIFT_FLAGS=$(inherited) -DX");
  });
});
