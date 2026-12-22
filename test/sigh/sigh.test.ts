import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import type { Profile, Certificate, BundleId, Device } from "../../src/types/index.js";

// Mock node:fs/promises
vi.mock("node:fs/promises", () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  copyFile: vi.fn().mockResolvedValue(undefined),
}));

import {
  findMatchingProfile,
  createProfile,
  downloadProfile,
  installProfile,
} from "../../src/sigh/index.js";

function makeProfile(
  id: string,
  overrides: Partial<{
    state: "ACTIVE" | "INVALID";
    expirationDate: string;
    name: string;
    uuid: string;
    bundleIdRelId: string;
    profileType: string;
  }> = {}
): Profile {
  return {
    id,
    type: "profiles",
    attributes: {
      name: overrides.name ?? "Test Profile " + id,
      platform: "IOS",
      profileContent: Buffer.from("PROFILE_DATA_" + id).toString("base64"),
      uuid: overrides.uuid ?? "uuid-" + id,
      createdDate: "2024-01-01T00:00:00Z",
      profileState: overrides.state ?? "ACTIVE",
      profileType: (overrides.profileType as any) ?? "IOS_APP_STORE",
      expirationDate: overrides.expirationDate ?? futureDate(),
    },
    relationships: overrides.bundleIdRelId
      ? { bundleId: { data: { type: "bundleIds", id: overrides.bundleIdRelId } } }
      : undefined,
  };
}

function makeCert(id: string, expirationDate: string): Certificate {
  return {
    id,
    type: "certificates",
    attributes: {
      certificateContent: Buffer.from("CERT_CONTENT_" + id).toString("base64"),
      displayName: "Test Cert",
      expirationDate,
      name: "Test Cert",
      platform: "IOS",
      serialNumber: "ABC" + id,
      certificateType: "IOS_DISTRIBUTION",
      requesterEmail: null,
      requesterFirstName: null,
      requesterLastName: null,
    },
  };
}

function makeBundleId(id: string, identifier: string): BundleId {
  return {
    id,
    type: "bundleIds",
    attributes: {
      identifier,
      name: "Test Bundle",
      seedId: "SEED123",
      platform: "IOS",
    },
  };
}

function makeDevice(id: string): Device {
  return {
    id,
    type: "devices",
    attributes: {
      deviceClass: "IPHONE",
      model: "iPhone 15",
      name: "Test Device",
      platform: "IOS",
      status: "ENABLED",
      udid: "UDID-" + id,
      addedDate: "2024-01-01T00:00:00Z",
    },
  };
}

function futureDate(days: number = 365): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

function pastDate(days: number = 30): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

function createMockClient() {
  return {
    certificates: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      revoke: vi.fn(),
    },
    profiles: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    bundleIds: {
      find: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      get: vi.fn(),
    },
    devices: { list: vi.fn().mockResolvedValue([]) },
    apps: { findByBundleId: vi.fn() },
    capabilities: { enable: vi.fn(), disable: vi.fn(), listForBundleId: vi.fn() },
    http: { post: vi.fn() },
  } as unknown as AppStoreConnectClient;
}

describe("sigh module", () => {
  let client: AppStoreConnectClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = createMockClient();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // resolveProfileType (tested indirectly through the public API)
  // ──────────────────────────────────────────────────────────────────────────
  describe("resolveProfileType", () => {
    it("defaults to IOS_APP_STORE for ios platform", async () => {
      await findMatchingProfile({ client, bundleIdentifier: "com.test.app" });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "IOS_APP_STORE" },
        })
      );
    });

    it("resolves IOS_APP_DEVELOPMENT for ios + development", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        development: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "IOS_APP_DEVELOPMENT" },
        })
      );
    });

    it("resolves IOS_APP_ADHOC for ios + adhoc", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        adhoc: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "IOS_APP_ADHOC" },
        })
      );
    });

    it("resolves IOS_APP_INHOUSE for ios + inHouse", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        inHouse: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "IOS_APP_INHOUSE" },
        })
      );
    });

    it("resolves MAC_APP_DEVELOPMENT for macos + development", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "macos",
        development: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_APP_DEVELOPMENT" },
        })
      );
    });

    it("resolves MAC_APP_STORE for macos", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "macos",
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_APP_STORE" },
        })
      );
    });

    it("resolves MAC_APP_INHOUSE for macos + inHouse", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "macos",
        inHouse: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_APP_INHOUSE" },
        })
      );
    });

    it("resolves TVOS_APP_DEVELOPMENT for tvos + development", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "tvos",
        development: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "TVOS_APP_DEVELOPMENT" },
        })
      );
    });

    it("resolves TVOS_APP_STORE for tvos", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "tvos",
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "TVOS_APP_STORE" },
        })
      );
    });

    it("resolves TVOS_APP_ADHOC for tvos + adhoc", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "tvos",
        adhoc: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "TVOS_APP_ADHOC" },
        })
      );
    });

    it("resolves TVOS_APP_INHOUSE for tvos + inHouse", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "tvos",
        inHouse: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "TVOS_APP_INHOUSE" },
        })
      );
    });

    it("resolves MAC_CATALYST_APP_DEVELOPMENT for catalyst + development", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "catalyst",
        development: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_CATALYST_APP_DEVELOPMENT" },
        })
      );
    });

    it("resolves MAC_CATALYST_APP_STORE for catalyst", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "catalyst",
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_CATALYST_APP_STORE" },
        })
      );
    });

    it("resolves MAC_CATALYST_APP_INHOUSE for catalyst + inHouse", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        platform: "catalyst",
        inHouse: true,
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_CATALYST_APP_INHOUSE" },
        })
      );
    });

    it("uses explicit profileType when provided", async () => {
      await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        profileType: "MAC_APP_DIRECT",
      });
      expect(client.profiles.list).toHaveBeenCalledWith(
        expect.objectContaining({
          filter: { profileType: "MAC_APP_DIRECT" },
        })
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // findMatchingProfile
  // ──────────────────────────────────────────────────────────────────────────
  describe("findMatchingProfile", () => {
    it("returns matching profile with correct bundle ID", async () => {
      const profile = makeProfile("p1", { bundleIdRelId: "bid-1" });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);
      (client.bundleIds.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
      });
      expect(result).not.toBeNull();
      expect(result!.id).toBe("p1");
    });

    it("returns null when no profiles match bundle ID", async () => {
      const profile = makeProfile("p1", { bundleIdRelId: "bid-1" });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);
      (client.bundleIds.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.other.app")
      );

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
      });
      expect(result).toBeNull();
    });

    it("skips INVALID profiles", async () => {
      const profile = makeProfile("p1", { state: "INVALID" });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
      });
      expect(result).toBeNull();
    });

    it("skips expired profiles", async () => {
      const profile = makeProfile("p1", { expirationDate: pastDate() });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
      });
      expect(result).toBeNull();
    });

    it("skips profiles with wrong name when profileName specified", async () => {
      const profile = makeProfile("p1", { name: "Wrong Name" });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        profileName: "Correct Name",
      });
      expect(result).toBeNull();
    });

    it("matches profile with correct name when profileName specified", async () => {
      const profile = makeProfile("p1", { name: "Correct Name" });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
        profileName: "Correct Name",
      });
      expect(result).not.toBeNull();
      expect(result!.id).toBe("p1");
    });

    it("returns profile without bundleId relationship", async () => {
      // Profile with no bundleId relationship should pass through
      const profile = makeProfile("p1");
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const result = await findMatchingProfile({
        client,
        bundleIdentifier: "com.test.app",
      });
      expect(result).not.toBeNull();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // createProfile
  // ──────────────────────────────────────────────────────────────────────────
  describe("createProfile", () => {
    const baseOpts = {
      bundleIdentifier: "com.test.app",
    };

    it("returns existing profile when not forced", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      const profile = makeProfile("p1");
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const result = await createProfile({ client, ...baseOpts });
      expect(result.profile.id).toBe("p1");
      expect(client.profiles.create).not.toHaveBeenCalled();

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("deletes existing and creates new when force=true", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      const existingProfile = makeProfile("p-old");
      (client.profiles.list as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([existingProfile]) // force check
        .mockResolvedValueOnce([]); // no more existing after delete

      const bundleId = makeBundleId("bid-1", "com.test.app");
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        bundleId
      );

      const validCert = makeCert("c1", futureDate());
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        validCert,
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      const result = await createProfile({
        client,
        ...baseOpts,
        force: true,
      });

      expect(client.profiles.delete).toHaveBeenCalledWith("p-old");
      expect(client.profiles.create).toHaveBeenCalled();
      expect(result.profile.id).toBe("p-new");

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("throws when bundleId not found", async () => {
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        null
      );

      await expect(
        createProfile({ client, ...baseOpts, force: true })
      ).rejects.toThrow("Bundle ID 'com.test.app' not found");
    });

    it("throws when no valid certificates exist", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("exp1", pastDate()),
      ]);

      await expect(
        createProfile({ client, ...baseOpts, force: true })
      ).rejects.toThrow("No valid certificates found");

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("uses all certificates when includeAllCertificates=true", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
        makeCert("c2", futureDate()),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        includeAllCertificates: true,
      });

      expect(client.profiles.create).toHaveBeenCalledWith(
        expect.objectContaining({
          certificateIds: ["c1", "c2"],
        })
      );

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("asks for both Developer ID Application types for MAC_APP_DIRECT and dedupes by id (fastlane 321d1b1e4)", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      // The G2 query also returns the plain DEVELOPER_ID_APPLICATION certificate.
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("g2", futureDate()),
        makeCert("g1", futureDate()),
        makeCert("g1", futureDate()),
      ]);
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(makeProfile("p-new"));

      await createProfile({
        client,
        ...baseOpts,
        profileType: "MAC_APP_DIRECT",
        force: true,
        includeAllCertificates: true,
      });

      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["DEVELOPER_ID_APPLICATION", "DEVELOPER_ID_APPLICATION_G2"] },
      });
      expect(client.profiles.create).toHaveBeenCalledWith(
        expect.objectContaining({ certificateIds: ["g2", "g1"] })
      );

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("uses provided certificateIds when given", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        certificateIds: ["custom-cert-1"],
      });

      expect(client.profiles.create).toHaveBeenCalledWith(
        expect.objectContaining({
          certificateIds: ["custom-cert-1"],
        })
      );

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("fetches devices for development profiles", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);
      (client.devices.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeDevice("d1"),
        makeDevice("d2"),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        development: true,
      });

      expect(client.devices.list).toHaveBeenCalledWith({
        filter: { platform: "IOS", status: "ENABLED" },
      });
      expect(client.profiles.create).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceIds: ["d1", "d2"],
        })
      );

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("fetches devices for adhoc profiles", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);
      (client.devices.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeDevice("d1"),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        adhoc: true,
      });

      expect(client.devices.list).toHaveBeenCalled();

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("uses MAC_OS platform when platform=macos for device fetching", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);
      (client.devices.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        platform: "macos",
        development: true,
      });

      expect(client.devices.list).toHaveBeenCalledWith({
        filter: { platform: "MAC_OS", status: "ENABLED" },
      });

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("uses TVOS platform when platform=tvos for device fetching", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);
      (client.devices.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        platform: "tvos",
        development: true,
      });

      expect(client.devices.list).toHaveBeenCalledWith({
        filter: { platform: "TVOS", status: "ENABLED" },
      });

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("writes profile to outputDir with correct extension for iOS", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      const profile = makeProfile("p1");
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const { writeFile, mkdir } = await import("node:fs/promises");

      const result = await createProfile({
        client,
        ...baseOpts,
        outputDir: "/tmp/profiles",
      });

      expect(mkdir).toHaveBeenCalledWith("/tmp/profiles", { recursive: true });
      expect(writeFile).toHaveBeenCalled();
      expect(result.filePath).toContain(".mobileprovision");

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("writes profile with .provisionprofile extension for macos", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      const result = await createProfile({
        client,
        ...baseOpts,
        force: true,
        platform: "macos",
        outputDir: "/tmp/profiles",
      });

      expect(result.filePath).toContain(".provisionprofile");

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("uses custom profileName when provided", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        profileName: "My Custom Profile",
      });

      expect(client.profiles.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "My Custom Profile",
        })
      );

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("uses provided deviceIds instead of fetching", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
        development: true,
        deviceIds: ["custom-d1", "custom-d2"],
      });

      expect(client.devices.list).not.toHaveBeenCalled();
      expect(client.profiles.create).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceIds: ["custom-d1", "custom-d2"],
        })
      );

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("installs profile on darwin when skipInstall is not set", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "darwin" });

      const profile = makeProfile("p1", { uuid: "test-uuid" });
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const { writeFile } = await import("node:fs/promises");

      await createProfile({ client, ...baseOpts });

      // installProfile writes to ~/Library/MobileDevice/Provisioning Profiles/
      expect(writeFile).toHaveBeenCalled();

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("skips install when skipInstall=true", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "darwin" });

      const profile = makeProfile("p1");
      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        profile,
      ]);

      const { writeFile } = await import("node:fs/promises");

      await createProfile({ client, ...baseOpts, skipInstall: true });

      // writeFile should not be called for profile install when skipInstall=true and no outputDir
      expect(writeFile).not.toHaveBeenCalled();

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("does not delete when force=true but no existing profile", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.profiles.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeBundleId("bid-1", "com.test.app")
      );
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("c1", futureDate()),
      ]);

      const createdProfile = makeProfile("p-new");
      (client.profiles.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        createdProfile
      );

      await createProfile({
        client,
        ...baseOpts,
        force: true,
      });

      expect(client.profiles.delete).not.toHaveBeenCalled();

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // downloadProfile
  // ──────────────────────────────────────────────────────────────────────────
  describe("downloadProfile", () => {
    it("returns decoded profile content", async () => {
      const profile = makeProfile("dl-1");
      (client.profiles.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        profile
      );

      const result = await downloadProfile(client, "dl-1");
      expect(result).toBeInstanceOf(Buffer);
      expect(result.toString()).toBe("PROFILE_DATA_dl-1");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // installProfile
  // ──────────────────────────────────────────────────────────────────────────
  describe("installProfile", () => {
    it("writes profile to correct path", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "darwin" });
      const { writeFile, mkdir } = await import("node:fs/promises");
      const content = Buffer.from("test-profile-data");

      try {
        const result = await installProfile(content, "test-uuid-123");

        expect(mkdir).toHaveBeenCalled();
        expect(writeFile).toHaveBeenCalledWith(
          expect.stringContaining("test-uuid-123.mobileprovision"),
          content
        );
        expect(result).toContain("test-uuid-123.mobileprovision");
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    });

    it("skips installing when not on macOS (fastlane 6e99a926e)", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });
      const { writeFile, mkdir } = await import("node:fs/promises");
      (writeFile as ReturnType<typeof vi.fn>).mockClear();
      (mkdir as ReturnType<typeof vi.fn>).mockClear();

      try {
        const result = await installProfile(Buffer.from("x"), "test-uuid-123");
        expect(result).toBeNull();
        expect(mkdir).not.toHaveBeenCalled();
        expect(writeFile).not.toHaveBeenCalled();
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    });
  });
});
