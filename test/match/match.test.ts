import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";

// ── Mock storage ──────────────────────────────────────────────────────────

const mockStorage = {
  workingDirectory: "/tmp/match-work",
  download: vi.fn().mockResolvedValue("/tmp/match-work"),
  saveChanges: vi.fn().mockResolvedValue(undefined),
  cleanup: vi.fn().mockResolvedValue(undefined),
};

vi.mock("../../src/match/storage/index.js", () => ({
  createStorage: vi.fn().mockResolvedValue({
    workingDirectory: "/tmp/match-work",
    download: (...args: unknown[]) => mockStorage.download(...args),
    saveChanges: (...args: unknown[]) => mockStorage.saveChanges(...args),
    cleanup: (...args: unknown[]) => mockStorage.cleanup(...args),
  }),
}));

// ── Mock encryption ───────────────────────────────────────────────────────

vi.mock("../../src/match/encryption.js", () => ({
  encrypt: vi.fn(),
  decrypt: vi.fn(),
  encryptV2: vi.fn(),
  decryptV2: vi.fn(),
  decryptV1: vi.fn(),
  encryptFiles: vi.fn().mockResolvedValue(undefined),
  decryptFiles: vi.fn().mockResolvedValue(undefined),
}));

// ── Mock node:fs ──────────────────────────────────────────────────────────

let existsSyncReturnMap: Record<string, boolean> = {};

vi.mock("node:fs", () => ({
  existsSync: vi.fn((path: string) => existsSyncReturnMap[path] ?? false),
}));

// ── Mock node:fs/promises ─────────────────────────────────────────────────

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from("cert-content")),
  writeFile: vi.fn().mockResolvedValue(undefined),
  readdir: vi.fn().mockResolvedValue([]),
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
}));

// ── Mock certificate expiry parsing ──────────────────────────────────────

const mockParseExpiry = vi.fn();
vi.mock("../../src/cert/expiry.js", () => ({
  parseCertificateExpiry: (...args: unknown[]) => mockParseExpiry(...args),
}));

// ── Mock cert ─────────────────────────────────────────────────────────────

const mockCreateCertificate = vi.fn().mockResolvedValue({
  certificate: { id: "cert-1" },
  privateKey: "private-key",
  certificateContent: Buffer.from("cert-data"),
  certPath: "/tmp/match-work/certs/distribution/cert.cer",
  p12Path: "/tmp/match-work/certs/distribution/cert.p12",
});

vi.mock("../../src/cert/cert.js", () => ({
  createCertificate: (...args: unknown[]) => mockCreateCertificate(...args),
}));

// ── Mock sigh ─────────────────────────────────────────────────────────────

const mockCreateProfile = vi.fn().mockResolvedValue({
  profile: { id: "prof-1" },
  profileContent: Buffer.from("profile-data"),
  uuid: "UUID-123",
  name: "MyProfile",
  filePath: "/tmp/match-work/profiles/appstore/com.test.app.mobileprovision",
});

vi.mock("../../src/sigh/index.js", () => ({
  createProfile: (...args: unknown[]) => mockCreateProfile(...args),
}));

import { syncSigningAssets, selectCertOrKey } from "../../src/match/index.js";
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";

// ── Helpers ───────────────────────────────────────────────────────────────

function createMockClient(): AppStoreConnectClient {
  return {} as unknown as AppStoreConnectClient;
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("Match (syncSigningAssets)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    existsSyncReturnMap = {};
    mockStorage.download.mockResolvedValue("/tmp/match-work");
    mockStorage.saveChanges.mockResolvedValue(undefined);
    mockParseExpiry.mockReturnValue(null);
  });

  it("creates new cert and profile when none exist in storage", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(mockCreateCertificate).toHaveBeenCalled();
    expect(mockCreateProfile).toHaveBeenCalled();
    expect(result.certificates).toHaveLength(1);
    expect(result.profiles).toHaveLength(1);
    expect(mockStorage.saveChanges).toHaveBeenCalled();
    expect(mockStorage.cleanup).toHaveBeenCalled();
  });

  it("uses existing cert and profile from storage when found", async () => {
    const certDir = "/tmp/match-work/certs/distribution";
    const profileDir = "/tmp/match-work/profiles/appstore";
    existsSyncReturnMap[certDir] = true;
    existsSyncReturnMap[profileDir] = true;

    // Return cert files
    (readdir as ReturnType<typeof vi.fn>).mockImplementation(async (dir: string) => {
      if (dir === certDir) {
        return [
          { name: "cert.cer", isDirectory: () => false },
        ];
      }
      if (dir === profileDir) {
        return [
          { name: "com.test.app.mobileprovision", isDirectory: () => false },
        ];
      }
      return [];
    });

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(mockCreateCertificate).not.toHaveBeenCalled();
    expect(mockCreateProfile).not.toHaveBeenCalled();
    expect(result.certificates).toHaveLength(1);
    expect(result.profiles).toHaveLength(1);
    // No new files, so saveChanges should NOT be called
    expect(mockStorage.saveChanges).not.toHaveBeenCalled();
  });

  it("does not generate new assets in readonly mode", async () => {
    existsSyncReturnMap = {};
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      readonly: true,
    });

    expect(mockCreateCertificate).not.toHaveBeenCalled();
    expect(mockCreateProfile).not.toHaveBeenCalled();
    expect(result.certificates).toHaveLength(0);
    expect(result.profiles).toHaveLength(0);
    expect(mockStorage.saveChanges).not.toHaveBeenCalled();
  });

  it("forces regeneration when force is true even if existing files present", async () => {
    const certDir = "/tmp/match-work/certs/distribution";
    const profileDir = "/tmp/match-work/profiles/appstore";
    existsSyncReturnMap[certDir] = true;
    existsSyncReturnMap[profileDir] = true;

    (readdir as ReturnType<typeof vi.fn>).mockImplementation(async (dir: string) => {
      if (dir === certDir) {
        return [{ name: "cert.cer", isDirectory: () => false }];
      }
      if (dir === profileDir) {
        return [{ name: "com.test.app.mobileprovision", isDirectory: () => false }];
      }
      return [];
    });

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      force: true,
    });

    expect(mockCreateCertificate).toHaveBeenCalled();
    expect(mockCreateProfile).toHaveBeenCalled();
    expect(result.certificates).toHaveLength(1);
    expect(result.profiles).toHaveLength(1);
  });

  it("throws when password is missing", async () => {
    await expect(
      syncSigningAssets({
        client: createMockClient(),
        type: "appstore",
        appIdentifiers: ["com.test.app"],
        storageMode: "local",
        localPath: "/tmp/match",
        password: "",
      })
    ).rejects.toThrow("Match password is required");
  });

  it("uses MATCH_PASSWORD env var when password option is not provided", async () => {
    const origEnv = process.env.MATCH_PASSWORD;
    process.env.MATCH_PASSWORD = "env-secret";
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    try {
      const result = await syncSigningAssets({
        client: createMockClient(),
        type: "appstore",
        appIdentifiers: ["com.test.app"],
        storageMode: "local",
        localPath: "/tmp/match",
      });
      // Should succeed (no password error)
      expect(result).toBeDefined();
    } finally {
      if (origEnv === undefined) {
        delete process.env.MATCH_PASSWORD;
      } else {
        process.env.MATCH_PASSWORD = origEnv;
      }
    }
  });

  it("handles development type correctly", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "development",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    // Should use development cert type
    expect(mockCreateCertificate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "IOS_DEVELOPMENT" })
    );
  });

  it("handles adhoc type correctly", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "adhoc",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "IOS_APP_ADHOC" })
    );
  });

  it("handles enterprise type correctly", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "enterprise",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "IOS_APP_INHOUSE" })
    );
  });

  it("handles macos platform for appstore type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.macapp"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "macos",
    });

    expect(mockCreateCertificate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "MAC_APP_DISTRIBUTION" })
    );
    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "MAC_APP_STORE" })
    );
  });

  it("handles tvos platform for development type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "development",
      appIdentifiers: ["com.test.tvapp"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "tvos",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "TVOS_APP_DEVELOPMENT" })
    );
  });

  it("handles catalyst platform for enterprise type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "enterprise",
      appIdentifiers: ["com.test.catalystapp"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "catalyst",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "MAC_CATALYST_APP_INHOUSE" })
    );
  });

  it("handles macos development cert type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "development",
      appIdentifiers: ["com.test.macapp"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "macos",
    });

    expect(mockCreateCertificate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "MAC_APP_DEVELOPMENT" })
    );
    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "MAC_APP_DEVELOPMENT" })
    );
  });

  it("processes multiple appIdentifiers", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app1", "com.test.app2"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    // Should create cert + profile for each identifier
    // The cert is shared (created once at first identifier, then reused if found)
    // But in our mock, readdir returns [] each time so it creates for each
    expect(mockCreateCertificate).toHaveBeenCalledTimes(2);
    expect(mockCreateProfile).toHaveBeenCalledTimes(2);
    expect(result.certificates).toHaveLength(2);
    expect(result.profiles).toHaveLength(2);
  });

  it("encrypts and saves when new files are created", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    const { encryptFiles } = await import("../../src/match/encryption.js");
    expect(encryptFiles).toHaveBeenCalledWith("/tmp/match-work", "secret");
    expect(mockStorage.saveChanges).toHaveBeenCalledWith(
      expect.any(Array),
      expect.stringMatching(/^\[fastlane-match\] Updated .+ and profile for /),
      { filesToDelete: [] }
    );
  });

  it("does not save changes when readonly even with force", async () => {
    existsSyncReturnMap = {};
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      readonly: true,
      force: true,
    });

    expect(mockStorage.saveChanges).not.toHaveBeenCalled();
  });

  it("always calls cleanup", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(mockStorage.cleanup).toHaveBeenCalled();
  });

  it("uses tvos adhoc profile type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "adhoc",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "tvos",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "TVOS_APP_ADHOC" })
    );
  });

  it("uses tvos appstore profile type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "tvos",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "TVOS_APP_STORE" })
    );
  });

  it("uses catalyst appstore profile type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "catalyst",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "MAC_CATALYST_APP_STORE" })
    );
  });

  it("uses catalyst development profile type", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "development",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "catalyst",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "MAC_CATALYST_APP_DEVELOPMENT" })
    );
  });

  it("uses tvos inhouse profile type for enterprise", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "enterprise",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "tvos",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "TVOS_APP_INHOUSE" })
    );
  });

  it("uses macos inhouse profile type for enterprise", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    existsSyncReturnMap = {};

    await syncSigningAssets({
      client: createMockClient(),
      type: "enterprise",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      platform: "macos",
    });

    expect(mockCreateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ profileType: "MAC_APP_INHOUSE" })
    );
  });

  // ── fastlane d6c0e95bd: save the new certificate before the profile ──────

  it("commits the new cert + key to storage before creating the profile", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const order: string[] = [];
    mockStorage.saveChanges.mockImplementation(async (files: string[]) => {
      order.push(`save:${files.join(",")}`);
    });
    mockCreateProfile.mockImplementationOnce(async () => {
      order.push("createProfile");
      return {
        profile: { id: "prof-1" },
        profileContent: Buffer.from("p"),
        uuid: "U",
        name: "N",
        filePath: "/tmp/match-work/profiles/appstore/com.test.app.mobileprovision",
      };
    });
    const { encryptFiles, decryptFiles } = await import("../../src/match/encryption.js");

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(order).toEqual([
      "save:/tmp/match-work/certs/distribution/cert.cer,/tmp/match-work/certs/distribution/cert.p12",
      "createProfile",
      "save:/tmp/match-work/profiles/appstore/com.test.app.mobileprovision",
    ]);
    // Encrypted for each save; decrypted again after the first so the run can go on.
    expect(encryptFiles).toHaveBeenCalledTimes(2);
    expect(decryptFiles).toHaveBeenCalledTimes(2);
    // A new certificate is always made: one on the portal has no key in storage.
    expect(mockCreateCertificate).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
  });

  it("fails (and creates no profile) when saving the new certificate fails", async () => {
    (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    mockStorage.saveChanges.mockRejectedValueOnce(new Error("Couldn't commit or push changes back to git: rejected"));
    const { decryptFiles } = await import("../../src/match/encryption.js");

    await expect(
      syncSigningAssets({
        client: createMockClient(),
        type: "appstore",
        appIdentifiers: ["com.test.app"],
        storageMode: "git",
        gitUrl: "git@example.com:certs.git",
        password: "secret",
      })
    ).rejects.toThrow("rejected");

    expect(mockCreateProfile).not.toHaveBeenCalled();
    // The working directory is still handed back decrypted, and cleaned up.
    expect(decryptFiles).toHaveBeenCalledTimes(2);
    expect(mockStorage.cleanup).toHaveBeenCalled();
  });

  // ── fastlane c584b8ebb: certificateId selects the stored cert and key ────

  function storageWithCerts(names: string[]) {
    const certDir = "/tmp/match-work/certs/distribution";
    existsSyncReturnMap[certDir] = true;
    for (const n of names) existsSyncReturnMap[`${certDir}/${n}`] = true;
    (readdir as ReturnType<typeof vi.fn>).mockImplementation(async (dir: string) =>
      dir === certDir ? names.map((name) => ({ name, isDirectory: () => false })) : []
    );
    return certDir;
  }

  it("uses the stored certificate named by certificateId, with its key", async () => {
    const certDir = storageWithCerts(["AAA.cer", "AAA.p12", "BBB.cer", "BBB.p12"]);

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      readonly: true,
      certificateId: "AAA",
    });

    expect(result.certificates[0].certPath).toBe(`${certDir}/AAA.cer`);
    expect(result.certificates[0].p12Path).toBe(`${certDir}/AAA.p12`);
  });

  it("uses the last stored certificate without certificateId", async () => {
    const certDir = storageWithCerts(["AAA.cer", "AAA.p12", "BBB.cer", "BBB.p12"]);

    const result = await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      readonly: true,
    });

    expect(result.certificates[0].certPath).toBe(`${certDir}/BBB.cer`);
    expect(result.certificates[0].p12Path).toBe(`${certDir}/BBB.p12`);
  });

  it("throws when certificateId matches no stored certificate", async () => {
    storageWithCerts(["AAA.cer", "AAA.p12"]);

    await expect(
      syncSigningAssets({
        client: createMockClient(),
        type: "appstore",
        appIdentifiers: ["com.test.app"],
        storageMode: "local",
        localPath: "/tmp/match",
        password: "secret",
        readonly: true,
        certificateId: "ZZZ",
      })
    ).rejects.toThrow("No certificate or key found for certificateId 'ZZZ'");
  });

  it("selectCertOrKey matches the whole file name, not a substring", () => {
    expect(selectCertOrKey(["/c/AAA1.cer", "/c/AAA.cer"], "AAA")).toBe("/c/AAA.cer");
    expect(selectCertOrKey(["/c/A.p12", "/c/B.p12"], "  ")).toBe("/c/B.p12");
    expect(() => selectCertOrKey(["/c/AAA1.cer"], "AAA")).toThrow();
  });

  // ── fastlane 20f68fd02 + 0954e637c: opt-in renewal ───────────────────────

  function daysFromNow(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString();
  }

  it("keeps an expired certificate unless renewExpiredCerts is set", async () => {
    storageWithCerts(["OLD.cer", "OLD.p12"]);
    mockParseExpiry.mockReturnValue({ notAfter: daysFromNow(-1), serialHex: null });
    existsSyncReturnMap["/tmp/match-work/profiles/appstore"] = false;

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
    });

    expect(mockCreateCertificate).not.toHaveBeenCalled();
    expect(rm).not.toHaveBeenCalled();
  });

  it("replaces an expired certificate when renewExpiredCerts is set", async () => {
    const certDir = storageWithCerts(["OLD.cer", "OLD.p12"]);
    mockParseExpiry.mockReturnValue({ notAfter: daysFromNow(-1), serialHex: null });

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      renewExpiredCerts: true,
    });

    expect(rm).toHaveBeenCalledWith(`${certDir}/OLD.cer`, { force: true });
    expect(rm).toHaveBeenCalledWith(`${certDir}/OLD.p12`, { force: true });
    expect(mockCreateCertificate).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
    // The removal and the new certificate are saved together, at once.
    expect(mockStorage.saveChanges).toHaveBeenNthCalledWith(
      1,
      ["/tmp/match-work/certs/distribution/cert.cer", "/tmp/match-work/certs/distribution/cert.p12"],
      expect.stringContaining("certificate"),
      { filesToDelete: [`${certDir}/OLD.cer`, `${certDir}/OLD.p12`] }
    );
  });

  it("keeps a valid certificate when renewExpiredCerts is set", async () => {
    storageWithCerts(["OK.cer", "OK.p12"]);
    mockParseExpiry.mockReturnValue({ notAfter: daysFromNow(100), serialHex: null });

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      renewExpiredCerts: true,
      renewCertsDaysBeforeExpiry: 30,
    });

    expect(mockCreateCertificate).not.toHaveBeenCalled();
  });

  it("renews a certificate expiring within renewCertsDaysBeforeExpiry days", async () => {
    storageWithCerts(["SOON.cer", "SOON.p12"]);
    mockParseExpiry.mockReturnValue({ notAfter: daysFromNow(10), serialHex: null });

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      renewExpiredCerts: true,
      renewCertsDaysBeforeExpiry: 30,
    });

    expect(mockCreateCertificate).toHaveBeenCalled();
  });

  it("renews only the certificate named by certificateId", async () => {
    const certDir = storageWithCerts(["AAA.cer", "AAA.p12", "BBB.cer", "BBB.p12"]);
    mockParseExpiry.mockReturnValue({ notAfter: daysFromNow(-5), serialHex: null });

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      renewExpiredCerts: true,
      certificateId: "AAA",
    });

    expect(mockParseExpiry).toHaveBeenCalledTimes(1);
    expect(rm).toHaveBeenCalledWith(`${certDir}/AAA.cer`, { force: true });
    expect(rm).not.toHaveBeenCalledWith(`${certDir}/BBB.cer`, expect.anything());
    // AAA is replaced by a new certificate, not by BBB.
    expect(mockCreateCertificate).toHaveBeenCalledTimes(1);
  });

  it("does not renew in readonly mode", async () => {
    storageWithCerts(["OLD.cer", "OLD.p12"]);
    mockParseExpiry.mockReturnValue({ notAfter: daysFromNow(-1), serialHex: null });

    await syncSigningAssets({
      client: createMockClient(),
      type: "appstore",
      appIdentifiers: ["com.test.app"],
      storageMode: "local",
      localPath: "/tmp/match",
      password: "secret",
      renewExpiredCerts: true,
      readonly: true,
    });

    expect(rm).not.toHaveBeenCalled();
    expect(mockCreateCertificate).not.toHaveBeenCalled();
  });
});
