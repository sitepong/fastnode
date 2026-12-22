import { describe, it, expect } from "vitest";
import { TokenManager } from "../../src/client/auth.js";
import { importSPKI, jwtVerify, decodeProtectedHeader, decodeJwt } from "jose";

// Test .p8 key pair (ES256 — generated for testing only, not a real Apple key)
const TEST_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgb0cC91B9dX3Li1ag
ecenGY59qcA9JZnY1aIiyYBGEDWhRANCAAQwu0nen5qHfKufDQWgo8SfZBEROOEk
a5Sf3OqJWrd8aNsgQ1Di4JDqJiLNWNVj5DC3aXtC8IXymWrbI2q+FIKK
-----END PRIVATE KEY-----`;

// Corresponding public key
const TEST_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMLtJ3p+ah3yrnw0FoKPEn2QRETjh
JGuUn9zqiVq3fGjbIENQ4uCQ6iYizVjVY+Qwt2l7QvCF8plq2yNqvhSCig==
-----END PUBLIC KEY-----`;

describe("TokenManager", () => {
  it("generates a valid JWT with ES256", async () => {
    const manager = new TokenManager({
      keyId: "TEST_KEY_123",
      issuerId: "test-issuer-id",
      privateKey: TEST_PRIVATE_KEY,
    });

    const token = await manager.getToken();
    expect(token).toBeTruthy();
    expect(token.split(".")).toHaveLength(3);

    // Verify the header
    const header = decodeProtectedHeader(token);
    expect(header.alg).toBe("ES256");
    expect(header.kid).toBe("TEST_KEY_123");
    expect(header.typ).toBe("JWT");

    // Verify the payload
    const payload = decodeJwt(token);
    expect(payload.iss).toBe("test-issuer-id");
    expect(payload.aud).toBe("appstoreconnect-v1");
    expect(typeof payload.iat).toBe("number");
    expect(typeof payload.exp).toBe("number");
    expect((payload.exp as number) - (payload.iat as number)).toBeGreaterThanOrEqual(400);
    expect((payload.exp as number) - (payload.iat as number)).toBeLessThanOrEqual(600);

    // Verify signature with public key
    const publicKey = await importSPKI(TEST_PUBLIC_KEY, "ES256");
    const { payload: verified } = await jwtVerify(token, publicKey, {
      audience: "appstoreconnect-v1",
      issuer: "test-issuer-id",
    });
    expect(verified.iss).toBe("test-issuer-id");
  });

  it("caches the token on subsequent calls", async () => {
    const manager = new TokenManager({
      keyId: "KEY",
      issuerId: "ISS",
      privateKey: TEST_PRIVATE_KEY,
    });

    const token1 = await manager.getToken();
    const token2 = await manager.getToken();
    expect(token1).toBe(token2);
  });

  it("refreshes after invalidate()", async () => {
    const manager = new TokenManager({
      keyId: "KEY",
      issuerId: "ISS",
      privateKey: TEST_PRIVATE_KEY,
    });

    const token1 = await manager.getToken();
    manager.invalidate();
    const token2 = await manager.getToken();
    // Tokens may differ due to timestamp change
    expect(token2).toBeTruthy();
  });

  it("uses enterprise audience when enterprise=true", async () => {
    const manager = new TokenManager({
      keyId: "KEY",
      issuerId: "ISS",
      privateKey: TEST_PRIVATE_KEY,
      enterprise: true,
    });

    const token = await manager.getToken();
    const payload = decodeJwt(token);
    expect(payload.aud).toBe("apple-developer-enterprise-v1");
  });

  it("respects custom duration", async () => {
    const manager = new TokenManager({
      keyId: "KEY",
      issuerId: "ISS",
      privateKey: TEST_PRIVATE_KEY,
      duration: 1200,
    });

    const token = await manager.getToken();
    const payload = decodeJwt(token);
    const diff = (payload.exp as number) - (payload.iat as number);
    // Should be close to 1200 (iat is backdated 60s, so diff = 1200 + 60 = 1260)
    expect(diff).toBeGreaterThanOrEqual(1200);
    expect(diff).toBeLessThanOrEqual(1300);
  });

  it("caps duration at 1200 seconds", async () => {
    const manager = new TokenManager({
      keyId: "KEY",
      issuerId: "ISS",
      privateKey: TEST_PRIVATE_KEY,
      duration: 9999, // exceeds max
    });

    const token = await manager.getToken();
    const payload = decodeJwt(token);
    const diff = (payload.exp as number) - (payload.iat as number);
    expect(diff).toBeLessThanOrEqual(1300); // 1200 + 60 backdate
  });

  it("sets sub='user' for individual keys without issuerId", async () => {
    // Mirrors Fastlane's Spaceship::ConnectAPI::Token#refresh! behaviour
    // when issuer_id is absent (token.rb lines 107-113).
    const manager = new TokenManager({
      keyId: "KEY",
      privateKey: TEST_PRIVATE_KEY,
    });

    const token = await manager.getToken();
    const payload = decodeJwt(token);
    expect(payload.sub).toBe("user");
    expect(payload.iss).toBeUndefined();
    expect(payload.aud).toBe("appstoreconnect-v1");
  });

  it("sets iss when issuerId is provided and omits sub", async () => {
    const manager = new TokenManager({
      keyId: "KEY",
      issuerId: "team-123",
      privateKey: TEST_PRIVATE_KEY,
    });

    const token = await manager.getToken();
    const payload = decodeJwt(token);
    expect(payload.iss).toBe("team-123");
    expect(payload.sub).toBeUndefined();
  });
});

describe("TokenManager id trimming (fastlane af5d8bd79)", () => {
  it("trims whitespace around the key id and issuer id", async () => {
    const token = await new TokenManager({
      keyId: "  KEY123\n",
      issuerId: "\tissuer-1 \n",
      privateKey: TEST_PRIVATE_KEY,
    }).getToken();
    expect(decodeProtectedHeader(token).kid).toBe("KEY123");
    expect(decodeJwt(token).iss).toBe("issuer-1");
  });

  it("treats a blank issuer as an individual key (sub=user, no iss)", async () => {
    const token = await new TokenManager({ keyId: "KEY123", issuerId: "   ", privateKey: TEST_PRIVATE_KEY }).getToken();
    const payload = decodeJwt(token);
    expect(payload.iss).toBeUndefined();
    expect(payload.sub).toBe("user");
  });
});
