import { writeFile, mkdir, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { AppStoreConnectClient } from "../client/index.js";
import type { Profile, ProfileType, CertificateType, Platform } from "../types/index.js";

export interface SighOptions {
  client: AppStoreConnectClient;
  bundleIdentifier: string;
  profileType?: ProfileType;
  profileName?: string;
  certificateIds?: string[];
  deviceIds?: string[];
  force?: boolean;
  outputDir?: string;
  platform?: "ios" | "macos" | "tvos" | "catalyst";
  development?: boolean;
  adhoc?: boolean;
  inHouse?: boolean;
  readonly?: boolean;
  skipInstall?: boolean;
  skipCertificateVerification?: boolean;
  includeAllCertificates?: boolean;
}

export interface SighResult {
  profile: Profile;
  profileContent: Buffer;
  uuid: string;
  name: string;
  filePath?: string;
}

function resolveProfileType(options: SighOptions): ProfileType {
  if (options.profileType) return options.profileType;

  const platform = options.platform ?? "ios";
  const isDev = options.development ?? false;
  const isAdhoc = options.adhoc ?? false;
  const isInHouse = options.inHouse ?? false;

  switch (platform) {
    case "macos":
      if (isDev) return "MAC_APP_DEVELOPMENT";
      if (isInHouse) return "MAC_APP_INHOUSE";
      return "MAC_APP_STORE";
    case "tvos":
      if (isDev) return "TVOS_APP_DEVELOPMENT";
      if (isAdhoc) return "TVOS_APP_ADHOC";
      if (isInHouse) return "TVOS_APP_INHOUSE";
      return "TVOS_APP_STORE";
    case "catalyst":
      if (isDev) return "MAC_CATALYST_APP_DEVELOPMENT";
      if (isInHouse) return "MAC_CATALYST_APP_INHOUSE";
      return "MAC_CATALYST_APP_STORE";
    default:
      if (isDev) return "IOS_APP_DEVELOPMENT";
      if (isAdhoc) return "IOS_APP_ADHOC";
      if (isInHouse) return "IOS_APP_INHOUSE";
      return "IOS_APP_STORE";
  }
}

function certificateTypesForProfile(
  profileType: ProfileType
): CertificateType[] {
  switch (profileType) {
    case "IOS_APP_DEVELOPMENT":
    case "TVOS_APP_DEVELOPMENT":
    case "MAC_CATALYST_APP_DEVELOPMENT":
      return ["IOS_DEVELOPMENT"];
    case "MAC_APP_DEVELOPMENT":
      return ["MAC_APP_DEVELOPMENT"];
    case "IOS_APP_STORE":
    case "IOS_APP_ADHOC":
    case "TVOS_APP_STORE":
    case "TVOS_APP_ADHOC":
    case "MAC_CATALYST_APP_STORE":
      return ["IOS_DISTRIBUTION"];
    case "IOS_APP_INHOUSE":
    case "TVOS_APP_INHOUSE":
    case "MAC_CATALYST_APP_INHOUSE":
      return ["IOS_DISTRIBUTION"];
    case "MAC_APP_STORE":
    case "MAC_APP_INHOUSE":
      return ["MAC_APP_DISTRIBUTION"];
    case "MAC_APP_DIRECT":
    case "MAC_CATALYST_APP_DIRECT":
      // Apple's API can't filter G2 certificates separately, so ask for both
      // and dedupe by id (fastlane 321d1b1e4, #29784).
      return ["DEVELOPER_ID_APPLICATION", "DEVELOPER_ID_APPLICATION_G2"];
    default:
      return ["IOS_DISTRIBUTION"];
  }
}

function needsDevices(profileType: ProfileType): boolean {
  return (
    profileType.includes("DEVELOPMENT") || profileType.includes("ADHOC")
  );
}

function profileExtension(profileType: ProfileType): string {
  return profileType.startsWith("MAC_") && !profileType.includes("CATALYST")
    ? ".provisionprofile"
    : ".mobileprovision";
}

export async function findMatchingProfile(
  options: Omit<SighOptions, "force">
): Promise<Profile | null> {
  const profileType = resolveProfileType(options as SighOptions);
  const profiles = await options.client.profiles.list({
    filter: { profileType },
    include: "bundleId",
    limit: 200,
  });

  const now = new Date();
  for (const profile of profiles) {
    // Check bundle ID match
    const bundleIdRel = profile.relationships?.bundleId?.data;
    if (bundleIdRel) {
      const bundleId = await options.client.bundleIds.get(bundleIdRel.id);
      if (bundleId.attributes.identifier !== options.bundleIdentifier) continue;
    }

    // Check state and expiration
    if (profile.attributes.profileState !== "ACTIVE") continue;
    if (new Date(profile.attributes.expirationDate) <= now) continue;

    // Check name if specified
    if (
      options.profileName &&
      profile.attributes.name !== options.profileName
    ) {
      continue;
    }

    return profile;
  }

  return null;
}

export async function createProfile(
  options: SighOptions
): Promise<SighResult> {
  const profileType = resolveProfileType(options);

  // If force, delete existing first
  if (options.force) {
    const existing = await findMatchingProfile(options);
    if (existing) {
      await options.client.profiles.delete(existing.id);
    }
  } else {
    // Check for existing
    const existing = await findMatchingProfile(options);
    if (existing) {
      return downloadAndReturn(options, existing);
    }
  }

  // Find or verify bundle ID
  let bundleId = await options.client.bundleIds.find(options.bundleIdentifier);
  if (!bundleId) {
    throw new Error(
      `Bundle ID '${options.bundleIdentifier}' not found. Register it first with produce.registerBundleId().`
    );
  }

  // Get certificates
  const certTypes = certificateTypesForProfile(profileType);
  let certificateIds = options.certificateIds;
  if (!certificateIds || certificateIds.length === 0) {
    const certs = await options.client.certificates.list({
      filter: { certificateType: certTypes },
    });
    const now = new Date();
    const seen = new Set<string>();
    const validCerts = certs.filter((c) => {
      // The G2 query also returns DEVELOPER_ID_APPLICATION certificates.
      if (seen.has(c.id)) return false;
      seen.add(c.id);
      return new Date(c.attributes.expirationDate) > now;
    });
    if (validCerts.length === 0) {
      throw new Error(
        `No valid certificates found of type ${certTypes.join(", ")}. Create one first with cert.createCertificate().`
      );
    }
    certificateIds = options.includeAllCertificates
      ? validCerts.map((c) => c.id)
      : [validCerts[0].id];
  }

  // Get devices if needed
  let deviceIds = options.deviceIds;
  if (needsDevices(profileType) && (!deviceIds || deviceIds.length === 0)) {
    const platform: Platform =
      options.platform === "macos"
        ? "MAC_OS"
        : options.platform === "tvos"
          ? "TVOS"
          : "IOS";
    const devices = await options.client.devices.list({
      filter: { platform, status: "ENABLED" },
    });
    deviceIds = devices.map((d) => d.id);
  }

  // Generate profile name
  const profileName =
    options.profileName ??
    `${profileType} ${options.bundleIdentifier} ${Date.now()}`;

  // Create profile
  const profile = await options.client.profiles.create({
    name: profileName,
    profileType,
    bundleIdId: bundleId.id,
    certificateIds,
    deviceIds,
  });

  return downloadAndReturn(options, profile);
}

async function downloadAndReturn(
  options: SighOptions,
  profile: Profile
): Promise<SighResult> {
  const content = Buffer.from(profile.attributes.profileContent, "base64");
  const profileType = resolveProfileType(options);
  const ext = profileExtension(profileType);

  const result: SighResult = {
    profile,
    profileContent: content,
    uuid: profile.attributes.uuid,
    name: profile.attributes.name,
  };

  if (options.outputDir) {
    await mkdir(options.outputDir, { recursive: true });
    const filename = `${profileType}_${options.bundleIdentifier}${ext}`;
    const filePath = join(options.outputDir, filename);
    await writeFile(filePath, content);
    result.filePath = filePath;
  }

  // Install on macOS
  if (!options.skipInstall && process.platform === "darwin") {
    await installProfile(content, profile.attributes.uuid);
  }

  return result;
}

export async function downloadProfile(
  client: AppStoreConnectClient,
  id: string
): Promise<Buffer> {
  const profile = await client.profiles.get(id);
  return Buffer.from(profile.attributes.profileContent, "base64");
}

/**
 * Install a provisioning profile to both the legacy MobileDevice directory
 * (Xcode ≤ 15) and the new Xcode 16+ location. Xcode 16 moved the default
 * profiles directory to `~/Library/Developer/Xcode/UserData/Provisioning
 * Profiles/`; writing to both keeps old and new Xcodes happy without needing
 * to detect the installed Xcode version.
 *
 * Returns the legacy path as the primary install location, or null when
 * not on macOS, where installing is skipped.
 */
export async function installProfile(
  profileContent: Buffer,
  uuid: string
): Promise<string | null> {
  // The profile directories exist only on macOS (fastlane 6e99a926e).
  if (process.platform !== "darwin") return null;
  const legacyDir = join(
    homedir(),
    "Library",
    "MobileDevice",
    "Provisioning Profiles"
  );
  const xcode16Dir = join(
    homedir(),
    "Library",
    "Developer",
    "Xcode",
    "UserData",
    "Provisioning Profiles"
  );
  const filename = `${uuid}.mobileprovision`;

  await mkdir(legacyDir, { recursive: true });
  const legacyPath = join(legacyDir, filename);
  await writeFile(legacyPath, profileContent);

  // Also install into the Xcode 16+ location. Non-fatal if it fails
  // (e.g. sandboxed environments).
  try {
    await mkdir(xcode16Dir, { recursive: true });
    await writeFile(join(xcode16Dir, filename), profileContent);
  } catch {
    // Ignore — legacy path install is the authoritative one.
  }

  return legacyPath;
}
