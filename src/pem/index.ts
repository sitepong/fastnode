import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, rm, chmod } from "node:fs/promises";
import { join } from "node:path";
import type { AppStoreConnectClient } from "../client/index.js";
import type { CertificateType } from "../types/index.js";
import { generateCSR } from "../cert/csr.js";
import { writeOwnerOnly, makeTempDir } from "../cert/owner-only.js";

const execFileAsync = promisify(execFile);

export type PushCertKind =
  | "development"
  | "production"
  | "website"
  | "voip"
  | "passbook";

export interface PemOptions {
  client: AppStoreConnectClient;
  bundleIdentifier: string;
  development?: boolean;
  websitePush?: boolean;
  /** Voice-over-IP push cert (Portal type code `E5D663CMZW`). */
  voipPush?: boolean;
  /** Passbook/Wallet cert (Portal type code `Y3B2F3TYSI`). */
  passbook?: boolean;
  outputDir?: string;
  p12Password?: string;
  activeDaysLimit?: number;
  force?: boolean;
  platform?: "ios" | "macos";
  generateP12?: boolean;
  savePrivateKey?: boolean;
}

export interface PemResult {
  pemPath: string;
  p12Path?: string;
  keyPath?: string;
  expiresAt: Date;
}

/**
 * Resolve the push certificate descriptor for the given options. Returns:
 * - `kind`: semantic certificate family (used in filename prefix)
 * - `portalTypeCode`: Apple Developer Portal type code (matches Fastlane's
 *   `Spaceship::Portal::Certificate` codes in certificate.rb)
 * - `ascCertificateType`: best-fit ASC `CertificateType` for the ASC API
 *   fallback path (note: push certs are really a Portal concept; the ASC
 *   cert types here only approximate the platform distinction).
 */
export function getPushCertificateType(options: {
  development?: boolean;
  websitePush?: boolean;
  voipPush?: boolean;
  passbook?: boolean;
  platform?: "ios" | "macos";
}): {
  kind: PushCertKind;
  portalTypeCode: string;
  ascCertificateType: CertificateType;
} {
  if (options.passbook) {
    return {
      kind: "passbook",
      portalTypeCode: "Y3B2F3TYSI",
      ascCertificateType: "IOS_DISTRIBUTION",
    };
  }
  if (options.voipPush) {
    return {
      kind: "voip",
      portalTypeCode: "E5D663CMZW",
      ascCertificateType: "IOS_DISTRIBUTION",
    };
  }
  if (options.websitePush) {
    return {
      kind: "website",
      portalTypeCode: "3T2ZP62QW8",
      ascCertificateType: "IOS_DISTRIBUTION",
    };
  }
  const platform = options.platform ?? "ios";
  if (platform === "macos") {
    return options.development
      ? {
          kind: "development",
          portalTypeCode: "HQ4KP3I34R", // MacDevelopmentPush
          ascCertificateType: "MAC_APP_DEVELOPMENT",
        }
      : {
          kind: "production",
          portalTypeCode: "CDZ7EMXIZ1", // MacProductionPush
          ascCertificateType: "MAC_APP_DISTRIBUTION",
        };
  }
  return options.development
    ? {
        kind: "development",
        portalTypeCode: "JKG5JZ54H7", // DevelopmentPush
        ascCertificateType: "IOS_DEVELOPMENT",
      }
    : {
        kind: "production",
        portalTypeCode: "UPV3DW712I", // ProductionPush
        ascCertificateType: "IOS_DISTRIBUTION",
      };
}

export async function createPushCertificate(
  options: PemOptions
): Promise<PemResult> {
  const outputDir = options.outputDir ?? process.cwd();
  await mkdir(outputDir, { recursive: true });

  const descriptor = getPushCertificateType(options);
  const platform = options.platform ?? "ios";
  const activeDaysLimit = options.activeDaysLimit ?? 30;
  const generateP12 = options.generateP12 !== false;
  const savePrivateKey = options.savePrivateKey !== false;
  // Mirror Fastlane pem's filename convention (manager.rb line 68):
  // `{type}_{app_identifier}_{platform}`.
  const filenameBase = `${descriptor.kind}_${options.bundleIdentifier}_${platform}`;

  // Check for existing valid push certs
  if (!options.force) {
    const existing = await options.client.certificates.list({
      filter: { certificateType: descriptor.ascCertificateType },
    });

    const now = new Date();
    const validCert = existing.find((c) => {
      const expires = new Date(c.attributes.expirationDate);
      const daysLeft = (expires.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
      return daysLeft > activeDaysLimit && c.attributes.displayName?.includes(options.bundleIdentifier);
    });

    if (validCert) {
      // Cert exists and is still valid — but we can't re-download the private key
      // Just return info about the existing cert
      return {
        pemPath: join(outputDir, `${filenameBase}.pem`),
        expiresAt: new Date(validCert.attributes.expirationDate),
      };
    }
  }

  // Generate new CSR and create cert
  const { csr, privateKey } = await generateCSR();

  const cert = await options.client.certificates.create({
    certificateType: descriptor.ascCertificateType,
    csrContent: csr,
  });

  const certDer = Buffer.from(cert.attributes.certificateContent, "base64");

  // Convert DER cert to PEM
  const certPem =
    "-----BEGIN CERTIFICATE-----\n" +
    certDer.toString("base64").match(/.{1,64}/g)!.join("\n") +
    "\n-----END CERTIFICATE-----";

  // Write combined PEM (cert + key). It carries the private key, so it, the
  // .pkey and the .p12 are readable only by their owner (fastlane 8091d0e2c).
  const pemPath = join(outputDir, `${filenameBase}.pem`);
  await writeOwnerOnly(pemPath, certPem + "\n" + privateKey);

  const result: PemResult = {
    pemPath,
    expiresAt: new Date(cert.attributes.expirationDate),
  };

  // Save private key
  if (savePrivateKey) {
    const keyPath = join(outputDir, `${filenameBase}.pkey`);
    await writeOwnerOnly(keyPath, privateKey);
    result.keyPath = keyPath;
  }

  // Generate PKCS#12
  if (generateP12) {
    const p12Path = join(outputDir, `${filenameBase}.p12`);
    const p12Password = options.p12Password ?? "";
    // The key goes to a fresh private directory, not next to the output
    // where a fixed name could be read or pre-created (fastlane ce16a0bdb).
    // The password reaches openssl through its environment, not argv.
    let tempDir: string | undefined;
    try {
      tempDir = await makeTempDir("fastnode-pem-");
      const keyTmpPath = join(tempDir, "private.key");
      await writeOwnerOnly(keyTmpPath, privateKey);
      // Created owner-only first: openssl truncates it and keeps the mode.
      await writeOwnerOnly(p12Path, "");
      await execFileAsync(
        "openssl",
        [
          "pkcs12", "-export",
          "-inkey", keyTmpPath,
          "-in", pemPath,
          "-out", p12Path,
          "-passout", "env:FASTNODE_P12_PASSWORD",
        ],
        { env: { ...process.env, FASTNODE_P12_PASSWORD: p12Password } }
      );
      await chmod(p12Path, 0o600);
      result.p12Path = p12Path;
    } catch {
      // openssl may not be available — p12 generation is optional
      await rm(p12Path, { force: true }).catch(() => {});
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return result;
}

export async function renewPushCertificate(
  options: PemOptions
): Promise<PemResult> {
  return createPushCertificate({ ...options, force: true });
}

export async function checkExpiration(options: {
  client: AppStoreConnectClient;
  bundleIdentifier: string;
  development?: boolean;
  activeDaysLimit?: number;
}): Promise<{ valid: boolean; daysLeft: number; expiresAt: Date | null }> {
  const certType: CertificateType = options.development ? "IOS_DEVELOPMENT" : "IOS_DISTRIBUTION";
  const certs = await options.client.certificates.list({
    filter: { certificateType: certType },
  });

  const now = new Date();
  const limit = options.activeDaysLimit ?? 30;

  for (const cert of certs) {
    if (cert.attributes.displayName?.includes(options.bundleIdentifier)) {
      const expires = new Date(cert.attributes.expirationDate);
      const daysLeft = (expires.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
      return { valid: daysLeft > limit, daysLeft: Math.floor(daysLeft), expiresAt: expires };
    }
  }

  return { valid: false, daysLeft: 0, expiresAt: null };
}
