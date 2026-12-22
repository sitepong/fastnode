import { describe, it, expect } from "vitest";
import { generateCSR } from "../../src/cert/csr.js";

describe("generateCSR", () => {
  it("generates a valid PEM-encoded CSR", async () => {
    const { csr, privateKey } = await generateCSR();

    // CSR should be PEM-encoded
    expect(csr).toContain("-----BEGIN CERTIFICATE REQUEST-----");
    expect(csr).toContain("-----END CERTIFICATE REQUEST-----");

    // Private key should be PEM-encoded PKCS#8
    expect(privateKey).toContain("-----BEGIN PRIVATE KEY-----");
    expect(privateKey).toContain("-----END PRIVATE KEY-----");
  });

  it("generates unique key pairs each time", async () => {
    const result1 = await generateCSR();
    const result2 = await generateCSR();

    // Private keys should be different
    expect(result1.privateKey).not.toBe(result2.privateKey);
    // CSRs should also be different (different keys = different CSRs)
    expect(result1.csr).not.toBe(result2.csr);
  });

  it("generates an EC P-256 key", async () => {
    const { privateKey } = await generateCSR();

    // Import the key to verify it's EC P-256
    const { webcrypto } = await import("node:crypto");
    const keyData = Buffer.from(
      privateKey
        .replace("-----BEGIN PRIVATE KEY-----", "")
        .replace("-----END PRIVATE KEY-----", "")
        .replace(/\s/g, ""),
      "base64"
    );
    const imported = await webcrypto.subtle.importKey(
      "pkcs8",
      keyData,
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign"]
    );
    expect(imported.algorithm).toMatchObject({ name: "ECDSA", namedCurve: "P-256" });
  });
});

describe("generateRSACSR", () => {
  it("builds an RSA 2048 CSR in-process, without openssl or temp files", async () => {
    const fs = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { generateRSACSR } = await import("../../src/cert/csr.js");
    const { createPrivateKey, createPublicKey } = await import("node:crypto");

    const tempKeys = () => fs.readdirSync(tmpdir()).filter((f) => f.startsWith("fastnode-rsa-"));
    const before = tempKeys();
    const { csr, privateKey } = generateRSACSR();
    expect(tempKeys()).toEqual(before);

    expect(csr).toContain("-----BEGIN CERTIFICATE REQUEST-----");
    const key = createPrivateKey(privateKey);
    expect(key.asymmetricKeyType).toBe("rsa");
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);

    // The CSR is signed by that key and names CN=PEM.
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    const forge = (await import("node-forge")).default;
    const request = forge.pki.certificationRequestFromPem(csr);
    expect(request.verify()).toBe(true);
    expect(request.subject.getField("CN").value).toBe("PEM");
    const pub = forge.pki.publicKeyFromPem(
      createPublicKey(key).export({ type: "spki", format: "pem" }).toString()
    );
    expect((request.publicKey as any).n.equals(pub.n)).toBe(true);
  });
});

describe("generateCSRForCertificateType", () => {
  it("uses an EC P-256 key for APPLE_PAY, as Apple refuses RSA there", async () => {
    const { generateCSRForCertificateType } = await import("../../src/cert/csr.js");
    const { createPrivateKey } = await import("node:crypto");
    const result = await generateCSRForCertificateType("APPLE_PAY");
    expect(result.keyType).toBe("ec");
    const key = createPrivateKey(result.privateKey);
    expect(key.asymmetricKeyType).toBe("ec");
    expect(key.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
  });

  it("uses RSA 2048 for every other type, including APPLE_PAY_MERCHANT_IDENTITY", async () => {
    const { generateCSRForCertificateType } = await import("../../src/cert/csr.js");
    const { createPrivateKey } = await import("node:crypto");
    for (const type of ["IOS_DISTRIBUTION", "APPLE_PAY_MERCHANT_IDENTITY", "PASS_TYPE_ID"]) {
      const result = await generateCSRForCertificateType(type);
      expect(result.keyType).toBe("rsa");
      expect(createPrivateKey(result.privateKey).asymmetricKeyType).toBe("rsa");
    }
  });
});
