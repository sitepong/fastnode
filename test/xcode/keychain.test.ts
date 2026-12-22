import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

vi.mock("node:util", () => ({
  promisify: (fn: any) => fn,
}));

vi.mock("node:fs/promises", () => ({
  copyFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
  unlink: vi.fn().mockResolvedValue(undefined),
  mkdtemp: vi.fn().mockResolvedValue("/private/tmp/fastnode-wwdr-abc"),
  readFile: vi.fn().mockResolvedValue(Buffer.from("")),
  rm: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomBytes: vi.fn(() => ({ toString: () => "abcdef1234567890" })),
}));

vi.mock("../../src/xcode/platform.js", () => ({
  requireMacOS: vi.fn(),
}));

import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import {
  installWwdrCertificates,
  certificateSha256,
  WWDRCA_CERTIFICATES,
  createKeychain,
  importCertificate,
  installProfile,
  cleanupKeychain,
} from "../../src/xcode/keychain.js";

const mockExecFile = vi.mocked(execFile);

describe("createKeychain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);
  });

  it("creates a keychain with the given name", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (args && args[0] === "list-keychains" && args[1] === "-d" && args[2] === "user" && args.length === 3) {
        return { stdout: '"/Users/me/Library/Keychains/login.keychain-db"\n', stderr: "" } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    const handle = await createKeychain({ name: "ci-build" });

    expect(handle.path).toContain("ci-build.keychain-db");
    expect(handle.password).toBeDefined();
    expect(typeof handle.cleanup).toBe("function");
  });

  it("uses provided password", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (args && args[0] === "list-keychains" && args.length === 3) {
        return { stdout: "", stderr: "" } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    const handle = await createKeychain({ name: "test", password: "mypass" });
    expect(handle.password).toBe("mypass");
  });

  it("generates random password when not provided", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (args && args[0] === "list-keychains" && args.length === 3) {
        return { stdout: "", stderr: "" } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    const handle = await createKeychain({ name: "test" });
    expect(handle.password).toBe("abcdef1234567890");
  });

  it("calls security create-keychain, set-keychain-settings, and unlock-keychain", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (args && args[0] === "list-keychains" && args.length === 3) {
        return { stdout: "", stderr: "" } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    await createKeychain({ name: "ci", password: "pass" });

    const calls = mockExecFile.mock.calls.map((c) => [c[0], (c[1] as string[])?.[0]]);
    // Should call create-keychain, set-keychain-settings, unlock-keychain
    expect(calls).toContainEqual(["security", "create-keychain"]);
    expect(calls).toContainEqual(["security", "set-keychain-settings"]);
    expect(calls).toContainEqual(["security", "unlock-keychain"]);
  });

  it("adds keychain to search list", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (args && args[0] === "list-keychains" && args[1] === "-d" && args.length === 3) {
        return {
          stdout: '  "/Users/me/Library/Keychains/login.keychain-db"\n',
          stderr: "",
        } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    await createKeychain({ name: "ci" });

    // Find the list-keychains -d user -s call
    const setCall = mockExecFile.mock.calls.find(
      (c) => (c[1] as string[])?.[0] === "list-keychains" && (c[1] as string[])?.includes("-s")
    );
    expect(setCall).toBeDefined();
    const args = setCall![1] as string[];
    // Should include the new keychain path and System.keychain
    expect(args.some((a: string) => a.includes("ci.keychain-db"))).toBe(true);
    expect(args).toContain("/Library/Keychains/System.keychain");
  });

  it("does not duplicate System.keychain in search list", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (args && args[0] === "list-keychains" && args[1] === "-d" && args.length === 3) {
        return {
          stdout: '  "/Library/Keychains/System.keychain"\n  "/Users/me/Library/Keychains/login.keychain-db"\n',
          stderr: "",
        } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    await createKeychain({ name: "ci" });

    const setCall = mockExecFile.mock.calls.find(
      (c) => (c[1] as string[])?.[0] === "list-keychains" && (c[1] as string[])?.includes("-s")
    );
    const args = setCall![1] as string[];
    const sysCount = args.filter((a: string) => a === "/Library/Keychains/System.keychain").length;
    expect(sysCount).toBe(1);
  });

  it("handles WWDR cert download failure gracefully", async () => {
    let callCount = 0;
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (cmd === "curl") {
        throw new Error("Network error");
      }
      if (args && args[0] === "list-keychains" && args.length === 3) {
        return { stdout: "", stderr: "" } as any;
      }
      return { stdout: "", stderr: "" } as any;
    });

    // Should not throw
    const handle = await createKeychain({ name: "ci" });
    expect(handle.path).toBeDefined();
  });
});

describe("importCertificate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);
  });

  it("imports a .p12 file with password", async () => {
    await importCertificate("/path/to/keychain", "/certs/signing.p12", "certpass");

    expect(mockExecFile).toHaveBeenCalledWith("security", [
      "import",
      "/certs/signing.p12",
      "-k",
      "/path/to/keychain",
      "-P",
      "certpass",
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/security",
    ]);
  });

  it("imports a .cer file without password", async () => {
    await importCertificate("/path/to/keychain", "/certs/dev.cer");

    expect(mockExecFile).toHaveBeenCalledWith("security", [
      "import",
      "/certs/dev.cer",
      "-k",
      "/path/to/keychain",
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/security",
    ]);
  });

  it("imports a .pem file without password", async () => {
    await importCertificate("/path/to/keychain", "/certs/dev.pem");

    const args = mockExecFile.mock.calls[0][1] as string[];
    expect(args).not.toContain("-P");
  });

  it("uses empty string for p12 password when not provided", async () => {
    await importCertificate("/path/to/keychain", "/certs/signing.p12");

    expect(mockExecFile).toHaveBeenCalledWith("security", [
      "import",
      "/certs/signing.p12",
      "-k",
      "/path/to/keychain",
      "-P",
      "",
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/security",
    ]);
  });

  it("ignores 'already exists' errors", async () => {
    mockExecFile.mockRejectedValue(new Error("The specified item already exists in the keychain."));

    await expect(
      importCertificate("/kc", "/cert.p12", "pass")
    ).resolves.toBeUndefined();
  });

  it("rethrows non-'already exists' errors", async () => {
    mockExecFile.mockRejectedValue(new Error("Security framework error"));

    await expect(
      importCertificate("/kc", "/cert.p12", "pass")
    ).rejects.toThrow("Security framework error");
  });

  it("handles non-Error throw values", async () => {
    mockExecFile.mockRejectedValue("string error");

    await expect(
      importCertificate("/kc", "/cert.p12", "pass")
    ).rejects.toBe("string error");
  });
});

describe("installProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("copies profile to Provisioning Profiles directory", async () => {
    const dest = await installProfile("/path/to/profile.mobileprovision", "UUID-1234");

    expect(vi.mocked(mkdir)).toHaveBeenCalledWith(
      expect.stringContaining("Provisioning Profiles"),
      { recursive: true }
    );
    expect(vi.mocked(copyFile)).toHaveBeenCalledWith(
      "/path/to/profile.mobileprovision",
      expect.stringContaining("UUID-1234.mobileprovision")
    );
    expect(dest).toContain("UUID-1234.mobileprovision");
  });
});

describe("cleanupKeychain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);
  });

  it("calls security delete-keychain", async () => {
    await cleanupKeychain({
      path: "/path/to/ci.keychain-db",
      password: "pass",
      cleanup: async () => {},
    });

    expect(mockExecFile).toHaveBeenCalledWith("security", [
      "delete-keychain",
      "/path/to/ci.keychain-db",
    ]);
  });

  it("handles deletion errors gracefully", async () => {
    mockExecFile.mockRejectedValue(new Error("keychain not found"));

    await expect(
      cleanupKeychain({
        path: "/nonexistent.keychain-db",
        password: "pass",
        cleanup: async () => {},
      })
    ).resolves.toBeUndefined();
  });
});

// A throwaway self-signed certificate; its pin is the SHA-256 of its DER.
const TEST_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBYzCCAQqgAwIBAgIUcJcw/gzR9LZQQg2dWZRTipm+2xQwCgYIKoZIzj0EAwIw
GDEWMBQGA1UEAwwNZmFzdG5vZGUgdGVzdDAeFw0yNjEyMjIyMTEyNDNaFw0zNjEy
MTkyMTEyNDNaMBgxFjAUBgNVBAMMDWZhc3Rub2RlIHRlc3QwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAASUlWi+Gimb7HQeofit3lgkC9xzFK/c5RxzjMo7/wqJsaur
aj6wbqi7w5paJxbW4MunY1MClLmD+5xJsRUGC3Q4ozIwMDAdBgNVHQ4EFgQUjkon
2TBr1N0rHewh7it9Si8q/NcwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNH
ADBEAiBibEU3Ls1nde7VmvJf6Pmfwt9CsyP0IXDu9y0A4A2oZAIgLWX5JGAZJ7Uc
2aBnv0WQkogKxDgtoXWm6XkdKpJkrAg=
-----END CERTIFICATE-----
`;
const TEST_CERT_SHA = "0f008b231be936de9a9b7ca32d5750766d717410743248a91e55f5020750450c";

describe("WWDR intermediates (fastlane 6eefb4be0, d25e8d972, 95ef11a6b, 73326158f)", () => {
  const cert = (over: Partial<(typeof WWDRCA_CERTIFICATES)[number]> = {}) => ({
    alias: "TEST", sha256: TEST_CERT_SHA, expiresAt: new Date(Date.UTC(2099, 0, 1)),
    url: "https://www.apple.com/certificateauthority/TEST.cer", ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);
    vi.mocked(mkdtemp).mockResolvedValue("/private/tmp/fastnode-wwdr-abc" as any);
    vi.mocked(readFile).mockResolvedValue(Buffer.from(TEST_CERT_PEM) as any);
  });

  it("lists fastlane's intermediates G2-G6 and Developer ID G1/G2 with pins and expiry", () => {
    expect(WWDRCA_CERTIFICATES.map((c) => c.alias)).toEqual(["G2", "G3", "G4", "G5", "G6", "DEV-ID-G1", "DEV-ID-G2"]);
    for (const c of WWDRCA_CERTIFICATES) {
      expect(c.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(c.url).toMatch(/^https:\/\/www\.apple\.com\/certificateauthority\//);
    }
    expect(WWDRCA_CERTIFICATES.find((c) => c.alias === "G6")!.expiresAt.toISOString()).toBe("2036-03-19T00:00:00.000Z");
  });

  it("hashes the DER of a PEM certificate", () => {
    expect(certificateSha256(Buffer.from(TEST_CERT_PEM))).toBe(TEST_CERT_SHA);
  });

  it("downloads into a private mkdtemp dir, verifies the pin, imports, then removes the dir", async () => {
    const installed = await installWwdrCertificates("/kc", { certificates: [cert()] });
    expect(installed).toEqual(["TEST"]);
    expect(mockExecFile).toHaveBeenCalledWith("curl", ["-sfLo", "/private/tmp/fastnode-wwdr-abc/TEST.cer", cert().url]);
    expect(mockExecFile).toHaveBeenCalledWith("security", ["import", "/private/tmp/fastnode-wwdr-abc/TEST.cer", "-k", "/kc", "-T", "/usr/bin/codesign"]);
    expect(mockExecFile.mock.calls.flat(2).some((a) => typeof a === "string" && a.startsWith("/tmp/AppleWWDR"))).toBe(false);
    expect(vi.mocked(rm)).toHaveBeenCalledWith("/private/tmp/fastnode-wwdr-abc", { recursive: true, force: true });
  });

  it("does not import a download whose SHA-256 is not the pinned one", async () => {
    const logs: string[] = [];
    const installed = await installWwdrCertificates("/kc", { certificates: [cert({ sha256: "00".repeat(32) })], onLog: (m) => logs.push(m) });
    expect(installed).toEqual([]);
    expect(mockExecFile.mock.calls.some((c) => (c[1] as string[])[0] === "import")).toBe(false);
    expect(logs.join()).toMatch(/not the certificate expected/);
  });

  it("does not import a download that is not a certificate", async () => {
    vi.mocked(readFile).mockResolvedValue(Buffer.from("<html>captive portal</html>") as any);
    const logs: string[] = [];
    expect(await installWwdrCertificates("/kc", { certificates: [cert()], onLog: (m) => logs.push(m) })).toEqual([]);
    expect(logs.join()).toMatch(/is not a certificate/);
  });

  it("skips an expired certificate without downloading it", async () => {
    const logs: string[] = [];
    const installed = await installWwdrCertificates("/kc", {
      certificates: [cert({ expiresAt: new Date(Date.UTC(2020, 0, 1)) })],
      onLog: (m) => logs.push(m),
    });
    expect(installed).toEqual([]);
    expect(mockExecFile.mock.calls.some((c) => c[0] === "curl")).toBe(false);
    expect(logs.join()).toMatch(/expired on 2020-01-01/);
  });

  it("skips every listed intermediate that has expired by the given date", async () => {
    await installWwdrCertificates("/kc", { now: new Date(Date.UTC(2031, 0, 1)) });
    const urls = mockExecFile.mock.calls.filter((c) => c[0] === "curl").map((c) => (c[1] as string[])[2]);
    expect(urls).toEqual([
      "https://www.apple.com/certificateauthority/AppleWWDRCAG6.cer",
      "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer",
    ]);
  });

  it("treats 'already exists' from security import as installed", async () => {
    mockExecFile.mockImplementation(async (cmd: any, args: any) => {
      if (cmd === "security" && args[0] === "import") throw new Error("The specified item already exists in the keychain.");
      return { stdout: "", stderr: "" } as any;
    });
    expect(await installWwdrCertificates("/kc", { certificates: [cert()] })).toEqual(["TEST"]);
  });
});
