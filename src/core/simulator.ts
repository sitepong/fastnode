import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { requireMacOS } from "../xcode/platform.js";

const execFileAsync = promisify(execFile);

export interface Simulator {
  udid: string;
  name: string;
  deviceType: string;
  runtime: string;
  state: "Booted" | "Shutdown";
}

export class SimulatorManager {
  async list(): Promise<Simulator[]> {
    requireMacOS("simulator");
    const { stdout } = await execFileAsync("xcrun", ["simctl", "list", "devices", "-j"]);
    const data = JSON.parse(stdout);
    const simulators: Simulator[] = [];

    for (const [runtime, devices] of Object.entries(data.devices ?? {})) {
      for (const device of devices as any[]) {
        if (device.isAvailable) {
          simulators.push({
            udid: device.udid,
            name: device.name,
            deviceType: device.deviceTypeIdentifier ?? "",
            runtime,
            state: device.state === "Booted" ? "Booted" : "Shutdown",
          });
        }
      }
    }

    return simulators;
  }

  /**
   * Boot headlessly and wait until the device has finished booting, with
   * `simctl bootstatus -b` (fastlane 6dc570bc0 / 9c1ebe02a): it boots a shut
   * down device without Simulator.app (not bundled from Xcode 27) and returns
   * once it is usable, so the next simctl call does not race the boot. A failed
   * boot throws with simctl's own output instead of surfacing later as
   * "device is not booted".
   */
  async boot(udid: string): Promise<void> {
    requireMacOS("simulator");
    try {
      await execFileAsync("xcrun", ["simctl", "bootstatus", udid, "-b"]);
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      const output = `${e?.stdout ?? ""}${e?.stderr ?? ""}`.trim();
      const detail = output || (err instanceof Error ? err.message : String(err));
      if (detail.includes("current state: Booted")) return;
      throw new Error(`Unable to boot simulator ${udid}: ${detail}`);
    }
  }

  async shutdown(udid: string): Promise<void> {
    requireMacOS("simulator");
    try {
      await execFileAsync("xcrun", ["simctl", "shutdown", udid]);
    } catch {
      // May already be shut down
    }
  }

  async reset(udid: string): Promise<void> {
    requireMacOS("simulator");
    await this.shutdown(udid);
    await execFileAsync("xcrun", ["simctl", "erase", udid]);
  }

  async install(udid: string, appPath: string): Promise<void> {
    requireMacOS("simulator");
    await execFileAsync("xcrun", ["simctl", "install", udid, appPath]);
  }

  async findBestMatch(deviceName: string, runtime?: string): Promise<Simulator | null> {
    const all = await this.list();
    const matching = all.filter((s) =>
      s.name.toLowerCase().includes(deviceName.toLowerCase()) &&
      (!runtime || s.runtime.includes(runtime))
    );

    if (matching.length === 0) return null;
    // Prefer latest runtime
    matching.sort((a, b) => b.runtime.localeCompare(a.runtime));
    return matching[0];
  }
}
