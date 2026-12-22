import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { PilotUploadOptions, UploadResult } from "./types.js";
import { resolveTransporter, verifyJava } from "./transporter-install.js";
import { writeOwnerOnlyKey } from "../xcode/key-file.js";

/**
 * Upload a build to TestFlight via Apple's iTMSTransporter (Java).
 *
 * This path works on Linux (and macOS) and does NOT require Xcode.
 * It is the primary upload path for the ship worker LXC.
 *
 * iTMSTransporter reads the ASC API private key from a directory
 * named by API_PRIVATE_KEYS_DIR, looking for the file `AuthKey_<keyId>.p8`.
 */
export async function uploadWithTransporter(
  options: PilotUploadOptions
): Promise<UploadResult> {
  if (!existsSync(options.ipaPath)) {
    throw new Error(`File not found: ${options.ipaPath}`);
  }

  // Fail fast if Java is missing — avoids a cryptic exec error deep inside
  // Transporter. This is cheap (~20ms) and only runs once per upload.
  await verifyJava();

  const transporterBin = await resolveTransporter();

  const platform = options.platform ?? "ios";
  const timeout = options.timeout ?? 1_800_000; // 30 min

  // Write the ASC API .p8 key where iTMSTransporter will actually find it.
  //
  // Transporter does NOT reliably honor the API_PRIVATE_KEYS_DIR env var for
  // `-m upload` (observed on the Linux standalone build on the ship worker: it
  // ignored the temp dir and failed with "Could not locate the private key
  // file named either: AuthKey_<id>.p8 or ApiKey_<id>.p8"). What it always
  // searches is a fixed set of directories — chiefly `~/.appstoreconnect/
  // private_keys` — so we place the key there. API_PRIVATE_KEYS_DIR is still
  // set below as belt-and-suspenders for versions that do honor it.
  //
  // Uploads are serialized by the ship worker (one build at a time), and the
  // filename is keyed by keyId, so there is no cross-upload collision. We clean
  // up only the file we wrote, never the shared directory — and a key that was
  // already there belongs to the user, so it is left in place (fastlane d947ab97d).
  //
  // The directory is created 0700 and the key is 0600 even when it already
  // existed: other users on the host must not read it.
  const keyDir = join(homedir(), ".appstoreconnect", "private_keys");
  await mkdir(keyDir, { recursive: true, mode: 0o700 });
  const keyPath = join(keyDir, `AuthKey_${options.apiKeyId}.p8`);
  const keyExisted = existsSync(keyPath);
  await writeOwnerOnlyKey(keyPath, options.apiPrivateKey);
  const removeKey = async () => {
    if (!keyExisted) await rm(keyPath, { force: true }).catch(() => {});
  };

  return new Promise<UploadResult>((resolve) => {
    const args = [
      "-m", "upload",
      "-assetFile", options.ipaPath,
      "-apiKey", options.apiKeyId,
      "-apiIssuer", options.apiIssuerId,
      // WONoPause prevents the JVM from waiting on stdin in non-TTY
      // environments (CI, LaunchAgent) where it would hang forever.
      "-WONoPause", "true",
    ];

    // On Linux, iTMSTransporter cannot run the software-analysis phase that
    // inspects the Mach-O binary, so it needs a pre-generated AppStoreInfo.plist
    // supplied via -assetDescription (created on the macOS build runner). We pass
    // an absolute path because transporter otherwise resolves the descriptor
    // relative to its own install dir, not the cwd.
    if (options.assetDescriptionPath) {
      args.push("-assetDescription", options.assetDescriptionPath);
    }

    // Transporter distinguishes iOS vs macOS/tvOS via a -bundleType flag
    // on some code paths. For standard IPAs the protocol is platform-aware
    // via the asset itself, so we only pass the hint when it's non-default.
    if (platform !== "ios") {
      args.push("-bundleType", platform);
    }

    const child = spawn(transporterBin, args, {
      env: {
        ...process.env,
        API_PRIVATE_KEYS_DIR: keyDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, timeout);

    const onData = (data: Buffer) => {
      const chunk = data.toString();
      output += chunk;
      options.onOutput?.(chunk);
    };

    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    child.on("close", async (code) => {
      clearTimeout(timer);
      await removeKey();
      resolve({ success: code === 0, output, backend: "transporter" });
    });

    child.on("error", async (err) => {
      clearTimeout(timer);
      await removeKey();
      resolve({
        success: false,
        output: output + `\nProcess error: ${err.message}`,
        backend: "transporter",
      });
    });
  });
}
