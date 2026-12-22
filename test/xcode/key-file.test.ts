import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, readFile, stat, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  rewrapPem,
  writeOwnerOnlyKey,
  altoolCredentialArgs,
  altoolUploadSucceeded,
} from "../../src/xcode/key-file.js";

const BODY = "A".repeat(64) + "B".repeat(64) + "C".repeat(10);

describe("rewrapPem (fastlane ad77a1b2f)", () => {
  it("rewraps a single-line body at 64 characters", () => {
    const key = `-----BEGIN PRIVATE KEY-----\n${BODY}\n-----END PRIVATE KEY-----`;
    expect(rewrapPem(key)).toBe(
      `-----BEGIN PRIVATE KEY-----\n${"A".repeat(64)}\n${"B".repeat(64)}\n${"C".repeat(10)}\n-----END PRIVATE KEY-----\n`
    );
  });

  it("rewraps a key collapsed onto one line, CRLF and stray spaces included", () => {
    const key = `-----BEGIN PRIVATE KEY----- ${BODY.slice(0, 70)} ${BODY.slice(70)}\r\n-----END PRIVATE KEY-----\r\n`;
    expect(rewrapPem(key).split("\n")).toEqual([
      "-----BEGIN PRIVATE KEY-----", "A".repeat(64), "B".repeat(64), "C".repeat(10), "-----END PRIVATE KEY-----", "",
    ]);
  });

  it("leaves an already wrapped key with the same lines", () => {
    const key = `-----BEGIN PRIVATE KEY-----\n${"A".repeat(64)}\n${"B".repeat(20)}\n-----END PRIVATE KEY-----\n`;
    expect(rewrapPem(key)).toBe(key);
  });

  it("returns anything that is not one PEM block unchanged", () => {
    expect(rewrapPem("not a key")).toBe("not a key");
  });
});

describe("writeOwnerOnlyKey (fastlane d947ab97d / 8091d0e2c)", () => {
  let dir: string | undefined;
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it("writes the key 0600, even over an existing 0644 file", async () => {
    dir = await mkdtemp(join(tmpdir(), "fastnode-keyfile-test-"));
    const path = join(dir, "AuthKey_X.p8");
    await writeFile(path, "old");
    await chmod(path, 0o644);
    await writeOwnerOnlyKey(path, `-----BEGIN PRIVATE KEY-----\n${BODY}\n-----END PRIVATE KEY-----`);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await readFile(path, "utf-8")).split("\n")[1]).toBe("A".repeat(64));
  });
});

describe("altoolCredentialArgs (fastlane 9e09d5f59)", () => {
  it("passes the issuer for a team key", () => {
    expect(altoolCredentialArgs("KEY", "ISS")).toEqual(["--apiKey", "KEY", "--apiIssuer", "ISS"]);
  });
  it("uses the key id as placeholder issuer and --api-key-subject user for an individual key", () => {
    const expected = ["--apiKey", "KEY", "--apiIssuer", "KEY", "--api-key-subject", "user"];
    expect(altoolCredentialArgs("KEY")).toEqual(expected);
    expect(altoolCredentialArgs("KEY", "")).toEqual(expected);
    expect(altoolCredentialArgs("KEY", "  ")).toEqual(expected);
  });
});

describe("altoolUploadSucceeded (fastlane 7372178e6)", () => {
  it("accepts exit 0, or a non-zero exit whose output says the upload succeeded", () => {
    expect(altoolUploadSucceeded(0, "")).toBe(true);
    expect(altoolUploadSucceeded(1, "... UPLOAD SUCCEEDED with no errors ...")).toBe(true);
    expect(altoolUploadSucceeded(-1, "UPLOAD FAILED")).toBe(false);
    expect(altoolUploadSucceeded(null, "")).toBe(false);
  });
});
