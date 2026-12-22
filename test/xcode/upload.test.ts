import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";

// Mock modules
vi.mock("node:fs/promises", () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  chmod: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  unlink: vi.fn().mockResolvedValue(undefined),
  mkdtemp: vi.fn().mockResolvedValue("/tmp/fastnode-altool-XXXX"),
}));

vi.mock("../../src/xcode/platform.js", () => ({
  requireMacOS: vi.fn(),
}));

// Create a factory for mock spawn processes
function createMockProcess(exitCode: number, stdoutData?: string, stderrData?: string) {
  const proc = new EventEmitter() as any;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdin = null;

  // Emit data on next tick so the listeners get attached first
  process.nextTick(() => {
    if (stdoutData) proc.stdout.emit("data", Buffer.from(stdoutData));
    if (stderrData) proc.stderr.emit("data", Buffer.from(stderrData));
    proc.emit("close", exitCode);
  });

  return proc;
}

let spawnMock: ReturnType<typeof vi.fn>;

vi.mock("node:child_process", () => ({
  spawn: (...args: any[]) => spawnMock(...args),
}));

import { uploadWithAltool } from "../../src/xcode/upload.js";
import { writeFile, mkdtemp } from "node:fs/promises";

const mockWriteFile = vi.mocked(writeFile);
const mockMkdtemp = vi.mocked(mkdtemp);

describe("uploadWithAltool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnMock = vi.fn();
    mockMkdtemp.mockResolvedValue("/tmp/fastnode-altool-XXXX" as any);
  });

  it("returns success when altool exits with code 0", async () => {
    spawnMock.mockReturnValue(createMockProcess(0, "No errors uploading"));

    const result = await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
      apiKeyPath: "/path/to/key.p8",
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain("No errors uploading");
  });

  it("returns failure when altool exits with non-zero code", async () => {
    spawnMock.mockReturnValue(createMockProcess(1, "", "Error: upload failed"));

    const result = await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
    });

    expect(result.success).toBe(false);
    expect(result.output).toContain("Error: upload failed");
  });

  it("spawns xcrun with correct arguments", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));

    await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
      apiKeyPath: "/key.p8",
      platform: "macos",
    });

    expect(spawnMock).toHaveBeenCalledWith(
      "xcrun",
      [
        "altool",
        "--upload-app",
        "-f", "/path/to/app.ipa",
        "-t", "macos",
        "--apiKey", "KEY123",
        "--apiIssuer", "ISS456",
      ],
      expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"] })
    );
  });

  it("defaults platform to ios", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));

    await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
    });

    const args = spawnMock.mock.calls[0][1];
    expect(args).toContain("-t");
    const tIdx = args.indexOf("-t");
    expect(args[tIdx + 1]).toBe("ios");
  });

  it("creates temp key file when apiPrivateKey is provided without apiKeyPath", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));

    await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
      apiPrivateKey: "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----",
    });

    expect(mockMkdtemp).toHaveBeenCalled();
    expect(mockWriteFile).toHaveBeenCalledWith(
      "/tmp/fastnode-altool-XXXX/AuthKey_KEY123.p8",
      "-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n",
      { mode: 0o600 }
    );

    // Check env has API_PRIVATE_KEYS_DIR
    const spawnEnv = spawnMock.mock.calls[0][2].env;
    expect(spawnEnv.API_PRIVATE_KEYS_DIR).toBe("/tmp/fastnode-altool-XXXX");
  });

  it("does not create temp key when apiKeyPath is provided", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));

    await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
      apiPrivateKey: "FAKEKEY",
      apiKeyPath: "/existing/key.p8",
    });

    expect(mockMkdtemp).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
  });

  it("does not set API_PRIVATE_KEYS_DIR when no temp key created", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));

    await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
      apiKeyPath: "/existing/key.p8",
    });

    const spawnEnv = spawnMock.mock.calls[0][2].env;
    expect(spawnEnv.API_PRIVATE_KEYS_DIR).toBeUndefined();
  });

  it("calls onOutput with stdout and stderr chunks", async () => {
    spawnMock.mockReturnValue(createMockProcess(0, "stdout-data", "stderr-data"));

    const chunks: string[] = [];
    await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
      onOutput: (chunk) => chunks.push(chunk),
    });

    expect(chunks).toContain("stdout-data");
    expect(chunks).toContain("stderr-data");
  });

  it("concatenates stdout and stderr into output", async () => {
    spawnMock.mockReturnValue(createMockProcess(0, "part1", "part2"));

    const result = await uploadWithAltool({
      filePath: "/path/to/app.ipa",
      apiKeyId: "KEY123",
      apiIssuerId: "ISS456",
    });

    expect(result.output).toContain("part1");
    expect(result.output).toContain("part2");
  });
});

describe("uploadWithAltool parity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnMock = vi.fn();
    mockMkdtemp.mockResolvedValue("/tmp/fastnode-altool-XXXX" as any);
  });

  it("treats a non-zero exit as success when altool says UPLOAD SUCCEEDED with no errors", async () => {
    spawnMock.mockReturnValue(createMockProcess(1, "UPLOAD SUCCEEDED with no errors\n"));
    const result = await uploadWithAltool({ filePath: "/a.ipa", apiKeyId: "K", apiIssuerId: "I" });
    expect(result.success).toBe(true);
  });

  it("passes --api-key-subject user for an individual key", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));
    await uploadWithAltool({ filePath: "/a.ipa", apiKeyId: "K" });
    const args = spawnMock.mock.calls[0][1];
    expect(args.slice(-6)).toEqual(["--apiKey", "K", "--apiIssuer", "K", "--api-key-subject", "user"]);
  });

  it("writes the key 0600 and rewraps a single-line body", async () => {
    spawnMock.mockReturnValue(createMockProcess(0));
    const body = "Q".repeat(100);
    await uploadWithAltool({
      filePath: "/a.ipa", apiKeyId: "K", apiIssuerId: "I",
      apiPrivateKey: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`,
    });
    const { chmod } = await import("node:fs/promises");
    expect(mockWriteFile).toHaveBeenCalledWith(
      "/tmp/fastnode-altool-XXXX/AuthKey_K.p8",
      `-----BEGIN PRIVATE KEY-----\n${"Q".repeat(64)}\n${"Q".repeat(36)}\n-----END PRIVATE KEY-----\n`,
      { mode: 0o600 }
    );
    expect(vi.mocked(chmod)).toHaveBeenCalledWith("/tmp/fastnode-altool-XXXX/AuthKey_K.p8", 0o600);
  });
});
