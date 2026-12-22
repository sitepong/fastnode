import { chmod, writeFile } from "node:fs/promises";

/**
 * Re-wrap a PEM whose base64 body arrived on one line (a CI secret, a JSON key
 * file) at 64 characters per line. OpenSSL parses either, but altool,
 * iTMSTransporter and notarytool read the file themselves.
 * Port of fastlane ad77a1b2f (Token#write_key_to_file). Anything that is not a
 * single PEM block is returned unchanged.
 */
export function rewrapPem(key: string): string {
  const match = key.match(/^\s*(-----BEGIN [^-]+-----)\s*([A-Za-z0-9+/=\s]+?)\s*(-----END [^-]+-----)\s*$/);
  if (!match) return key;
  const [, header, body, footer] = match;
  const wrapped = body.replace(/\s+/g, "").match(/.{1,64}/g)?.join("\n") ?? "";
  return `${header}\n${wrapped}\n${footer}\n`;
}

/**
 * Write an App Store Connect .p8 key readable by its owner only: created 0600,
 * and chmod'ed after the write so a key file that already existed is 0600 too.
 * Port of fastlane d947ab97d / 8091d0e2c (Helper.open_owner_only).
 */
export async function writeOwnerOnlyKey(path: string, key: string): Promise<void> {
  await writeFile(path, rewrapPem(key), { mode: 0o600 });
  await chmod(path, 0o600);
}

/**
 * altool credential flags. Individual keys (no issuer) still need a non-empty
 * --apiIssuer, so fastlane passes the key id as a placeholder and adds
 * `--api-key-subject user` (fastlane 9e09d5f59).
 */
export function altoolCredentialArgs(keyId: string, issuerId?: string | null): string[] {
  const issuer = issuerId?.trim();
  if (issuer) return ["--apiKey", keyId, "--apiIssuer", issuer];
  return ["--apiKey", keyId, "--apiIssuer", keyId, "--api-key-subject", "user"];
}

/** altool can exit non-zero after a successful upload (fastlane 7372178e6). */
export function altoolUploadSucceeded(code: number | null, output: string): boolean {
  return code === 0 || output.includes("UPLOAD SUCCEEDED with no errors");
}
