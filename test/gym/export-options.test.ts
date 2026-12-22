import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs/promises", () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

import { writeFile } from "node:fs/promises";
import {
  buildExportOptions,
  generateExportOptionsPlistXml,
  writeExportOptionsPlist,
} from "../../src/gym/export-options.js";

const mockWriteFile = vi.mocked(writeFile);

describe("buildExportOptions", () => {
  it("sets method from exportMethod", () => {
    const opts = buildExportOptions({ exportMethod: "app-store" });
    expect(opts.method).toBe("app-store");
  });

  it("infers automatic signing when no profiles", () => {
    const opts = buildExportOptions({ exportMethod: "app-store" });
    expect(opts.signingStyle).toBe("automatic");
  });

  it("infers manual signing when provisioning profiles provided", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      provisioningProfiles: { "com.example.app": "MyProfile" },
    });
    expect(opts.signingStyle).toBe("manual");
    expect(opts.provisioningProfiles).toEqual({ "com.example.app": "MyProfile" });
  });

  it("uses explicit signingStyle over inference", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      signingStyle: "automatic",
      provisioningProfiles: { "com.example.app": "MyProfile" },
    });
    expect(opts.signingStyle).toBe("automatic");
    // Provisioning profiles not included for automatic signing
    expect(opts.provisioningProfiles).toBeUndefined();
  });

  it("includes teamId as teamID", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      teamId: "TEAM123",
    });
    expect(opts.teamID).toBe("TEAM123");
  });

  it("does not include teamID when not provided", () => {
    const opts = buildExportOptions({ exportMethod: "development" });
    expect(opts.teamID).toBeUndefined();
  });

  it("includes signing certificate", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      signingCertificate: "Apple Distribution: Company (TEAM)",
    });
    expect(opts.signingCertificate).toBe("Apple Distribution: Company (TEAM)");
  });

  it("defaults bitcode to false", () => {
    const opts = buildExportOptions({ exportMethod: "app-store" });
    expect(opts.uploadBitcode).toBe(false);
    expect(opts.compileBitcode).toBe(false);
  });

  it("enables bitcode when specified", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      includeBitcode: true,
    });
    expect(opts.uploadBitcode).toBe(true);
    expect(opts.compileBitcode).toBe(true);
  });

  it("defaults symbols to true", () => {
    const opts = buildExportOptions({ exportMethod: "app-store" });
    expect(opts.uploadSymbols).toBe(true);
  });

  it("disables symbols when specified", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      includeSymbols: false,
    });
    expect(opts.uploadSymbols).toBe(false);
  });

  it("includes destination when specified", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      destination: "upload",
    });
    expect(opts.destination).toBe("upload");
  });

  it("does not include destination when not specified", () => {
    const opts = buildExportOptions({ exportMethod: "development" });
    expect(opts.destination).toBeUndefined();
  });

  it("includes thinning when specified", () => {
    const opts = buildExportOptions({
      exportMethod: "ad-hoc",
      thinning: "<thin-for-all-variants>",
    });
    expect(opts.thinning).toBe("<thin-for-all-variants>");
  });

  it("handles catalystPlatform option", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      catalystPlatform: "macos",
    });
    // catalystPlatform sets distributionBundleIdentifier to undefined
    expect(opts.distributionBundleIdentifier).toBeUndefined();
  });

  it("merges additional options last (can override)", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      additionalOptions: {
        uploadSymbols: false,
        customKey: "customValue",
      },
    });
    expect(opts.uploadSymbols).toBe(false); // Overridden
    expect(opts.customKey).toBe("customValue");
  });

  it("does not include provisioning profiles for automatic signing", () => {
    const opts = buildExportOptions({
      exportMethod: "development",
      signingStyle: "automatic",
    });
    expect(opts.provisioningProfiles).toBeUndefined();
  });

  it("supports ad-hoc export method", () => {
    const opts = buildExportOptions({ exportMethod: "ad-hoc" });
    expect(opts.method).toBe("ad-hoc");
  });

  it("supports enterprise export method", () => {
    const opts = buildExportOptions({ exportMethod: "enterprise" });
    expect(opts.method).toBe("enterprise");
  });

  it("supports development export method", () => {
    const opts = buildExportOptions({ exportMethod: "development" });
    expect(opts.method).toBe("development");
  });

  it("supports validation export method", () => {
    const opts = buildExportOptions({ exportMethod: "validation" });
    expect(opts.method).toBe("validation");
  });

  it("supports package export method", () => {
    const opts = buildExportOptions({ exportMethod: "package" });
    expect(opts.method).toBe("package");
  });

  it("supports developer-id export method", () => {
    const opts = buildExportOptions({ exportMethod: "developer-id" });
    expect(opts.method).toBe("developer-id");
  });

  it("includes all options together", () => {
    const opts = buildExportOptions({
      exportMethod: "app-store",
      teamId: "T123",
      provisioningProfiles: { "com.app": "Profile" },
      includeBitcode: false,
      includeSymbols: true,
      signingCertificate: "Apple Distribution",
      signingStyle: "manual",
      destination: "upload",
      thinning: "<none>",
    });

    expect(opts.method).toBe("app-store");
    expect(opts.teamID).toBe("T123");
    expect(opts.signingStyle).toBe("manual");
    expect(opts.provisioningProfiles).toEqual({ "com.app": "Profile" });
    expect(opts.uploadBitcode).toBe(false);
    expect(opts.uploadSymbols).toBe(true);
    expect(opts.signingCertificate).toBe("Apple Distribution");
    expect(opts.destination).toBe("upload");
    expect(opts.thinning).toBe("<none>");
  });

  it("handles empty provisioning profiles (counts as automatic)", () => {
    const opts = buildExportOptions({
      exportMethod: "development",
      provisioningProfiles: {},
    });
    expect(opts.signingStyle).toBe("automatic");
  });
});

describe("generateExportOptionsPlistXml", () => {
  it("returns valid XML plist string", () => {
    const xml = generateExportOptionsPlistXml({ exportMethod: "app-store" });
    expect(xml).toContain("<?xml");
    expect(xml).toContain("<plist");
    expect(xml).toContain("<key>method</key>");
    expect(xml).toContain("<string>app-store</string>");
  });

  it("includes signing style in XML", () => {
    const xml = generateExportOptionsPlistXml({
      exportMethod: "development",
      signingStyle: "manual",
    });
    expect(xml).toContain("<key>signingStyle</key>");
    expect(xml).toContain("<string>manual</string>");
  });

  it("includes team ID in XML", () => {
    const xml = generateExportOptionsPlistXml({
      exportMethod: "app-store",
      teamId: "ABCDEF",
    });
    expect(xml).toContain("<key>teamID</key>");
    expect(xml).toContain("<string>ABCDEF</string>");
  });

  it("includes nested provisioning profiles dict", () => {
    const xml = generateExportOptionsPlistXml({
      exportMethod: "app-store",
      provisioningProfiles: { "com.example.app": "Profile Name" },
    });
    expect(xml).toContain("<key>provisioningProfiles</key>");
    expect(xml).toContain("<key>com.example.app</key>");
    expect(xml).toContain("<string>Profile Name</string>");
  });
});

describe("writeExportOptionsPlist", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes plist file and returns path", async () => {
    const path = await writeExportOptionsPlist("/output/dir", {
      exportMethod: "app-store",
    });

    expect(path).toBe("/output/dir/exportOptions.plist");
    expect(mockWriteFile).toHaveBeenCalledWith(
      "/output/dir/exportOptions.plist",
      expect.stringContaining("<?xml"),
      "utf-8"
    );
  });

  it("writes valid plist content", async () => {
    await writeExportOptionsPlist("/dir", {
      exportMethod: "development",
      teamId: "TEAM",
    });

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain("<key>method</key>");
    expect(written).toContain("<string>development</string>");
    expect(written).toContain("<key>teamID</key>");
    expect(written).toContain("<string>TEAM</string>");
  });
});

import {
  XCODE_16_EXPORT_METHODS,
  DEFAULT_EXPORT_METHOD,
  legacyExportMethod,
  exportMethodForProfileType,
  deprecatedExportMethodWarning,
} from "../../src/gym/export-options.js";

describe("Xcode 16 export method names", () => {
  it("defaults to app-store-connect", () => {
    expect(DEFAULT_EXPORT_METHOD).toBe("app-store-connect");
  });

  it("maps old names to new ones and back", () => {
    expect(XCODE_16_EXPORT_METHODS).toEqual({
      "app-store": "app-store-connect",
      "ad-hoc": "release-testing",
      development: "debugging",
    });
    expect(legacyExportMethod("app-store-connect")).toBe("app-store");
    expect(legacyExportMethod("release-testing")).toBe("ad-hoc");
    expect(legacyExportMethod("debugging")).toBe("development");
    expect(legacyExportMethod("enterprise")).toBe("enterprise");
    expect(exportMethodForProfileType("app-store")).toBe("app-store-connect");
    expect(exportMethodForProfileType("developer-id")).toBe("developer-id");
  });

  it("warns for old names only", () => {
    expect(deprecatedExportMethodWarning("ad-hoc")).toBe(
      "The export method 'ad-hoc' is deprecated since Xcode 16, use 'release-testing' instead",
    );
    expect(deprecatedExportMethodWarning("release-testing")).toBeNull();
    expect(deprecatedExportMethodWarning("enterprise")).toBeNull();
    expect(deprecatedExportMethodWarning(undefined)).toBeNull();
  });

  it("passes the method to Xcode unchanged, old or new", () => {
    expect(buildExportOptions({ exportMethod: "app-store" }).method).toBe("app-store");
    expect(buildExportOptions({ exportMethod: "app-store-connect" }).method).toBe("app-store-connect");
    expect(buildExportOptions({ exportMethod: "release-testing" }).method).toBe("release-testing");
    expect(buildExportOptions({ exportMethod: "debugging" }).method).toBe("debugging");
  });

  it("sets upload keys for app-store and app-store-connect only", () => {
    for (const m of ["app-store", "app-store-connect"] as const) {
      const o = buildExportOptions({ exportMethod: m, includeSymbols: false, includeBitcode: true });
      expect(o.uploadSymbols).toBe(false);
      expect(o.uploadBitcode).toBe(true);
    }
    for (const m of ["ad-hoc", "release-testing", "development", "debugging", "enterprise", "developer-id"] as const) {
      const o = buildExportOptions({ exportMethod: m });
      expect(o.uploadSymbols).toBeUndefined();
      expect(o.uploadBitcode).toBeUndefined();
    }
  });
});
