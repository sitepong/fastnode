import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AppStoreConnectClient } from "../client/index.js";
import type { Certificate, CertificateType } from "../types/index.js";
import { generateCSRForCertificateType } from "./csr.js";
import { bundleP12 } from "./p12.js";
import { writeOwnerOnly, makeTempDir } from "./owner-only.js";

const execFileAsync = promisify(execFile);

export interface CertOptions {
  client: AppStoreConnectClient;
  type?: CertificateType;
  development?: boolean;
  force?: boolean;
  outputDir?: string;
  keychainPath?: string;
  keychainPassword?: string;
  platform?: "ios" | "macos";
  /**
   * For PASS_TYPE_ID(_WITH_NFC) the pass type ID (e.g.
   * `pass.com.example.mypass`), for APPLE_PAY(_MERCHANT_IDENTITY) the
   * merchant ID (e.g. `merchant.com.example`). Register it on the Developer
   * Portal first. Its certificates are listed, and a new one is linked to it.
   */
  identifier?: string;
  /** Password of the `.p12` written next to the key. Default: empty. */
  p12Password?: string;
}

export interface CertResult {
  certificate: Certificate;
  privateKey: string;
  certificateContent: Buffer;
  certPath?: string;
  /**
   * A real PKCS#12 bundle (certificate + private key, encrypted with
   * `p12Password`), owner-only. Written for RSA keys; node-forge cannot
   * bundle the EC key of an APPLE_PAY certificate, which has only `keyPath`.
   */
  p12Path?: string;
  /** The private key as unencrypted PKCS#8 PEM (`<id>.key`), owner-only. */
  keyPath?: string;
}

/** Certificate types bound to an identifier, and what links them. */
const IDENTIFIER_TYPES: Partial<Record<CertificateType, { kind: "passTypeId" | "merchantId"; name: string }>> = {
  PASS_TYPE_ID: { kind: "passTypeId", name: "pass type ID" },
  PASS_TYPE_ID_WITH_NFC: { kind: "passTypeId", name: "pass type ID" },
  APPLE_PAY: { kind: "merchantId", name: "merchant ID" },
  APPLE_PAY_MERCHANT_IDENTITY: { kind: "merchantId", name: "merchant ID" },
};

export function resolveCertificateTypes(options: Pick<CertOptions, "type" | "development" | "platform">): CertificateType[] {
  if (options.type === "DEVELOPER_ID_APPLICATION" || options.type === "DEVELOPER_ID_APPLICATION_G2") {
    // Apple's API can't filter G2 certificates separately: ask for both and
    // dedupe by id. New certificates are G2, as fastlane's cert makes them
    // (321d1b1e4).
    return ["DEVELOPER_ID_APPLICATION_G2", "DEVELOPER_ID_APPLICATION"];
  }
  if (options.type) return [options.type];

  const platform = options.platform ?? "ios";
  if (options.development) {
    return platform === "macos" ? ["MAC_APP_DEVELOPMENT"] : ["IOS_DEVELOPMENT"];
  }
  return platform === "macos"
    ? ["MAC_APP_DISTRIBUTION"]
    : ["IOS_DISTRIBUTION"];
}

/** Drop repeats: the G2 query also returns DEVELOPER_ID_APPLICATION ones. */
function uniqueById(certs: Certificate[]): Certificate[] {
  const seen = new Set<string>();
  return certs.filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
}

/** The pass type ID / merchant ID resource a certificate type is linked to, if any. */
async function resolveIdentifierResource(
  options: Pick<CertOptions, "client" | "identifier">,
  type: CertificateType
): Promise<{ kind: "passTypeId" | "merchantId"; id: string } | null> {
  const binding = IDENTIFIER_TYPES[type];
  if (!binding) return null;
  if (!options.identifier) {
    throw new Error(`Type '${type}' needs the ${binding.name} in \`identifier\``);
  }
  const resource =
    binding.kind === "passTypeId"
      ? await options.client.passTypeIds.find(options.identifier)
      : await options.client.merchantIds.find(options.identifier);
  if (!resource) {
    throw new Error(
      `Couldn't find the ${binding.name} '${options.identifier}', register it on the Developer Portal first`
    );
  }
  return { kind: binding.kind, id: resource.id };
}

async function listCertificates(
  options: Pick<CertOptions, "client" | "identifier" | "type" | "development" | "platform">
): Promise<Certificate[]> {
  const types = resolveCertificateTypes(options);
  const linked = await resolveIdentifierResource(options, types[0]);
  const filter = { certificateType: types };
  const certs = !linked
    ? await options.client.certificates.list({ filter, limit: 200 })
    : linked.kind === "passTypeId"
      ? await options.client.passTypeIds.getCertificates(linked.id, { filter })
      : await options.client.merchantIds.getCertificates(linked.id, { filter });
  return uniqueById(certs);
}

export async function findValidCertificates(
  options: Omit<CertOptions, "force">
): Promise<Certificate[]> {
  const certs = await listCertificates(options);
  const now = new Date();
  return certs.filter(
    (c) => new Date(c.attributes.expirationDate) > now
  );
}

export async function createCertificate(
  options: CertOptions
): Promise<CertResult> {
  // Check for existing valid certs unless force
  if (!options.force) {
    const existing = await findValidCertificates(options);
    if (existing.length > 0) {
      const cert = existing[0];
      const content = Buffer.from(cert.attributes.certificateContent, "base64");
      const result: CertResult = {
        certificate: cert,
        privateKey: "",
        certificateContent: content,
      };

      if (options.outputDir) {
        await mkdir(options.outputDir, { recursive: true });
        const certPath = join(options.outputDir, `${cert.id}.cer`);
        await writeFile(certPath, content);
        result.certPath = certPath;
      }

      return result;
    }
  }

  // Generate CSR and create new certificate
  const types = resolveCertificateTypes(options);
  const linked = await resolveIdentifierResource(options, types[0]);
  const { csr, privateKey, keyType } = await generateCSRForCertificateType(types[0]);

  const cert = await options.client.certificates.create({
    certificateType: types[0],
    csrContent: csr,
    ...(linked?.kind === "passTypeId" ? { passTypeId: linked.id } : {}),
    ...(linked?.kind === "merchantId" ? { merchantId: linked.id } : {}),
  });

  const content = Buffer.from(cert.attributes.certificateContent, "base64");

  const result: CertResult = {
    certificate: cert,
    privateKey,
    certificateContent: content,
  };

  // Write files if outputDir provided
  if (options.outputDir) {
    await mkdir(options.outputDir, { recursive: true });

    const certPath = join(options.outputDir, `${cert.id}.cer`);
    await writeFile(certPath, content);
    result.certPath = certPath;

    // The key is unencrypted PEM, so it is named .key — not .p12, which it
    // was before — and readable only by its owner (fastlane 8091d0e2c).
    const keyPath = join(options.outputDir, `${cert.id}.key`);
    await writeOwnerOnly(keyPath, privateKey);
    result.keyPath = keyPath;

    if (keyType === "rsa") {
      const p12Path = join(options.outputDir, `${cert.id}.p12`);
      await writeOwnerOnly(
        p12Path,
        bundleP12({
          certificate: content,
          privateKeyPem: privateKey,
          password: options.p12Password ?? "",
          friendlyName: cert.attributes.name || cert.id,
        })
      );
      result.p12Path = p12Path;
    }
  }

  // Import to keychain if on macOS
  if (options.keychainPath && process.platform === "darwin") {
    await importToKeychain(
      content,
      options.keychainPath,
      options.keychainPassword
    );
  }

  return result;
}

export async function revokeCertificate(
  client: AppStoreConnectClient,
  id: string
): Promise<void> {
  await client.certificates.revoke(id);
}

export async function downloadCertificate(
  client: AppStoreConnectClient,
  id: string
): Promise<Buffer> {
  const cert = await client.certificates.get(id);
  return Buffer.from(cert.attributes.certificateContent, "base64");
}

export async function revokeExpiredCertificates(
  options: CertOptions
): Promise<number> {
  const certs = await listCertificates(options);

  const now = new Date();
  let count = 0;
  for (const cert of certs) {
    if (new Date(cert.attributes.expirationDate) <= now) {
      try {
        await options.client.certificates.revoke(cert.id);
        count++;
      } catch {
        // Ignore revocation failures for already-revoked certs
      }
    }
  }
  return count;
}

async function importToKeychain(
  certData: Buffer,
  keychainPath: string,
  keychainPassword?: string
): Promise<void> {
  // A private directory of its own, not a guessable name in the shared tmpdir.
  const tempDir = await makeTempDir("fastnode-cert-");
  const tempCertPath = join(tempDir, "certificate.cer");
  await writeFile(tempCertPath, certData);

  try {
    const args = [
      "import",
      tempCertPath,
      "-k",
      keychainPath,
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/security",
    ];

    await execFileAsync("security", args);

    // Set partition list if keychain password provided
    if (keychainPassword) {
      await execFileAsync("security", [
        "set-key-partition-list",
        "-S",
        "apple-tool:,apple:,codesign:",
        "-s",
        "-k",
        keychainPassword,
        keychainPath,
      ]);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
