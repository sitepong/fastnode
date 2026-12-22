import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { requireMacOS } from "./platform.js";

const execFileAsync = promisify(execFile);

/**
 * Apple's WWDR and Developer ID intermediate certificates, as fastlane lists them
 * in fastlane_core/cert_checker.rb: SHA-256 of the DER and the expiry date the
 * pin fixes (fastlane 6eefb4be0, d25e8d972, 95ef11a6b).
 */
export interface WwdrCertificate {
  alias: string;
  sha256: string;
  expiresAt: Date;
  url: string;
}

export const WWDRCA_CERTIFICATES: readonly WwdrCertificate[] = [
  { alias: "G2", sha256: "9ed4b3b88c6a339cf1387895bda9ca6ea31a6b5ce9edf7511845923b0c8ac94c", expiresAt: new Date(Date.UTC(2029, 4, 6, 23, 43, 24)), url: "https://www.apple.com/certificateauthority/AppleWWDRCAG2.cer" },
  { alias: "G3", sha256: "dcf21878c77f4198e4b4614f03d696d89c66c66008d4244e1b99161aac91601f", expiresAt: new Date(Date.UTC(2030, 1, 20)), url: "https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer" },
  { alias: "G4", sha256: "ea4757885538dd8cb59ff4556f676087d83c85e70902c122e42c0808b5bce14c", expiresAt: new Date(Date.UTC(2030, 11, 10)), url: "https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer" },
  { alias: "G5", sha256: "53fd008278e5a595fe1e908ae9c5e5675f26243264a5a6438c023e3ce2870760", expiresAt: new Date(Date.UTC(2030, 11, 10)), url: "https://www.apple.com/certificateauthority/AppleWWDRCAG5.cer" },
  { alias: "G6", sha256: "bdd4ed6e74691f0c2bfd01be0296197af1379e0418e2d300efa9c3bef642ca30", expiresAt: new Date(Date.UTC(2036, 2, 19)), url: "https://www.apple.com/certificateauthority/AppleWWDRCAG6.cer" },
  { alias: "DEV-ID-G1", sha256: "7afc9d01a62f03a2de9637936d4afe68090d2de18d03f29c88cfb0b1ba63587f", expiresAt: new Date(Date.UTC(2027, 1, 1, 22, 12, 15)), url: "https://www.apple.com/certificateauthority/DeveloperIDCA.cer" },
  { alias: "DEV-ID-G2", sha256: "f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a", expiresAt: new Date(Date.UTC(2031, 8, 17)), url: "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer" },
];

/** SHA-256 (hex) of a certificate's DER, whether the bytes are DER or PEM. */
export function certificateSha256(bytes: Buffer): string {
  const der = Buffer.from(new X509Certificate(bytes).raw);
  return createHash("sha256").update(der).digest("hex");
}

/**
 * Download each unexpired WWDR intermediate into a private temp directory,
 * check it against its pinned SHA-256 and import only a match. An expired one
 * is skipped before downloading. Returns the aliases imported. Never throws:
 * a missing intermediate shows up later as a codesign error, as before.
 */
export async function installWwdrCertificates(
  keychainPath: string,
  options: { now?: Date; onLog?: (msg: string) => void; certificates?: readonly WwdrCertificate[] } = {}
): Promise<string[]> {
  const now = options.now ?? new Date();
  const certificates = options.certificates ?? WWDRCA_CERTIFICATES;
  const log = options.onLog ?? (() => {});
  const installed: string[] = [];
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "fastnode-wwdr-"));
    for (const cert of certificates) {
      if (cert.expiresAt <= now) {
        log(`Not installing WWDR certificate '${cert.alias}': it expired on ${cert.expiresAt.toISOString().slice(0, 10)}`);
        continue;
      }
      const file = join(dir, `${cert.alias}.cer`);
      try {
        await execFileAsync("curl", ["-sfLo", file, cert.url]);
        let sha256: string;
        try {
          sha256 = certificateSha256(await readFile(file));
        } catch {
          log(`Not installing WWDR certificate '${cert.alias}': the download from ${cert.url} is not a certificate`);
          continue;
        }
        if (sha256.toLowerCase() !== cert.sha256.toLowerCase()) {
          log(`Not installing WWDR certificate '${cert.alias}': the download from ${cert.url} is not the certificate expected (SHA-256 ${sha256})`);
          continue;
        }
        try {
          await execFileAsync("security", ["import", file, "-k", keychainPath, "-T", "/usr/bin/codesign"]);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes("already exists")) throw err;
        }
        installed.push(cert.alias);
      } catch (err: unknown) {
        log(`Could not install WWDR certificate '${cert.alias}': ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return installed;
}

export interface KeychainHandle {
  path: string;
  password: string;
  cleanup(): Promise<void>;
}

export async function createKeychain(options: {
  name: string;
  password?: string;
  onLog?: (msg: string) => void;
}): Promise<KeychainHandle> {
  requireMacOS("keychain");

  const password = options.password ?? randomBytes(16).toString("hex");
  const keychainName = `${options.name}.keychain-db`;
  const keychainPath = join(homedir(), "Library", "Keychains", keychainName);

  await execFileAsync("security", ["create-keychain", "-p", password, keychainPath]);
  // No flags: clears both the sleep lock and the idle timeout.
  //
  // "-lut 21600" locks the keychain when the system sleeps, which on a laptop
  // build host means any sleep part way through a build makes every codesign
  // after it fail with errSecInternalComponent — a failure that reads as a
  // certificate problem and is not one. A keychain created per build and torn
  // down after has nothing to gain from locking while that build still runs.
  // servers/build/src/keychain.ts carried the same line; this is the same fix.
  await execFileAsync("security", ["set-keychain-settings", keychainPath]);
  await execFileAsync("security", ["unlock-keychain", "-p", password, keychainPath]);

  // Add to search list
  const { stdout: currentList } = await execFileAsync("security", ["list-keychains", "-d", "user"]);
  const keychains = currentList.split("\n").map((k) => k.trim().replace(/"/g, "")).filter(Boolean);
  const searchList = [keychainPath, ...keychains];
  if (!searchList.includes("/Library/Keychains/System.keychain")) {
    searchList.push("/Library/Keychains/System.keychain");
  }
  await execFileAsync("security", ["list-keychains", "-d", "user", "-s", ...searchList]);

  // Download, verify and import the WWDR intermediates (non-fatal)
  await installWwdrCertificates(keychainPath, { onLog: options.onLog }).catch(() => []);

  return {
    path: keychainPath,
    password,
    cleanup: () => cleanupKeychain({ path: keychainPath, password, cleanup: async () => {} }),
  };
}

export async function importCertificate(
  keychainPath: string,
  certPath: string,
  password?: string
): Promise<void> {
  requireMacOS("keychain");

  const isCer = certPath.endsWith(".cer") || certPath.endsWith(".pem");
  const args = isCer
    ? ["import", certPath, "-k", keychainPath, "-T", "/usr/bin/codesign", "-T", "/usr/bin/security"]
    : ["import", certPath, "-k", keychainPath, "-P", password ?? "", "-T", "/usr/bin/codesign", "-T", "/usr/bin/security"];

  try {
    await execFileAsync("security", args);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("already exists")) throw err;
  }
}

export async function installProfile(
  profilePath: string,
  uuid: string
): Promise<string> {
  const profilesDir = join(homedir(), "Library", "MobileDevice", "Provisioning Profiles");
  await mkdir(profilesDir, { recursive: true });
  const dest = join(profilesDir, `${uuid}.mobileprovision`);
  await copyFile(profilePath, dest);
  return dest;
}

export async function cleanupKeychain(handle: KeychainHandle): Promise<void> {
  try {
    await execFileAsync("security", ["delete-keychain", handle.path]);
  } catch {
    // Keychain may already be deleted
  }
}
