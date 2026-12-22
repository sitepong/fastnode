import { describe, it, expect, vi } from "vitest";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — node-forge ships its own types but not ESM-friendly
import forge from "node-forge";

const execFileSpy = vi.fn();
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (...args: unknown[]) => execFileSpy(...args),
}));

import {
  parseProvisioningProfile,
  decodeProvisioningProfile,
} from "../../src/core/provisioning-profile.js";

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>UUID</key><string>abc-123</string>
<key>Name</key><string>My Profile</string>
<key>AppIDName</key><string>My App</string>
<key>TeamIdentifier</key><array><string>TEAM123</string></array>
<key>TeamName</key><string>Team</string>
<key>CreationDate</key><date>2026-01-01T00:00:00Z</date>
<key>ExpirationDate</key><date>2027-01-01T00:00:00Z</date>
<key>DeveloperCertificates</key><array><data>AQID</data></array>
<key>ProvisionedDevices</key><array><string>00008030-000</string></array>
<key>Entitlements</key><dict><key>get-task-allow</key><false/></dict>
</dict></plist>`;

function signedProfile(content: string): Buffer {
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const attrs = [{ name: "commonName", value: "Apple iPhone OS Provisioning Profile Signing" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey);

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(content, "utf8");
  p7.addCertificate(cert);
  p7.addSigner({
    key: keys.privateKey,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() as any },
    ],
  });
  p7.sign();
  return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), "binary");
}

describe("parseProvisioningProfile", () => {
  it("decodes the PKCS#7 envelope in-process, without `security cms`", async () => {
    const info = await parseProvisioningProfile(signedProfile(PLIST));

    expect(info.uuid).toBe("abc-123");
    expect(info.name).toBe("My Profile");
    expect(info.appIdName).toBe("My App");
    expect(info.teamIdentifier).toEqual(["TEAM123"]);
    expect(info.expirationDate.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(info.certificates).toHaveLength(1);
    expect([...info.certificates[0]]).toEqual([1, 2, 3]);
    expect(info.provisionedDevices).toEqual(["00008030-000"]);
    expect(info.entitlements).toEqual({ "get-task-allow": false });
    expect(execFileSpy).not.toHaveBeenCalled();
  });

  it("keeps non-ASCII text intact", () => {
    const xml = PLIST.replace("My Profile", "Profil für Café");
    expect(decodeProvisioningProfile(signedProfile(xml))).toContain("Profil für Café");
  });

  it("accepts a bare plist", async () => {
    const info = await parseProvisioningProfile(Buffer.from(PLIST));
    expect(info.uuid).toBe("abc-123");
  });

  it("throws a clear error for data that is not a profile", async () => {
    await expect(parseProvisioningProfile(Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]))).rejects.toThrow(
      /Failed to decode provisioning profile/
    );
  });
});
