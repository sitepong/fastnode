import { writeFile, chmod, mkdtemp } from "node:fs/promises";
import { writeFileSync, chmodSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

/**
 * Write a file only its owner can read (0600) — private keys, .p12 bundles
 * and PEMs that carry a key. The chmod also covers a file that already
 * existed with wider permissions, which `mode` alone does not. Mirrors
 * fastlane's `FastlaneCore::Helper.open_owner_only` (8091d0e2c).
 */
export async function writeOwnerOnly(path: string, data: string | Buffer): Promise<void> {
  await writeFile(path, data, { mode: 0o600 });
  await chmod(path, 0o600);
}

export function writeOwnerOnlySync(path: string, data: string | Buffer): void {
  writeFileSync(path, data, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * A fresh private (0700) temporary directory, instead of a predictable name
 * in the shared tmpdir (fastlane ce16a0bdb).
 */
export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export function makeTempDirSync(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
