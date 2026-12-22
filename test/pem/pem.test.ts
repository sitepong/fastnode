import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import type { Certificate } from "../../src/types/index.js";

// Mock node:fs/promises
vi.mock("node:fs/promises", () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  unlink: vi.fn().mockResolvedValue(undefined),
  chmod: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  mkdtemp: vi.fn(async (prefix: string) => `${prefix}XYZ123`),
}));

// Mock CSR generation
vi.mock("../../src/cert/csr.js", () => ({
  generateCSR: vi.fn().mockResolvedValue({
    csr: "-----BEGIN CERTIFICATE REQUEST-----\nMOCK\n-----END CERTIFICATE REQUEST-----",
    privateKey:
      "-----BEGIN PRIVATE KEY-----\nMOCK_KEY_DATA_PADDED_FOR_LENGTH\n-----END PRIVATE KEY-----",
  }),
}));

// Mock child_process (for openssl p12 generation)
vi.mock("node:child_process", () => ({
  execFile: vi.fn((...args: unknown[]) => {
    const cb = args[args.length - 1] as Function;
    cb(null, "", "");
  }),
  execSync: vi.fn(),
}));

import {
  createPushCertificate,
  renewPushCertificate,
  checkExpiration,
} from "../../src/pem/index.js";

function makeCert(
  id: string,
  overrides: Partial<{
    expirationDate: string;
    displayName: string;
    certificateType: string;
  }> = {}
): Certificate {
  return {
    id,
    type: "certificates",
    attributes: {
      certificateContent: Buffer.from("CERT_DER_DATA_" + id).toString("base64"),
      displayName: overrides.displayName ?? "Apple Push Services: com.test.app",
      expirationDate: overrides.expirationDate ?? futureDate(400),
      name: "Test Cert",
      platform: "IOS",
      serialNumber: "SER" + id,
      certificateType: (overrides.certificateType as any) ?? "IOS_DISTRIBUTION",
      requesterEmail: null,
      requesterFirstName: null,
      requesterLastName: null,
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
      create: vi.fn().mockResolvedValue(
        makeCert("new-1", { expirationDate: futureDate(365) })
      ),
      revoke: vi.fn(),
    },
    profiles: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    bundleIds: {
      find: vi.fn(),
      create: vi.fn(),
      get: vi.fn(),
    },
    devices: { list: vi.fn().mockResolvedValue([]) },
    apps: { findByBundleId: vi.fn() },
    capabilities: { enable: vi.fn(), disable: vi.fn(), listForBundleId: vi.fn() },
    http: { post: vi.fn() },
  } as unknown as AppStoreConnectClient;
}

describe("pem module", () => {
  let client: AppStoreConnectClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = createMockClient();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // createPushCertificate
  // ──────────────────────────────────────────────────────────────────────────
  describe("createPushCertificate", () => {
    it("returns existing cert info when valid cert exists and not forced", async () => {
      const existingCert = makeCert("existing-1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(400),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        existingCert,
      ]);

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(result.pemPath).toMatch(/production_com\.test\.app_ios\.pem$/);
      expect(client.certificates.create).not.toHaveBeenCalled();
    });

    it("skips cert without matching bundleIdentifier in displayName", async () => {
      const otherCert = makeCert("other-1", {
        displayName: "Apple Push Services: com.other.app",
        expirationDate: futureDate(400),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        otherCert,
      ]);

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
      });

      // Should create a new cert because no matching one exists
      expect(client.certificates.create).toHaveBeenCalled();
      expect(result.pemPath).toMatch(/production_com\.test\.app_ios\.pem$/);
    });

    it("skips cert that expires within activeDaysLimit", async () => {
      const soonExpiring = makeCert("exp-1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(10), // within default 30-day limit
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        soonExpiring,
      ]);

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(client.certificates.create).toHaveBeenCalled();
      expect(result.pemPath).toMatch(/production_com\.test\.app_ios\.pem$/);
    });

    it("respects custom activeDaysLimit", async () => {
      const cert = makeCert("c1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(20), // more than 5 days
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        cert,
      ]);

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        activeDaysLimit: 5,
      });

      // Should find existing cert because 20 > 5
      expect(client.certificates.create).not.toHaveBeenCalled();
      expect(result.pemPath).toMatch(/production_com\.test\.app_ios\.pem$/);
    });

    it("creates new cert when force=true even if valid cert exists", async () => {
      const existingCert = makeCert("existing-1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(400),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        existingCert,
      ]);

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      expect(client.certificates.create).toHaveBeenCalled();
      expect(result.pemPath).toMatch(/production_com\.test\.app_ios\.pem$/);
    });

    it("writes PEM file with cert + private key", async () => {
      const { writeFile } = await import("node:fs/promises");

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      // writeFile called for: pem, pkey, and possibly p12
      expect(writeFile).toHaveBeenCalled();
      // First call should be the PEM file
      const pemCall = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: any[]) => String(call[0]).endsWith(".pem")
      );
      expect(pemCall).toBeDefined();
      expect(String(pemCall![1])).toContain("-----BEGIN CERTIFICATE-----");
      expect(String(pemCall![1])).toContain("-----BEGIN PRIVATE KEY-----");
    });

    it("saves private key file when savePrivateKey is true (default)", async () => {
      const { writeFile } = await import("node:fs/promises");

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      const keyCall = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: any[]) => String(call[0]).endsWith(".pkey")
      );
      expect(keyCall).toBeDefined();
      expect(result.keyPath).toMatch(/production_com\.test\.app_ios\.pkey$/);
    });

    it("does not save private key when savePrivateKey=false", async () => {
      const { writeFile } = await import("node:fs/promises");

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
        savePrivateKey: false,
      });

      const keyCall = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: any[]) => String(call[0]).endsWith(".pkey")
      );
      expect(keyCall).toBeUndefined();
      expect(result.keyPath).toBeUndefined();
    });

    it("generates p12 file by default, without a shell", async () => {
      const { execFile, execSync } = await import("node:child_process");

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      expect(execSync).not.toHaveBeenCalled();
      const call = (execFile as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(call[0]).toBe("openssl");
      expect(call[1].slice(0, 2)).toEqual(["pkcs12", "-export"]);
      expect(call[1]).toContain(`${process.cwd()}/production_com.test.app_ios.p12`);
      expect(result.p12Path).toMatch(/production_com\.test\.app_ios\.p12$/);
    });

    it("passes p12Password through the environment, not argv", async () => {
      const { execFile } = await import("node:child_process");

      await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
        p12Password: "mysecretpass",
      });

      const call = (execFile as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(call[1].join(" ")).not.toContain("mysecretpass");
      expect(call[1]).toContain("env:FASTNODE_P12_PASSWORD");
      expect(call[2].env.FASTNODE_P12_PASSWORD).toBe("mysecretpass");
    });

    it("does not generate p12 when generateP12=false", async () => {
      const { execFile } = await import("node:child_process");

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
        generateP12: false,
      });

      expect(execFile).not.toHaveBeenCalled();
      expect(result.p12Path).toBeUndefined();
    });

    it("handles openssl failure gracefully for p12 generation", async () => {
      const { execFile } = await import("node:child_process");
      (execFile as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce((...args: unknown[]) => {
        (args[args.length - 1] as Function)(new Error("openssl not found"));
      });

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      // Should not throw, p12Path should be undefined
      expect(result.p12Path).toBeUndefined();
      expect(result.pemPath).toMatch(/production_com\.test\.app_ios\.pem$/);
    });

    it("writes the PEM, .pkey and .p12 owner-only (0600)", async () => {
      const { writeFile, chmod } = await import("node:fs/promises");

      await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      for (const ext of [".pem", ".pkey", ".p12"]) {
        const write = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
          (call: any[]) => String(call[0]).endsWith(`production_com.test.app_ios${ext}`)
        );
        expect(write, ext).toBeDefined();
        expect(write![2]).toEqual({ mode: 0o600 });
        expect(chmod).toHaveBeenCalledWith(write![0], 0o600);
      }
    });

    it("uses custom outputDir", async () => {
      const { mkdir } = await import("node:fs/promises");

      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
        outputDir: "/custom/output",
      });

      expect(mkdir).toHaveBeenCalledWith("/custom/output", { recursive: true });
      expect(result.pemPath).toBe("/custom/output/production_com.test.app_ios.pem");
    });

    it("uses IOS_DEVELOPMENT cert type when development=true", async () => {
      await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
        development: true,
      });

      expect(client.certificates.create).toHaveBeenCalledWith(
        expect.objectContaining({
          certificateType: "IOS_DEVELOPMENT",
        })
      );
    });

    it("uses IOS_DISTRIBUTION cert type by default", async () => {
      await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      expect(client.certificates.create).toHaveBeenCalledWith(
        expect.objectContaining({
          certificateType: "IOS_DISTRIBUTION",
        })
      );
    });

    it("uses website push kind when websitePush=true", async () => {
      const result = await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
        websitePush: true,
      });

      // Website push certs are issued via the portal; our ASC fallback uses
      // IOS_DISTRIBUTION. The filename reflects the `website` kind.
      expect(client.certificates.create).toHaveBeenCalledWith(
        expect.objectContaining({
          certificateType: "IOS_DISTRIBUTION",
        })
      );
      expect(result.pemPath).toMatch(/website_com\.test\.app_ios\.pem$/);
    });

    it("writes the temp key for p12 generation in a fresh private directory", async () => {
      const fs = await import("node:fs/promises");

      await createPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
        force: true,
      });

      expect(fs.mkdtemp).toHaveBeenCalledWith(expect.stringContaining("fastnode-pem-"));
      const tmpKeyCall = (fs.writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: any[]) => String(call[0]).includes("fastnode-pem-XYZ123")
      );
      expect(tmpKeyCall).toBeDefined();
      expect(tmpKeyCall![2]).toEqual({ mode: 0o600 });
      // Nothing is written next to the output under a guessable name any more.
      const besideOutput = (fs.writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        (call: any[]) => String(call[0]).endsWith(".tmp.key")
      );
      expect(besideOutput).toBeUndefined();
      expect(fs.rm).toHaveBeenCalledWith(expect.stringContaining("fastnode-pem-XYZ123"), {
        recursive: true,
        force: true,
      });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // renewPushCertificate
  // ──────────────────────────────────────────────────────────────────────────
  describe("renewPushCertificate", () => {
    it("calls createPushCertificate with force=true", async () => {
      const validCert = makeCert("existing-1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(400),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        validCert,
      ]);

      await renewPushCertificate({
        client,
        bundleIdentifier: "com.test.app",
      });

      // Should create new cert even though valid one exists (force)
      expect(client.certificates.create).toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // checkExpiration
  // ──────────────────────────────────────────────────────────────────────────
  describe("checkExpiration", () => {
    it("returns valid=true when cert has enough days left", async () => {
      const cert = makeCert("c1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(100),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        cert,
      ]);

      const result = await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(result.valid).toBe(true);
      expect(result.daysLeft).toBeGreaterThan(30);
      expect(result.expiresAt).toBeInstanceOf(Date);
    });

    it("returns valid=false when cert expires within limit", async () => {
      const cert = makeCert("c1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(10),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        cert,
      ]);

      const result = await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(result.valid).toBe(false);
      expect(result.daysLeft).toBeLessThanOrEqual(30);
    });

    it("returns valid=false when no matching cert found", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue(
        []
      );

      const result = await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(result.valid).toBe(false);
      expect(result.daysLeft).toBe(0);
      expect(result.expiresAt).toBeNull();
    });

    it("returns valid=false when cert displayName does not match", async () => {
      const cert = makeCert("c1", {
        displayName: "Apple Push Services: com.other.app",
        expirationDate: futureDate(100),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        cert,
      ]);

      const result = await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(result.valid).toBe(false);
      expect(result.daysLeft).toBe(0);
      expect(result.expiresAt).toBeNull();
    });

    it("uses custom activeDaysLimit", async () => {
      const cert = makeCert("c1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(10),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        cert,
      ]);

      const result = await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
        activeDaysLimit: 5,
      });

      expect(result.valid).toBe(true);
      expect(result.daysLeft).toBeGreaterThan(5);
    });

    it("uses IOS_DEVELOPMENT type when development=true", async () => {
      await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
        development: true,
      });

      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: "IOS_DEVELOPMENT" },
      });
    });

    it("uses IOS_DISTRIBUTION type by default", async () => {
      await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
      });

      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: "IOS_DISTRIBUTION" },
      });
    });

    it("returns data for first matching cert and ignores rest", async () => {
      const cert1 = makeCert("c1", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(100),
      });
      const cert2 = makeCert("c2", {
        displayName: "Apple Push Services: com.test.app",
        expirationDate: futureDate(200),
      });
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        cert1,
        cert2,
      ]);

      const result = await checkExpiration({
        client,
        bundleIdentifier: "com.test.app",
      });

      // Should return info for first matching cert (c1)
      expect(result.valid).toBe(true);
      expect(result.daysLeft).toBeLessThan(110);
      expect(result.daysLeft).toBeGreaterThan(90);
    });
  });
});
