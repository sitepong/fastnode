import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import plist from "plist";
import type { ExportMethod } from "../types/index.js";

// ── Types ──────────────────────────────────────────────────────────────────

export interface ExportOptionsPlistConfig {
  /** The export method: app-store-connect, release-testing, debugging, enterprise, etc. (old names still accepted) */
  exportMethod: ExportMethod;
  /** Apple Developer team ID */
  teamId?: string;
  /**
   * Map of bundle identifier to provisioning profile name.
   * e.g. { "com.example.app": "MyApp Distribution" }
   */
  provisioningProfiles?: Record<string, string>;
  /** Whether to include bitcode (deprecated in Xcode 14+, defaults to false) */
  includeBitcode?: boolean;
  /** Whether to include symbols in the export (defaults to true) */
  includeSymbols?: boolean;
  /** Code signing identity, e.g. "Apple Distribution: Company (TEAM_ID)" */
  signingCertificate?: string;
  /** Signing style: "manual" or "automatic" */
  signingStyle?: "manual" | "automatic";
  /** Destination for export: "export" or "upload" */
  destination?: "export" | "upload";
  /** Whether to generate an app thinning report */
  thinning?: string;
  /** Catalyst platform: "macos" or "ios" */
  catalystPlatform?: string;
  /** Additional arbitrary keys to merge into the plist */
  additionalOptions?: Record<string, unknown>;
}

// ── Export method names (Xcode 16) ────────────────────────────────────────

/** Xcode 16 renamed three export methods and still accepts their old names. */
export const XCODE_16_EXPORT_METHODS: Readonly<Record<string, ExportMethod>> = Object.freeze({
  "app-store": "app-store-connect",
  "ad-hoc": "release-testing",
  development: "debugging",
});

/** The default export method, as in fastlane gym since Xcode 16. */
export const DEFAULT_EXPORT_METHOD: ExportMethod = "app-store-connect";

/** The export method under its pre-Xcode 16 name, which comparisons use. */
export function legacyExportMethod(method: string): string {
  for (const [oldName, newName] of Object.entries(XCODE_16_EXPORT_METHODS)) {
    if (newName === method) return oldName;
  }
  return method;
}

/** The export method for a provisioning profile type (profile types keep the old names). */
export function exportMethodForProfileType(profileType: string): string {
  return XCODE_16_EXPORT_METHODS[profileType] ?? profileType;
}

/**
 * The deprecation notice for an export method Xcode 16 renamed, or null.
 * The method itself is still passed to Xcode unchanged.
 */
export function deprecatedExportMethodWarning(method: string | undefined): string | null {
  if (!method) return null;
  const newName = XCODE_16_EXPORT_METHODS[method];
  if (!newName) return null;
  return `The export method '${method}' is deprecated since Xcode 16, use '${newName}' instead`;
}

// ── Signing Style Inference ────────────────────────────────────────────────

function inferSigningStyle(
  config: ExportOptionsPlistConfig,
): "manual" | "automatic" {
  if (config.signingStyle) return config.signingStyle;
  // If provisioning profiles are specified, use manual signing
  if (
    config.provisioningProfiles &&
    Object.keys(config.provisioningProfiles).length > 0
  ) {
    return "manual";
  }
  return "automatic";
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Build the exportOptions plist dictionary. Returns a plain object that can be
 * serialized to XML plist via the `plist` package.
 */
export function buildExportOptions(
  config: ExportOptionsPlistConfig,
): Record<string, unknown> {
  const opts: Record<string, unknown> = {
    method: config.exportMethod,
  };

  const signingStyle = inferSigningStyle(config);
  opts.signingStyle = signingStyle;

  if (config.teamId) {
    opts.teamID = config.teamId;
  }

  if (signingStyle === "manual" && config.provisioningProfiles) {
    opts.provisioningProfiles = config.provisioningProfiles;
  }

  if (config.signingCertificate) {
    opts.signingCertificate = config.signingCertificate;
  }

  // Bitcode (default false for modern Xcode)
  opts.compileBitcode = config.includeBitcode ?? false;

  // Upload keys only apply to App Store Connect exports (fastlane gym parity)
  if (legacyExportMethod(config.exportMethod) === "app-store") {
    opts.uploadBitcode = config.includeBitcode ?? false;
    opts.uploadSymbols = config.includeSymbols ?? true;
  }

  if (config.destination) {
    opts.destination = config.destination;
  }

  if (config.thinning) {
    opts.thinning = config.thinning;
  }

  if (config.catalystPlatform) {
    // Apple expects "macos" or "ios"
    opts.distributionBundleIdentifier = undefined;
  }

  // Merge additional options last so they can override anything
  if (config.additionalOptions) {
    Object.assign(opts, config.additionalOptions);
  }

  return opts;
}

/**
 * Generate an exportOptions plist XML string from the given config.
 */
export function generateExportOptionsPlistXml(
  config: ExportOptionsPlistConfig,
): string {
  const opts = buildExportOptions(config);
  return plist.build(opts as plist.PlistObject);
}

/**
 * Write an exportOptions.plist file to disk and return its path.
 *
 * @param dir   - Directory to write the file into
 * @param config - Export options configuration
 * @returns The absolute path to the written plist file
 */
export async function writeExportOptionsPlist(
  dir: string,
  config: ExportOptionsPlistConfig,
): Promise<string> {
  const xml = generateExportOptionsPlistXml(config);
  const plistPath = join(dir, "exportOptions.plist");
  await writeFile(plistPath, xml, "utf-8");
  return plistPath;
}
