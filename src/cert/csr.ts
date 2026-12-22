import * as x509 from "@peculiar/x509";
import { webcrypto, generateKeyPairSync } from "node:crypto";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — node-forge ships its own types but not ESM-friendly
import forge from "node-forge";

// Register the Node.js crypto provider.
x509.cryptoProvider.set(webcrypto as unknown as Parameters<typeof x509.cryptoProvider.set>[0]);

function toPem(header: string, der: Buffer): string {
  const b64 = der.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return `-----BEGIN ${header}-----\n${lines.join("\n")}\n-----END ${header}-----`;
}

/**
 * Generate EC P-256 CSR. Apple requires an EC key for APPLE_PAY (payment
 * processing) certificates; see `generateCSRForCertificateType`.
 */
export async function generateCSR(): Promise<{ csr: string; privateKey: string }> {
  const algorithm = { name: "ECDSA", namedCurve: "P-256" } as const;
  const keyPair = await webcrypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);

  const csr = await x509.Pkcs10CertificateRequestGenerator.create({
    name: "CN=PEM",
    keys: keyPair,
    signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
  });

  const pkcs8 = await webcrypto.subtle.exportKey("pkcs8", keyPair.privateKey);
  return {
    csr: csr.toString("pem"),
    privateKey: toPem("PRIVATE KEY", Buffer.from(pkcs8)),
  };
}

/**
 * Generate RSA 2048 CSR — required by Apple Developer Portal (session auth).
 * Matches Fastlane's create_certificate_signing_request which uses RSA 2048.
 *
 * Built in-process with node-forge: no openssl, and no private key written
 * to a predictable path in the shared tmpdir (fastlane ce16a0bdb).
 */
export function generateRSACSR(): { csr: string; privateKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  const request = forge.pki.createCertificationRequest();
  request.publicKey = forge.pki.publicKeyFromPem(publicKey);
  request.setSubject([{ name: "commonName", value: "PEM" }]);
  request.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());

  return { csr: forge.pki.certificationRequestToPem(request), privateKey };
}

/**
 * The CSR Apple accepts for a certificate type: an EC P-256 key for an Apple
 * Pay payment processing certificate (Apple refuses RSA there), RSA 2048 for
 * everything else (fastlane e8f88a605).
 */
export async function generateCSRForCertificateType(
  certificateType: string | undefined
): Promise<{ csr: string; privateKey: string; keyType: "ec" | "rsa" }> {
  if (certificateType === "APPLE_PAY") {
    return { ...(await generateCSR()), keyType: "ec" };
  }
  return { ...generateRSACSR(), keyType: "rsa" };
}
