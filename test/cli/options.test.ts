import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const ctorMock = vi.fn();
vi.mock("../../src/client/index.js", () => ({
  AppStoreConnectClient: class {
    constructor(config: unknown) { ctorMock(config); }
  },
}));

import { envTruthy, resolveClientFromEnv } from "../../src/cli/options.js";

const VARS = [
  "APP_STORE_CONNECT_API_KEY_KEY_ID", "APP_STORE_CONNECT_API_KEY_ISSUER_ID",
  "APP_STORE_CONNECT_API_KEY_KEY_FILEPATH", "APP_STORE_CONNECT_API_KEY_KEY", "APP_STORE_CONNECT_API_KEY_IN_HOUSE",
];
const saved: Record<string, string | undefined> = {};

describe("envTruthy (fastlane a5818f305)", () => {
  it("is false when unset or no/false/off/0 in any case", () => {
    for (const v of ["no", "NO", "false", "False", "FALSE", "off", "Off", "0", " false "]) {
      expect(envTruthy("X", { X: v })).toBe(false);
    }
    expect(envTruthy("X", {})).toBe(false);
  });
  it("is true for any other value, empty included", () => {
    for (const v of ["1", "true", "TRUE", "yes", "on", "anything", ""]) {
      expect(envTruthy("X", { X: v })).toBe(true);
    }
  });
});

describe("resolveClientFromEnv", () => {
  beforeEach(() => {
    ctorMock.mockClear();
    for (const k of VARS) { saved[k] = process.env[k]; delete process.env[k]; }
    process.env.APP_STORE_CONNECT_API_KEY_KEY_ID = " KEY1 ";
    process.env.APP_STORE_CONNECT_API_KEY_KEY = "pem";
  });
  afterEach(() => {
    for (const k of VARS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it("accepts an individual key with no issuer (fastlane 9e09d5f59)", async () => {
    await resolveClientFromEnv();
    expect(ctorMock).toHaveBeenCalledWith(expect.objectContaining({ keyId: "KEY1", issuerId: undefined, privateKey: "pem" }));
  });

  it("still requires a key id", async () => {
    delete process.env.APP_STORE_CONNECT_API_KEY_KEY_ID;
    await expect(resolveClientFromEnv()).rejects.toThrow(/APP_STORE_CONNECT_API_KEY_KEY_ID/);
  });

  it("trims the issuer and passes it on", async () => {
    process.env.APP_STORE_CONNECT_API_KEY_ISSUER_ID = " iss \n";
    await resolveClientFromEnv();
    expect(ctorMock).toHaveBeenCalledWith(expect.objectContaining({ issuerId: "iss" }));
  });

  it.each([
    ["true", true], ["1", true], ["YES", true], ["on", true],
    ["false", false], ["0", false], ["Off", false], ["", false],
  ])("APP_STORE_CONNECT_API_KEY_IN_HOUSE=%j -> enterprise %s", async (value, expected) => {
    process.env.APP_STORE_CONNECT_API_KEY_IN_HOUSE = value;
    await resolveClientFromEnv();
    expect(ctorMock).toHaveBeenCalledWith(expect.objectContaining({ enterprise: expected }));
  });
});
