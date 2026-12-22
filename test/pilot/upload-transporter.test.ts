import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";

// ── Mock child_process ────────────────────────────────────────────────────

let spawnMock: ReturnType<typeof vi.fn>;

vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

// ── Mock fs for existsSync ────────────────────────────────────────────────

let existsSyncMock: ReturnType<typeof vi.fn>;

vi.mock("node:fs", () => ({
  existsSync: (...args: unknown[]) => existsSyncMock(...args),
}));

// ── Mock fs/promises ──────────────────────────────────────────────────────

const writeFileMock = vi.fn().mockResolvedValue(undefined);
const mkdirMock = vi.fn().mockResolvedValue(undefined);
const rmMock = vi.fn().mockResolvedValue(undefined);
const chmodMock = vi.fn().mockResolvedValue(undefined);

vi.mock("node:fs/promises", () => ({
  chmod: (...args: unknown[]) => chmodMock(...args),
  writeFile: (...args: unknown[]) => writeFileMock(...args),
  mkdir: (...args: unknown[]) => mkdirMock(...args),
  rm: (...args: unknown[]) => rmMock(...args),
}));

// The key is written to the canonical ~/.appstoreconnect/private_keys dir that
// iTMSTransporter always searches (it ignores API_PRIVATE_KEYS_DIR on Linux).
vi.mock("node:os", () => ({
  homedir: () => "/home/testuser",
  tmpdir: () => "/tmp",
}));
const KEYS_DIR = "/home/testuser/.appstoreconnect/private_keys";

import { uploadWithTransporter } from "../../src/pilot/upload-transporter.js";

function createFakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  return child;
}

describe("uploadWithTransporter", () => {
  const ORIGINAL_ENV = process.env.ITMSTRANSPORTER_BIN;

  beforeEach(() => {
    vi.clearAllMocks();
    existsSyncMock = vi.fn((p: string) => !String(p).endsWith(".p8"));
    spawnMock = vi.fn();
    chmodMock.mockResolvedValue(undefined);
    mkdirMock.mockResolvedValue(undefined);
    writeFileMock.mockResolvedValue(undefined);
    rmMock.mockResolvedValue(undefined);
    // Point transporter resolver at a fake binary so we don't hit real disk
    process.env.ITMSTRANSPORTER_BIN = "/usr/local/bin/iTMSTransporter";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (ORIGINAL_ENV === undefined) delete process.env.ITMSTRANSPORTER_BIN;
    else process.env.ITMSTRANSPORTER_BIN = ORIGINAL_ENV;
  });

  it("throws when ipa file does not exist", async () => {
    existsSyncMock.mockReturnValue(false);

    await expect(
      uploadWithTransporter({
        ipaPath: "/nonexistent/app.ipa",
        apiKeyId: "KEY",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "fake-key",
      })
    ).rejects.toThrow("File not found");
  });

  it("resolves with success when transporter exits 0", async () => {
    // Two spawn calls: first for `java -version`, second for iTMSTransporter
    const javaChild = createFakeChild();
    const itmsChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild).mockReturnValueOnce(itmsChild);

    const promise = uploadWithTransporter({
      ipaPath: "/path/to/app.ipa",
      apiKeyId: "KEY",
      apiIssuerId: "ISSUER",
      apiPrivateKey: "-----BEGIN PRIVATE KEY-----",
    });

    // First: java -version succeeds
    await new Promise((r) => setTimeout(r, 10));
    javaChild.stderr.emit("data", Buffer.from('openjdk version "17.0.8"'));
    javaChild.emit("close", 0);

    // Then: iTMSTransporter succeeds
    await new Promise((r) => setTimeout(r, 10));
    itmsChild.stdout.emit("data", Buffer.from("Package Summary: 1 package(s) were uploaded successfully"));
    itmsChild.emit("close", 0);

    const result = await promise;
    expect(result.success).toBe(true);
    expect(result.backend).toBe("transporter");
    expect(result.output).toContain("uploaded successfully");
  });

  it("resolves with failure and preserves transporter output on non-zero exit", async () => {
    const javaChild = createFakeChild();
    const itmsChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild).mockReturnValueOnce(itmsChild);

    const promise = uploadWithTransporter({
      ipaPath: "/path/to/app.ipa",
      apiKeyId: "KEY",
      apiIssuerId: "ISSUER",
      apiPrivateKey: "fake",
    });

    await new Promise((r) => setTimeout(r, 10));
    javaChild.emit("close", 0);

    await new Promise((r) => setTimeout(r, 10));
    itmsChild.stderr.emit(
      "data",
      Buffer.from(
        "CHANGE UPLOAD STATE TO COMPLETE (UPLOADING ASSET DESCRIPTION): received status code 500"
      )
    );
    itmsChild.emit("close", 1);

    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.backend).toBe("transporter");
    expect(result.output).toContain("CHANGE UPLOAD STATE TO COMPLETE");
  });

  it("uses -m upload and ASC API key arguments", async () => {
    const javaChild = createFakeChild();
    const itmsChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild).mockReturnValueOnce(itmsChild);

    const promise = uploadWithTransporter({
      ipaPath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISSUER-UUID",
      apiPrivateKey: "fake",
    });

    await new Promise((r) => setTimeout(r, 10));
    javaChild.emit("close", 0);

    await new Promise((r) => setTimeout(r, 10));
    itmsChild.emit("close", 0);
    await promise;

    // Second spawn call is iTMSTransporter
    const itmsArgs = spawnMock.mock.calls[1][1] as string[];
    expect(itmsArgs).toContain("-m");
    expect(itmsArgs).toContain("upload");
    expect(itmsArgs).toContain("-assetFile");
    expect(itmsArgs).toContain("/path/to/app.ipa");
    expect(itmsArgs).toContain("-apiKey");
    expect(itmsArgs).toContain("KEY123");
    expect(itmsArgs).toContain("-apiIssuer");
    expect(itmsArgs).toContain("ISSUER-UUID");
    expect(itmsArgs).toContain("-WONoPause");
  });

  it("sets API_PRIVATE_KEYS_DIR env var for transporter", async () => {
    const javaChild = createFakeChild();
    const itmsChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild).mockReturnValueOnce(itmsChild);

    const promise = uploadWithTransporter({
      ipaPath: "/path/to/app.ipa",
      apiKeyId: "KEY",
      apiIssuerId: "ISSUER",
      apiPrivateKey: "fake",
    });

    await new Promise((r) => setTimeout(r, 10));
    javaChild.emit("close", 0);
    await new Promise((r) => setTimeout(r, 10));
    itmsChild.emit("close", 0);
    await promise;

    const itmsOptions = spawnMock.mock.calls[1][2] as { env: Record<string, string> };
    expect(itmsOptions.env.API_PRIVATE_KEYS_DIR).toBe(KEYS_DIR);
  });

  it("throws if java is missing", async () => {
    const javaChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild);

    const promise = uploadWithTransporter({
      ipaPath: "/path/to/app.ipa",
      apiKeyId: "KEY",
      apiIssuerId: "ISSUER",
      apiPrivateKey: "fake",
    });

    await new Promise((r) => setTimeout(r, 10));
    javaChild.emit("error", new Error("spawn java ENOENT"));

    await expect(promise).rejects.toThrow(/java not found on PATH/);
  });

  it("cleans up only the key file it wrote (not the shared dir)", async () => {
    const javaChild = createFakeChild();
    const itmsChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild).mockReturnValueOnce(itmsChild);

    const promise = uploadWithTransporter({
      ipaPath: "/path/to/app.ipa",
      apiKeyId: "KEY",
      apiIssuerId: "ISSUER",
      apiPrivateKey: "fake",
    });

    await new Promise((r) => setTimeout(r, 10));
    javaChild.emit("close", 0);
    await new Promise((r) => setTimeout(r, 10));
    itmsChild.emit("close", 0);
    await promise;

    expect(rmMock).toHaveBeenCalledWith(
      `${KEYS_DIR}/AuthKey_KEY.p8`,
      expect.objectContaining({ force: true })
    );
  });
});

describe("uploadWithTransporter key file (fastlane d947ab97d)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    existsSyncMock = vi.fn((p: string) => !String(p).endsWith(".p8"));
    spawnMock = vi.fn();
    mkdirMock.mockResolvedValue(undefined);
    writeFileMock.mockResolvedValue(undefined);
    rmMock.mockResolvedValue(undefined);
    chmodMock.mockResolvedValue(undefined);
    process.env.ITMSTRANSPORTER_BIN = "/usr/local/bin/iTMSTransporter";
  });

  async function run() {
    const javaChild = createFakeChild();
    const itmsChild = createFakeChild();
    spawnMock.mockReturnValueOnce(javaChild).mockReturnValueOnce(itmsChild);
    const promise = uploadWithTransporter({ ipaPath: "/a.ipa", apiKeyId: "KEY", apiIssuerId: "ISS", apiPrivateKey: "fake" });
    await new Promise((r) => setTimeout(r, 10));
    javaChild.emit("close", 0);
    await new Promise((r) => setTimeout(r, 10));
    itmsChild.emit("close", 0);
    return promise;
  }

  it("creates private_keys 0700 and writes the key 0600, chmod'ing it after", async () => {
    await run();
    expect(mkdirMock).toHaveBeenCalledWith(KEYS_DIR, { recursive: true, mode: 0o700 });
    expect(writeFileMock).toHaveBeenCalledWith(`${KEYS_DIR}/AuthKey_KEY.p8`, "fake", { mode: 0o600 });
    expect(chmodMock).toHaveBeenCalledWith(`${KEYS_DIR}/AuthKey_KEY.p8`, 0o600);
  });

  it("leaves a key that was already there (it is the user's)", async () => {
    existsSyncMock = vi.fn().mockReturnValue(true);
    await run();
    expect(rmMock).not.toHaveBeenCalled();
  });
});
