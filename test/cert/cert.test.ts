import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import type { Certificate } from "../../src/types/index.js";

// Mock child_process
vi.mock("node:child_process", () => ({
  execFile: vi.fn((_cmd: string, _args: string[], cb: Function) =>
    cb(null, "", "")
  ),
}));

// Mock node:fs/promises
vi.mock("node:fs/promises", () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  unlink: vi.fn().mockResolvedValue(undefined),
  chmod: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  mkdtemp: vi.fn(async (prefix: string) => `${prefix}ABC123`),
}));

// Mock CSR generation
const MOCK_CSR = vi.hoisted(() => ({
  csr: "-----BEGIN CERTIFICATE REQUEST-----\nMOCK\n-----END CERTIFICATE REQUEST-----",
  privateKey: "-----BEGIN PRIVATE KEY-----\nMOCK_KEY\n-----END PRIVATE KEY-----",
}));
vi.mock("../../src/cert/csr.js", () => ({
  generateCSR: vi.fn().mockResolvedValue(MOCK_CSR),
  generateCSRForCertificateType: vi.fn(async (type: string) => ({
    ...MOCK_CSR,
    keyType: type === "APPLE_PAY" ? "ec" : "rsa",
  })),
}));

// Mock PKCS#12 bundling (the mock certificate content is not a real cert)
vi.mock("../../src/cert/p12.js", () => ({
  bundleP12: vi.fn(() => Buffer.from("P12_BYTES")),
}));

import {
  findValidCertificates,
  createCertificate,
  revokeCertificate,
  downloadCertificate,
  revokeExpiredCertificates,
} from "../../src/cert/cert.js";

function makeCert(
  id: string,
  expirationDate: string,
  type: string = "IOS_DISTRIBUTION"
): Certificate {
  return {
    id,
    type: "certificates",
    attributes: {
      certificateContent: Buffer.from("CERT_CONTENT_" + id).toString("base64"),
      displayName: "Test Cert " + id,
      expirationDate,
      name: "Test Cert",
      platform: "IOS",
      serialNumber: "ABC123" + id,
      certificateType: type as any,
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
      get: vi.fn().mockResolvedValue(makeCert("1", futureDate())),
      create: vi.fn().mockResolvedValue(makeCert("new-1", futureDate())),
      revoke: vi.fn().mockResolvedValue(undefined),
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

describe("cert module", () => {
  let client: AppStoreConnectClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = createMockClient();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // findValidCertificates
  // ──────────────────────────────────────────────────────────────────────────
  describe("findValidCertificates", () => {
    it("returns only non-expired certificates", async () => {
      const valid = makeCert("v1", futureDate());
      const expired = makeCert("e1", pastDate());
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        valid,
        expired,
      ]);

      const result = await findValidCertificates({ client });
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("v1");
    });

    it("returns empty array when all certs are expired", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("e1", pastDate()),
        makeCert("e2", pastDate(60)),
      ]);

      const result = await findValidCertificates({ client });
      expect(result).toHaveLength(0);
    });

    it("uses IOS_DISTRIBUTION type by default", async () => {
      await findValidCertificates({ client });
      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["IOS_DISTRIBUTION"] },
        limit: 200,
      });
    });

    it("uses IOS_DEVELOPMENT when development=true", async () => {
      await findValidCertificates({ client, development: true });
      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["IOS_DEVELOPMENT"] },
        limit: 200,
      });
    });

    it("uses MAC_APP_DISTRIBUTION for macos platform", async () => {
      await findValidCertificates({ client, platform: "macos" });
      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["MAC_APP_DISTRIBUTION"] },
        limit: 200,
      });
    });

    it("uses MAC_APP_DEVELOPMENT for macos + development", async () => {
      await findValidCertificates({
        client,
        platform: "macos",
        development: true,
      });
      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["MAC_APP_DEVELOPMENT"] },
        limit: 200,
      });
    });

    it("uses explicit type when provided", async () => {
      await findValidCertificates({ client, type: "MAC_INSTALLER_DISTRIBUTION" });
      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["MAC_INSTALLER_DISTRIBUTION"] },
        limit: 200,
      });
    });

    it("asks for both Developer ID Application types and dedupes by id (G2)", async () => {
      const g1 = makeCert("g1", futureDate(), "DEVELOPER_ID_APPLICATION");
      const g2 = makeCert("g2", futureDate(), "DEVELOPER_ID_APPLICATION_G2");
      // The G2 query also returns DEVELOPER_ID_APPLICATION certificates.
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([g2, g1, g1]);

      const result = await findValidCertificates({ client, type: "DEVELOPER_ID_APPLICATION" });

      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["DEVELOPER_ID_APPLICATION_G2", "DEVELOPER_ID_APPLICATION"] },
        limit: 200,
      });
      expect(result.map((c) => c.id)).toEqual(["g2", "g1"]);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // createCertificate
  // ──────────────────────────────────────────────────────────────────────────
  describe("createCertificate", () => {
    it("returns existing cert when not forced and valid cert exists", async () => {
      const existing = makeCert("existing-1", futureDate());
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        existing,
      ]);

      const result = await createCertificate({ client });
      expect(result.certificate.id).toBe("existing-1");
      expect(result.privateKey).toBe("");
      expect(client.certificates.create).not.toHaveBeenCalled();
    });

    it("writes cert file when existing cert found with outputDir", async () => {
      const { writeFile, mkdir } = await import("node:fs/promises");
      const existing = makeCert("existing-1", futureDate());
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        existing,
      ]);

      const result = await createCertificate({
        client,
        outputDir: "/tmp/certs",
      });
      expect(mkdir).toHaveBeenCalledWith("/tmp/certs", { recursive: true });
      expect(writeFile).toHaveBeenCalled();
      expect(result.certPath).toBe("/tmp/certs/existing-1.cer");
    });

    it("creates new cert when force=true even if valid cert exists", async () => {
      const existing = makeCert("existing-1", futureDate());
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        existing,
      ]);

      const result = await createCertificate({ client, force: true });
      expect(client.certificates.create).toHaveBeenCalled();
      expect(result.certificate.id).toBe("new-1");
      expect(result.privateKey).toContain("MOCK_KEY");
    });

    it("creates new cert when no valid cert exists", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("e1", pastDate()),
      ]);

      const result = await createCertificate({ client });
      expect(client.certificates.create).toHaveBeenCalledWith({
        certificateType: "IOS_DISTRIBUTION",
        csrContent: expect.stringContaining("CERTIFICATE REQUEST"),
      });
      expect(result.certificate.id).toBe("new-1");
    });

    it("writes the cert, a .key PEM and a real .p12 when outputDir provided on new cert", async () => {
      const { writeFile, mkdir, chmod } = await import("node:fs/promises");
      const { bundleP12 } = await import("../../src/cert/p12.js");
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue(
        []
      );

      const result = await createCertificate({
        client,
        outputDir: "/tmp/certs",
        p12Password: "pw",
      });
      expect(mkdir).toHaveBeenCalledWith("/tmp/certs", { recursive: true });
      expect(result.certPath).toBe("/tmp/certs/new-1.cer");
      expect(result.keyPath).toBe("/tmp/certs/new-1.key");
      expect(result.p12Path).toBe("/tmp/certs/new-1.p12");
      expect(writeFile).toHaveBeenCalledTimes(3);

      // The unencrypted PEM key is no longer saved under a .p12 name.
      const writes = (writeFile as ReturnType<typeof vi.fn>).mock.calls;
      const keyWrite = writes.find((c: any[]) => c[0] === "/tmp/certs/new-1.key");
      expect(keyWrite![1]).toBe(MOCK_CSR.privateKey);
      const p12Write = writes.find((c: any[]) => c[0] === "/tmp/certs/new-1.p12");
      expect(String(p12Write![1])).toBe("P12_BYTES");
      expect(bundleP12).toHaveBeenCalledWith(
        expect.objectContaining({ privateKeyPem: MOCK_CSR.privateKey, password: "pw" })
      );

      // Both are owner-only.
      for (const path of ["/tmp/certs/new-1.key", "/tmp/certs/new-1.p12"]) {
        expect(writes.find((c: any[]) => c[0] === path)![2]).toEqual({ mode: 0o600 });
        expect(chmod).toHaveBeenCalledWith(path, 0o600);
      }
    });

    it("creates Developer ID Application certificates as G2", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      await createCertificate({ client, type: "DEVELOPER_ID_APPLICATION" });
      expect(client.certificates.create).toHaveBeenCalledWith(
        expect.objectContaining({ certificateType: "DEVELOPER_ID_APPLICATION_G2" })
      );
    });

    it("links a PASS_TYPE_ID certificate to its pass type ID", async () => {
      const passTypeIds = {
        find: vi.fn().mockResolvedValue({ id: "PT1", attributes: { identifier: "pass.com.example" } }),
        getCertificates: vi.fn().mockResolvedValue([]),
      };
      (client as any).passTypeIds = passTypeIds;

      await createCertificate({ client, type: "PASS_TYPE_ID", identifier: "pass.com.example" });

      expect(passTypeIds.find).toHaveBeenCalledWith("pass.com.example");
      expect(passTypeIds.getCertificates).toHaveBeenCalledWith("PT1", {
        filter: { certificateType: ["PASS_TYPE_ID"] },
      });
      expect(client.certificates.list).not.toHaveBeenCalled();
      expect(client.certificates.create).toHaveBeenCalledWith(
        expect.objectContaining({ certificateType: "PASS_TYPE_ID", passTypeId: "PT1" })
      );
    });

    it("links an APPLE_PAY certificate to its merchant ID and uses an EC key (no .p12)", async () => {
      const { generateCSRForCertificateType } = await import("../../src/cert/csr.js");
      const merchantIds = {
        find: vi.fn().mockResolvedValue({ id: "M1", attributes: { identifier: "merchant.com.example" } }),
        getCertificates: vi.fn().mockResolvedValue([]),
      };
      (client as any).merchantIds = merchantIds;

      const result = await createCertificate({
        client,
        type: "APPLE_PAY",
        identifier: "merchant.com.example",
        outputDir: "/tmp/certs",
      });

      expect(generateCSRForCertificateType).toHaveBeenCalledWith("APPLE_PAY");
      expect(client.certificates.create).toHaveBeenCalledWith(
        expect.objectContaining({ certificateType: "APPLE_PAY", merchantId: "M1" })
      );
      expect(result.keyPath).toBe("/tmp/certs/new-1.key");
      expect(result.p12Path).toBeUndefined();
    });

    it("refuses an identifier-bound type without an identifier, or with an unknown one", async () => {
      await expect(createCertificate({ client, type: "APPLE_PAY" })).rejects.toThrow(
        "needs the merchant ID in `identifier`"
      );
      (client as any).passTypeIds = { find: vi.fn().mockResolvedValue(null), getCertificates: vi.fn() };
      await expect(
        createCertificate({ client, type: "PASS_TYPE_ID", identifier: "pass.missing" })
      ).rejects.toThrow("Couldn't find the pass type ID 'pass.missing'");
      expect(client.certificates.create).not.toHaveBeenCalled();
    });

    it("imports to keychain on darwin with keychainPath", async () => {
      // Force platform to darwin for this test
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "darwin" });

      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue(
        []
      );

      await createCertificate({
        client,
        force: true,
        keychainPath: "/tmp/keychain.keychain",
      });

      const { writeFile, mkdtemp, rm } = await import("node:fs/promises");
      // importToKeychain writes the cert into a fresh private temp dir,
      // not a guessable name in the shared tmpdir, and removes it after.
      expect(mkdtemp).toHaveBeenCalledWith(expect.stringContaining("fastnode-cert-"));
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining("fastnode-cert-ABC123"),
        expect.any(Buffer)
      );
      expect(rm).toHaveBeenCalledWith(expect.stringContaining("fastnode-cert-ABC123"), {
        recursive: true,
        force: true,
      });

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("imports to keychain with password sets partition list", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "darwin" });

      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue(
        []
      );

      await createCertificate({
        client,
        force: true,
        keychainPath: "/tmp/keychain.keychain",
        keychainPassword: "testpass",
      });

      // execFile should be called twice: import + set-key-partition-list
      const { execFile } = await import("node:child_process");
      expect(execFile).toHaveBeenCalledTimes(2);

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("skips keychain import on non-darwin platforms", async () => {
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "linux" });

      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue(
        []
      );

      await createCertificate({
        client,
        force: true,
        keychainPath: "/tmp/keychain.keychain",
      });

      const { execFile } = await import("node:child_process");
      // No security import calls on linux
      expect(execFile).not.toHaveBeenCalled();

      Object.defineProperty(process, "platform", { value: originalPlatform });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // revokeCertificate
  // ──────────────────────────────────────────────────────────────────────────
  describe("revokeCertificate", () => {
    it("delegates to client.certificates.revoke", async () => {
      await revokeCertificate(client, "cert-123");
      expect(client.certificates.revoke).toHaveBeenCalledWith("cert-123");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // downloadCertificate
  // ──────────────────────────────────────────────────────────────────────────
  describe("downloadCertificate", () => {
    it("returns decoded certificate content", async () => {
      const cert = makeCert("dl-1", futureDate());
      (client.certificates.get as ReturnType<typeof vi.fn>).mockResolvedValue(
        cert
      );

      const result = await downloadCertificate(client, "dl-1");
      expect(result).toBeInstanceOf(Buffer);
      expect(result.toString()).toBe("CERT_CONTENT_dl-1");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // revokeExpiredCertificates
  // ──────────────────────────────────────────────────────────────────────────
  describe("revokeExpiredCertificates", () => {
    it("revokes expired certs and returns count", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("v1", futureDate()),
        makeCert("e1", pastDate()),
        makeCert("e2", pastDate(60)),
      ]);

      const count = await revokeExpiredCertificates({ client });
      expect(count).toBe(2);
      expect(client.certificates.revoke).toHaveBeenCalledWith("e1");
      expect(client.certificates.revoke).toHaveBeenCalledWith("e2");
      expect(client.certificates.revoke).not.toHaveBeenCalledWith("v1");
    });

    it("returns 0 when no expired certs exist", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("v1", futureDate()),
      ]);

      const count = await revokeExpiredCertificates({ client });
      expect(count).toBe(0);
    });

    it("ignores revocation failures for already-revoked certs", async () => {
      (client.certificates.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeCert("e1", pastDate()),
        makeCert("e2", pastDate()),
      ]);
      (
        client.certificates.revoke as ReturnType<typeof vi.fn>
      ).mockRejectedValueOnce(new Error("Already revoked"));

      const count = await revokeExpiredCertificates({ client });
      // First revoke fails, second succeeds
      expect(count).toBe(1);
    });

    it("uses correct certificate types based on options", async () => {
      await revokeExpiredCertificates({ client, platform: "macos" });
      expect(client.certificates.list).toHaveBeenCalledWith({
        filter: { certificateType: ["MAC_APP_DISTRIBUTION"] },
        limit: 200,
      });
    });
  });
});
