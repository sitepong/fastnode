// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — node-forge ships its own types but not ESM-friendly
import forge from "node-forge";
import * as plist from "plist";

export interface ProvisioningProfileInfo {
  uuid: string;
  name: string;
  appIdName: string;
  teamIdentifier: string[];
  teamName: string;
  creationDate: Date;
  expirationDate: Date;
  certificates: Buffer[];
  provisionedDevices: string[];
  entitlements: Record<string, unknown>;
}

/**
 * The plist inside a provisioning profile's PKCS#7 (CMS) signed-data envelope.
 *
 * Decoded in-process with node-forge, as fastlane now does with Ruby's
 * OpenSSL (fb7e738d0): `security cms -D` imports every signer certificate
 * into a keychain and only exists on macOS. Like `security cms -D`, this does
 * not check the signer chain or the signature.
 */
export function decodeProvisioningProfile(data: Buffer): string {
  // Already a bare plist (e.g. an unsigned profile written by a test tool).
  const head = data.subarray(0, 64).toString("utf-8").trimStart();
  if (head.startsWith("<?xml") || head.startsWith("<plist")) {
    return data.toString("utf-8");
  }

  let message: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    // Apple's envelope may carry trailing padding; don't insist on every
    // byte being consumed. (forge's typings only declare the boolean form.)
    const fromDerOptions = { parseAllBytes: false } as unknown as boolean;
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(data.toString("binary")), fromDerOptions);
    message = forge.pkcs7.messageFromAsn1(asn1);
  } catch (err) {
    throw new Error(
      `Failed to decode provisioning profile: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // forge leaves `message.content` empty for signed data it parses, so read
  // the eContent ([0] EXPLICIT OCTET STRING, possibly split into chunks) from
  // the raw capture.
  const bytes = octetStringBytes(message?.rawCapture?.content);
  if (!bytes) {
    throw new Error("Failed to decode provisioning profile: the PKCS#7 envelope has no content");
  }
  return Buffer.from(bytes, "binary").toString("utf-8");
}

/** Concatenate the OCTET STRING bytes under an ASN.1 node (binary string). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function octetStringBytes(node: any): string {
  if (!node) return "";
  if (Array.isArray(node.value)) {
    return node.value.map((child: unknown) => octetStringBytes(child)).join("");
  }
  if (node.type === forge.asn1.Type.OCTETSTRING && typeof node.value === "string") {
    return node.value;
  }
  return "";
}

export async function parseProvisioningProfile(
  data: Buffer
): Promise<ProvisioningProfileInfo> {
  const xml = decodeProvisioningProfile(data);
  const parsed = plist.parse(xml) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  return {
    uuid: parsed.UUID ?? "",
    name: parsed.Name ?? "",
    appIdName: parsed.AppIDName ?? "",
    teamIdentifier: parsed.TeamIdentifier ?? [],
    teamName: parsed.TeamName ?? "",
    creationDate: new Date(parsed.CreationDate ?? 0),
    expirationDate: new Date(parsed.ExpirationDate ?? 0),
    // plist parses <data> to a Buffer; a string is base64.
    certificates: (parsed.DeveloperCertificates ?? []).map((c: Buffer | string) =>
      Buffer.isBuffer(c) ? c : Buffer.from(c, "base64")
    ),
    provisionedDevices: parsed.ProvisionedDevices ?? [],
    entitlements: parsed.Entitlements ?? {},
  };
}
