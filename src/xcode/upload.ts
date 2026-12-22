import { spawn } from "node:child_process";
import { unlink, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { requireMacOS } from "./platform.js";
import { altoolCredentialArgs, altoolUploadSucceeded, writeOwnerOnlyKey } from "./key-file.js";

export async function uploadWithAltool(options: {
  filePath: string;
  apiKeyId: string;
  /** Omit (or pass empty) for an individual API key. */
  apiIssuerId?: string;
  apiPrivateKey?: string;
  apiKeyPath?: string;
  platform?: string;
  onOutput?: (chunk: string) => void;
}): Promise<{ success: boolean; output: string }> {
  requireMacOS("altool upload");

  // Write temp .p8 if private key content provided
  let keyDir: string | undefined;
  if (options.apiPrivateKey && !options.apiKeyPath) {
    // mkdtemp creates the directory 0700; the key itself is written 0600.
    keyDir = await mkdtemp(join(tmpdir(), "fastnode-altool-"));
    const keyPath = join(keyDir, `AuthKey_${options.apiKeyId}.p8`);
    await writeOwnerOnlyKey(keyPath, options.apiPrivateKey);
  }

  const args = [
    "altool",
    "--upload-app",
    "-f", options.filePath,
    "-t", options.platform ?? "ios",
    ...altoolCredentialArgs(options.apiKeyId, options.apiIssuerId),
  ];

  const env = { ...process.env };
  if (keyDir) {
    env.API_PRIVATE_KEYS_DIR = keyDir;
  }

  return new Promise<{ success: boolean; output: string }>((resolve) => {
    const child = spawn("xcrun", args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";

    child.stdout.on("data", (data: Buffer) => {
      const chunk = data.toString();
      output += chunk;
      options.onOutput?.(chunk);
    });

    child.stderr.on("data", (data: Buffer) => {
      const chunk = data.toString();
      output += chunk;
      options.onOutput?.(chunk);
    });

    child.on("close", async (code) => {
      if (keyDir) {
        const keyPath = join(keyDir, `AuthKey_${options.apiKeyId}.p8`);
        await unlink(keyPath).catch(() => {});
        await rm(keyDir, { recursive: true, force: true }).catch(() => {});
      }
      resolve({ success: altoolUploadSucceeded(code, output), output });
    });
  });
}
