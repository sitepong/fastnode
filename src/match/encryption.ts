import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes, createHash } from "node:crypto";
import { readFile, writeFile, readdir, stat, chmod } from "node:fs/promises";
import { join, extname } from "node:path";

const V2_PREFIX = "match_encrypted_v2__";
const V1_PREFIX = "Salted__";
const PBKDF2_ITERATIONS = 10_000;
const PBKDF2_HASH = "sha256";
const PBKDF2_KEY_LEN = 32 + 12 + 24; // key(32) + iv(12) + authData(24) = 68

// `.key` is the unencrypted PEM private key cert writes next to a `.p12`.
const ENCRYPTABLE_EXTENSIONS = [".cer", ".p12", ".mobileprovision", ".provisionprofile", ".pkey", ".pem", ".key"];

// ── V2: AES-256-GCM with PBKDF2 ───────────────────────────────────────────

export function encryptV2(data: Buffer, password: string): Buffer {
  const salt = randomBytes(8);
  const derived = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_LEN, PBKDF2_HASH);
  const key = derived.subarray(0, 32);
  const iv = derived.subarray(32, 44);
  const authData = derived.subarray(44, 68);

  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(authData);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes

  // Format: prefix + salt(8) + authTag(16) + ciphertext
  const prefix = Buffer.from(V2_PREFIX, "utf-8");
  const result = Buffer.concat([prefix, salt, authTag, encrypted]);
  return Buffer.from(result.toString("base64"));
}

export function decryptV2(data: Buffer, password: string): Buffer {
  const raw = Buffer.from(data.toString("utf-8"), "base64");
  const prefixLen = Buffer.from(V2_PREFIX, "utf-8").length;

  const salt = raw.subarray(prefixLen, prefixLen + 8);
  const authTag = raw.subarray(prefixLen + 8, prefixLen + 24);
  const ciphertext = raw.subarray(prefixLen + 24);

  const derived = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, PBKDF2_KEY_LEN, PBKDF2_HASH);
  const key = derived.subarray(0, 32);
  const iv = derived.subarray(32, 44);
  const authData = derived.subarray(44, 68);

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(authData);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// ── V1: AES-256-CBC (legacy, decrypt only) ─────────────────────────────────

function evpBytesToKey(
  password: string,
  salt: Buffer,
  keyLen: number,
  ivLen: number,
  hashAlg: string
): { key: Buffer; iv: Buffer } {
  const target = keyLen + ivLen;
  const result: Buffer[] = [];
  let total = 0;
  let prev = Buffer.alloc(0);

  while (total < target) {
    const input = Buffer.concat([prev, Buffer.from(password, "utf-8"), salt]);
    prev = createHash(hashAlg).update(input).digest();
    result.push(prev);
    total += prev.length;
  }

  const derived = Buffer.concat(result);
  return {
    key: derived.subarray(0, keyLen),
    iv: derived.subarray(keyLen, keyLen + ivLen),
  };
}

export function decryptV1(data: Buffer, password: string): Buffer {
  const raw = Buffer.from(data.toString("utf-8"), "base64");
  const saltHeader = raw.subarray(0, 8).toString("utf-8");

  if (saltHeader !== V1_PREFIX) {
    throw new Error("Invalid V1 encrypted data: missing Salted__ header");
  }

  const salt = raw.subarray(8, 16);
  const ciphertext = raw.subarray(16);

  // Try MD5 first (original OpenSSL default), then SHA256
  for (const hashAlg of ["md5", "sha256"]) {
    try {
      const { key, iv } = evpBytesToKey(password, salt, 32, 16, hashAlg);
      const decipher = createDecipheriv("aes-256-cbc", key, iv);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      continue;
    }
  }

  throw new Error("Failed to decrypt V1 data with both MD5 and SHA256");
}

// ── Auto-detect and decrypt ────────────────────────────────────────────────

export function decrypt(data: Buffer, password: string): Buffer {
  const str = data.toString("utf-8");
  const decoded = Buffer.from(str, "base64").toString("utf-8");

  if (decoded.startsWith(V2_PREFIX)) {
    return decryptV2(data, password);
  }
  if (decoded.startsWith(V1_PREFIX)) {
    return decryptV1(data, password);
  }
  // Try V2 first, then V1
  try {
    return decryptV2(data, password);
  } catch {
    return decryptV1(data, password);
  }
}

export function encrypt(data: Buffer, password: string): Buffer {
  return encryptV2(data, password);
}

// ── File-level operations ──────────────────────────────────────────────────

function isEncryptable(filePath: string): boolean {
  return ENCRYPTABLE_EXTENSIONS.includes(extname(filePath).toLowerCase());
}

/** Files that carry a private key once decrypted. */
function holdsPrivateKey(filePath: string): boolean {
  return [".p12", ".pkey", ".pem", ".key"].includes(extname(filePath).toLowerCase());
}

export async function decryptFiles(dir: string, password: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await decryptFiles(fullPath, password);
    } else if (isEncryptable(fullPath)) {
      const data = await readFile(fullPath);
      try {
        const decrypted = decrypt(data, password);
        if (holdsPrivateKey(fullPath)) {
          // Decrypted keys are readable only by their owner (fastlane 8091d0e2c).
          // chmod first, so the plaintext never sits under wider permissions.
          await chmod(fullPath, 0o600);
          await writeFile(fullPath, decrypted, { mode: 0o600 });
        } else {
          await writeFile(fullPath, decrypted);
        }
      } catch {
        // File may not be encrypted, skip
      }
    }
  }
}

export async function encryptFiles(dir: string, password: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await encryptFiles(fullPath, password);
    } else if (isEncryptable(fullPath)) {
      const data = await readFile(fullPath);
      const encrypted = encrypt(data, password);
      await writeFile(fullPath, encrypted);
    }
  }
}
