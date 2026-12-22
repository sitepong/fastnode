import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

vi.mock("node:util", () => ({
  promisify: (fn: any) => fn,
}));

vi.mock("../../src/xcode/platform.js", () => ({
  requireMacOS: vi.fn(),
}));

import { execFile } from "node:child_process";
import { SimulatorManager } from "../../src/core/simulator.js";

const mockExecFile = vi.mocked(execFile);

describe("SimulatorManager", () => {
  let manager: SimulatorManager;

  beforeEach(() => {
    vi.clearAllMocks();
    manager = new SimulatorManager();
  });

  describe("list", () => {
    it("parses simctl list output correctly", async () => {
      mockExecFile.mockResolvedValue({
        stdout: JSON.stringify({
          devices: {
            "com.apple.CoreSimulator.SimRuntime.iOS-17-2": [
              {
                udid: "AAA-BBB",
                name: "iPhone 15 Pro",
                deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-15-Pro",
                state: "Booted",
                isAvailable: true,
              },
              {
                udid: "CCC-DDD",
                name: "iPhone 15",
                deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
                state: "Shutdown",
                isAvailable: true,
              },
              {
                udid: "EEE-FFF",
                name: "Unavailable Device",
                state: "Shutdown",
                isAvailable: false,
              },
            ],
            "com.apple.CoreSimulator.SimRuntime.iOS-16-4": [
              {
                udid: "GGG-HHH",
                name: "iPhone 14",
                deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-14",
                state: "Shutdown",
                isAvailable: true,
              },
            ],
          },
        }),
        stderr: "",
      } as any);

      const sims = await manager.list();

      expect(sims).toHaveLength(3); // Unavailable excluded
      expect(sims[0]).toEqual({
        udid: "AAA-BBB",
        name: "iPhone 15 Pro",
        deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-15-Pro",
        runtime: "com.apple.CoreSimulator.SimRuntime.iOS-17-2",
        state: "Booted",
      });
      expect(sims[1].state).toBe("Shutdown");
      expect(sims[2].runtime).toContain("iOS-16-4");
    });

    it("returns empty array when no devices", async () => {
      mockExecFile.mockResolvedValue({
        stdout: JSON.stringify({ devices: {} }),
        stderr: "",
      } as any);

      const sims = await manager.list();
      expect(sims).toEqual([]);
    });

    it("handles missing deviceTypeIdentifier", async () => {
      mockExecFile.mockResolvedValue({
        stdout: JSON.stringify({
          devices: {
            "runtime": [
              {
                udid: "X",
                name: "Test",
                state: "Shutdown",
                isAvailable: true,
              },
            ],
          },
        }),
        stderr: "",
      } as any);

      const sims = await manager.list();
      expect(sims[0].deviceType).toBe("");
    });

    it("maps non-Booted states to Shutdown", async () => {
      mockExecFile.mockResolvedValue({
        stdout: JSON.stringify({
          devices: {
            "runtime": [
              { udid: "X", name: "T", state: "Creating", isAvailable: true },
            ],
          },
        }),
        stderr: "",
      } as any);

      const sims = await manager.list();
      expect(sims[0].state).toBe("Shutdown");
    });

    it("calls xcrun simctl list devices -j", async () => {
      mockExecFile.mockResolvedValue({
        stdout: JSON.stringify({ devices: {} }),
        stderr: "",
      } as any);

      await manager.list();

      expect(mockExecFile).toHaveBeenCalledWith("xcrun", [
        "simctl",
        "list",
        "devices",
        "-j",
      ]);
    });
  });

  describe("boot", () => {
    it("boots headlessly and waits with simctl bootstatus -b", async () => {
      mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

      await manager.boot("UUID-123");

      expect(mockExecFile).toHaveBeenCalledWith("xcrun", [
        "simctl",
        "bootstatus",
        "UUID-123",
        "-b",
      ]);
    });

    it("ignores 'already booted' errors", async () => {
      mockExecFile.mockRejectedValue(
        new Error("Unable to boot device in current state: Booted")
      );

      await expect(manager.boot("UUID-123")).resolves.toBeUndefined();
    });

    it("surfaces a failed boot with simctl's output", async () => {
      mockExecFile.mockRejectedValue(
        Object.assign(new Error("Command failed: xcrun simctl bootstatus"), {
          stdout: "",
          stderr: "Invalid device: UUID-123\n",
        })
      );

      await expect(manager.boot("UUID-123")).rejects.toThrow(
        "Unable to boot simulator UUID-123: Invalid device: UUID-123"
      );
    });

    it("falls back to the error message when simctl printed nothing", async () => {
      mockExecFile.mockRejectedValue(new Error("Device not found"));

      await expect(manager.boot("UUID-123")).rejects.toThrow(/Unable to boot simulator UUID-123: Device not found/);
    });

    it("handles non-Error throws", async () => {
      mockExecFile.mockRejectedValue("string error");

      await expect(manager.boot("UUID-123")).rejects.toThrow("Unable to boot simulator UUID-123: string error");
    });
  });

  describe("shutdown", () => {
    it("calls xcrun simctl shutdown", async () => {
      mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

      await manager.shutdown("UUID-123");

      expect(mockExecFile).toHaveBeenCalledWith("xcrun", [
        "simctl",
        "shutdown",
        "UUID-123",
      ]);
    });

    it("handles errors gracefully", async () => {
      mockExecFile.mockRejectedValue(new Error("already shut down"));

      await expect(manager.shutdown("UUID-123")).resolves.toBeUndefined();
    });
  });

  describe("reset", () => {
    it("shuts down then erases", async () => {
      mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

      await manager.reset("UUID-123");

      // shutdown is called first (may fail silently), then erase
      const calls = mockExecFile.mock.calls;
      const shutdownCall = calls.find((c) => (c[1] as string[]).includes("shutdown"));
      const eraseCall = calls.find((c) => (c[1] as string[]).includes("erase"));
      expect(shutdownCall).toBeDefined();
      expect(eraseCall).toBeDefined();

      expect(mockExecFile).toHaveBeenCalledWith("xcrun", ["simctl", "erase", "UUID-123"]);
    });

    it("still erases even if shutdown fails", async () => {
      let callCount = 0;
      mockExecFile.mockImplementation(async (cmd: any, args: any) => {
        if ((args as string[]).includes("shutdown")) {
          throw new Error("already off");
        }
        return { stdout: "", stderr: "" } as any;
      });

      await manager.reset("UUID-123");
      expect(mockExecFile).toHaveBeenCalledWith("xcrun", ["simctl", "erase", "UUID-123"]);
    });
  });

  describe("install", () => {
    it("calls xcrun simctl install", async () => {
      mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

      await manager.install("UUID-123", "/path/to/MyApp.app");

      expect(mockExecFile).toHaveBeenCalledWith("xcrun", [
        "simctl",
        "install",
        "UUID-123",
        "/path/to/MyApp.app",
      ]);
    });
  });

  describe("findBestMatch", () => {
    const simctlOutput = {
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-17-2": [
          {
            udid: "A",
            name: "iPhone 15 Pro",
            deviceTypeIdentifier: "type-a",
            state: "Shutdown",
            isAvailable: true,
          },
          {
            udid: "B",
            name: "iPhone 15",
            deviceTypeIdentifier: "type-b",
            state: "Shutdown",
            isAvailable: true,
          },
        ],
        "com.apple.CoreSimulator.SimRuntime.iOS-16-4": [
          {
            udid: "C",
            name: "iPhone 15 Pro",
            deviceTypeIdentifier: "type-c",
            state: "Shutdown",
            isAvailable: true,
          },
          {
            udid: "D",
            name: "iPhone 14",
            deviceTypeIdentifier: "type-d",
            state: "Shutdown",
            isAvailable: true,
          },
        ],
      },
    };

    beforeEach(() => {
      mockExecFile.mockResolvedValue({
        stdout: JSON.stringify(simctlOutput),
        stderr: "",
      } as any);
    });

    it("finds a device by partial name match", async () => {
      const result = await manager.findBestMatch("iPhone 15 Pro");

      expect(result).not.toBeNull();
      expect(result!.name).toBe("iPhone 15 Pro");
    });

    it("prefers the latest runtime", async () => {
      const result = await manager.findBestMatch("iPhone 15 Pro");

      expect(result).not.toBeNull();
      // iOS-17-2 sorts after iOS-16-4
      expect(result!.udid).toBe("A");
      expect(result!.runtime).toContain("iOS-17-2");
    });

    it("filters by runtime when specified", async () => {
      const result = await manager.findBestMatch("iPhone 15 Pro", "iOS-16");

      expect(result).not.toBeNull();
      expect(result!.udid).toBe("C");
      expect(result!.runtime).toContain("iOS-16-4");
    });

    it("returns null when no match found", async () => {
      const result = await manager.findBestMatch("Galaxy S21");
      expect(result).toBeNull();
    });

    it("is case-insensitive for device name", async () => {
      const result = await manager.findBestMatch("iphone 15 pro");
      expect(result).not.toBeNull();
    });
  });
});
