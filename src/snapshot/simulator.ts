import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requireMacOS } from "../xcode/platform.js";

const execFileAsync = promisify(execFile);

// ── Types ──────────────────────────────────────────────────────────────────

export interface SimDevice {
  udid: string;
  name: string;
  state: "Booted" | "Shutdown" | "Shutting Down" | "Creating";
  isAvailable: boolean;
  runtime: string;
  deviceTypeIdentifier: string;
}

interface SimctlDevicesJson {
  devices: Record<
    string,
    Array<{
      udid: string;
      name: string;
      state: string;
      isAvailable: boolean;
      deviceTypeIdentifier: string;
    }>
  >;
}

// ── Simulator Listing & Lookup ─────────────────────────────────────────────

export async function listSimulators(): Promise<SimDevice[]> {
  requireMacOS("Simulator management");
  const { stdout } = await execFileAsync("xcrun", ["simctl", "list", "devices", "-j"]);
  const parsed: SimctlDevicesJson = JSON.parse(stdout);
  const devices: SimDevice[] = [];
  for (const [runtimeId, runtimeDevices] of Object.entries(parsed.devices)) {
    for (const dev of runtimeDevices) {
      devices.push({
        udid: dev.udid,
        name: dev.name,
        state: dev.state as SimDevice["state"],
        isAvailable: dev.isAvailable,
        runtime: runtimeId,
        deviceTypeIdentifier: dev.deviceTypeIdentifier,
      });
    }
  }
  return devices;
}

export async function findDevice(
  deviceName: string,
  runtimeFilter?: string,
): Promise<SimDevice | null> {
  const devices = await listSimulators();
  const candidates = devices.filter((d) => {
    if (!d.isAvailable) return false;
    if (d.name !== deviceName) return false;
    if (runtimeFilter && !d.runtime.includes(runtimeFilter)) return false;
    return true;
  });
  if (candidates.length === 0) return null;
  const booted = candidates.find((d) => d.state === "Booted");
  return booted ?? candidates[0];
}

// ── Boot / Shutdown / Erase ────────────────────────────────────────────────

/**
 * Boot a simulator headlessly and wait until it has finished booting, with
 * `xcrun simctl bootstatus <udid> -b` (no Simulator.app, which Xcode 27 no
 * longer ships). Throws with simctl's output when the boot fails, instead of
 * letting it surface later as "device is not booted".
 */
export async function bootSimulator(udid: string): Promise<void> {
  requireMacOS("Simulator management");
  const devices = await listSimulators();
  const device = devices.find((d) => d.udid === udid);
  if (device?.state === "Booted") return;
  try {
    await execFileAsync("xcrun", ["simctl", "bootstatus", udid, "-b"], {
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: string };
    const output = [e.stdout, e.stderr]
      .map((v) => (v == null ? "" : String(v).trim()))
      .filter(Boolean)
      .join("\n");
    const label = device ? `${device.name} (${udid})` : udid;
    throw new Error(`Unable to boot ${label}: ${output || e.message || String(err)}`);
  }
}

export async function shutdownAll(): Promise<void> {
  requireMacOS("Simulator management");
  await execFileAsync("xcrun", ["simctl", "shutdown", "all"]);
}

export async function eraseSimulator(udid: string): Promise<void> {
  requireMacOS("Simulator management");
  const devices = await listSimulators();
  const device = devices.find((d) => d.udid === udid);
  if (device?.state === "Booted") {
    await execFileAsync("xcrun", ["simctl", "shutdown", udid]);
  }
  await execFileAsync("xcrun", ["simctl", "erase", udid]);
}

// ── Locale / Language ──────────────────────────────────────────────────────

export async function localizeSimulator(
  udid: string,
  language: string,
  locale?: string,
): Promise<void> {
  requireMacOS("Simulator management");
  const deviceDataPath = getDeviceDataPath(udid);
  const prefsDir = join(deviceDataPath, "data", "Library", "Preferences");
  const prefsFile = join(prefsDir, ".GlobalPreferences.plist");
  if (!existsSync(prefsDir)) {
    mkdirSync(prefsDir, { recursive: true });
  }
  const effectiveLocale = locale ?? language.replace("-", "_");
  const plistXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>AppleLanguages</key>",
    "  <array>",
    "    <string>" + escapeXml(language) + "</string>",
    "  </array>",
    "  <key>AppleLocale</key>",
    "  <string>" + escapeXml(effectiveLocale) + "</string>",
    "  <key>AppleKeyboards</key>",
    "  <array>",
    "    <string>" + escapeXml(effectiveLocale) + "@sw=QWERTY;hw=Automatic</string>",
    "  </array>",
    "  <key>AppleKeyboardsExpanded</key>",
    "  <integer>1</integer>",
    "</dict>",
    "</plist>",
  ].join("\n");
  writeFileSync(prefsFile, plistXml, "utf-8");
  try {
    await execFileAsync("plutil", ["-convert", "binary1", prefsFile]);
  } catch {
    // XML plist is still readable
  }
}

// ── UI Customization ───────────────────────────────────────────────────────

export async function setInterfaceStyle(
  udid: string,
  style: "light" | "dark",
): Promise<void> {
  requireMacOS("Simulator management");
  const appearance = style === "dark" ? "dark" : "light";
  await execFileAsync("xcrun", ["simctl", "ui", udid, "appearance", appearance]);
}

export async function overrideStatusBar(
  udid: string,
  options?: {
    time?: string;
    batteryLevel?: number;
    batteryState?: "charged" | "charging" | "discharging";
    wifiMode?: "active" | "searching" | "failed";
    cellularMode?: "active" | "searching" | "failed" | "notSupported";
    dataNetwork?: "wifi" | "3g" | "4g" | "lte" | "lte-a" | "lte+" | "5g" | "5g+" | "5g-uwb";
  },
): Promise<void> {
  requireMacOS("Simulator management");
  const args = [
    "simctl", "status_bar", udid, "override",
    "--time", options?.time ?? "9:41",
    "--batteryLevel", String(options?.batteryLevel ?? 100),
    "--batteryState", options?.batteryState ?? "charged",
    "--wifiMode", options?.wifiMode ?? "active",
    "--wifiBars", "3",
    "--cellularMode", options?.cellularMode ?? "active",
    "--cellularBars", "4",
  ];
  if (options?.dataNetwork) {
    args.push("--dataNetwork", options.dataNetwork);
  }
  await execFileAsync("xcrun", args);
}

// ── Helpers ────────────────────────────────────────────────────────────────

function getDeviceDataPath(udid: string): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "/tmp";
  return join(home, "Library", "Developer", "CoreSimulator", "Devices", udid);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
