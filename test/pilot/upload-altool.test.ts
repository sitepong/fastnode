import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";

let spawnMock: ReturnType<typeof vi.fn>;
vi.mock("node:child_process", () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));
vi.mock("node:fs", () => ({ existsSync: () => true }));

const writeFileMock = vi.fn().mockResolvedValue(undefined);
const chmodMock = vi.fn().mockResolvedValue(undefined);
vi.mock("node:fs/promises", () => ({
  writeFile: (...a: unknown[]) => writeFileMock(...a),
  chmod: (...a: unknown[]) => chmodMock(...a),
  unlink: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  mkdtemp: vi.fn().mockResolvedValue("/tmp/fastnode-altool-abc"),
}));

import { uploadWithAltool } from "../../src/pilot/upload-altool.js";

function child(code: number, out = "") {
  const c = new EventEmitter() as any;
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = vi.fn();
  process.nextTick(() => {
    if (out) c.stdout.emit("data", Buffer.from(out));
    c.emit("close", code);
  });
  return c;
}

const base = { ipaPath: "/a.ipa", apiKeyId: "KEY", apiIssuerId: "ISS", apiPrivateKey: "k" };

describe("pilot uploadWithAltool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnMock = vi.fn();
  });

  it("succeeds on a non-zero exit when altool printed UPLOAD SUCCEEDED with no errors (fastlane 7372178e6)", async () => {
    spawnMock.mockReturnValue(child(1, "UPLOAD SUCCEEDED with no errors"));
    expect((await uploadWithAltool(base)).success).toBe(true);
  });

  it("still fails on a non-zero exit without that line", async () => {
    spawnMock.mockReturnValue(child(1, "ERROR ITMS-90000"));
    expect((await uploadWithAltool(base)).success).toBe(false);
  });

  it("uses --apiIssuer <keyId> --api-key-subject user for an individual key (fastlane 9e09d5f59)", async () => {
    spawnMock.mockReturnValue(child(0));
    await uploadWithAltool({ ...base, apiIssuerId: "" });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args.slice(-6)).toEqual(["--apiKey", "KEY", "--apiIssuer", "KEY", "--api-key-subject", "user"]);
  });

  it("keeps --apiIssuer for a team key", async () => {
    spawnMock.mockReturnValue(child(0));
    await uploadWithAltool(base);
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args.slice(-4)).toEqual(["--apiKey", "KEY", "--apiIssuer", "ISS"]);
    expect(args).not.toContain("--api-key-subject");
  });

  it("writes the key 0600 in its mkdtemp dir, rewrapping a one-line PEM (fastlane 8091d0e2c, ad77a1b2f)", async () => {
    spawnMock.mockReturnValue(child(0));
    await uploadWithAltool({ ...base, apiPrivateKey: `-----BEGIN PRIVATE KEY-----\n${"x".repeat(70)}\n-----END PRIVATE KEY-----` });
    expect(writeFileMock).toHaveBeenCalledWith(
      "/tmp/fastnode-altool-abc/AuthKey_KEY.p8",
      `-----BEGIN PRIVATE KEY-----\n${"x".repeat(64)}\nxxxxxx\n-----END PRIVATE KEY-----\n`,
      { mode: 0o600 },
    );
    expect(chmodMock).toHaveBeenCalledWith("/tmp/fastnode-altool-abc/AuthKey_KEY.p8", 0o600);
  });
});
