import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import { validateMetadata } from "../../src/precheck/index.js";

// ── Helpers ───────────────────────────────────────────────────────────────

function createMockClient(): AppStoreConnectClient {
  return {
    apps: {
      findByBundleId: vi.fn(),
    },
    appStoreVersions: {
      listForApp: vi.fn().mockResolvedValue([]),
      getLocalizations: vi.fn().mockResolvedValue([]),
    },
  } as unknown as AppStoreConnectClient;
}

function makeLocalization(overrides: Record<string, unknown> = {}) {
  return {
    id: "loc-1",
    type: "appStoreVersionLocalizations",
    attributes: {
      locale: "en-US",
      description: null,
      keywords: null,
      whatsNew: null,
      supportUrl: null,
      marketingUrl: null,
      promotionalText: null,
      ...overrides,
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("validateMetadata", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes with clean metadata (all pass)", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: `\u00A9 ${new Date().getFullYear()} Acme Inc`,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "A wonderful productivity app.",
        keywords: "productivity,organize,tools",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    expect(result.passed).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
  });

  it("reports errors for rule violations", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "Also available on Android, coming soon to Google Play!",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    expect(result.passed).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    // Should detect otherPlatforms (android, google play) and futureFunctionality (coming soon)
    const ruleNames = result.errors.map((e) => e.rule);
    expect(ruleNames).toContain("otherPlatforms");
  });

  it("reports warnings when rule level is warning", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "Also on Android!",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
      rules: [{ name: "otherPlatforms", level: "warning" }],
    });

    // Warnings don't affect passed status
    expect(result.passed).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0].rule).toBe("otherPlatforms");
    expect(result.warnings[0].field).toBe("description");
    expect(result.warnings[0].locale).toBe("en-US");
    expect(result.errors).toHaveLength(0);
  });

  it("checks copyright date on version attributes", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: `\u00A9 ${new Date().getFullYear() + 1} Future Corp`,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "A clean description.",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    expect(result.passed).toBe(false);
    const copyrightError = result.errors.find((e) => e.rule === "copyrightDate");
    expect(copyrightError).toBeDefined();
    expect(copyrightError!.field).toBe("copyright");
    expect(copyrightError!.message).toContain(String(new Date().getFullYear() + 1));
  });

  it("checks the most recently created version, not the first listed (fastlane dd8433859)", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({ id: "app-1" });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "old", attributes: { platform: "IOS", createdDate: "2024-01-01T00:00:00Z", copyright: null } },
      { id: "new", attributes: { platform: "IOS", createdDate: "2026-06-01T00:00:00Z", copyright: null } },
      { id: "mid", attributes: { platform: "IOS", createdDate: "2025-01-01T00:00:00Z", copyright: null } },
    ]);
    await validateMetadata({ client, bundleIdentifier: "com.test.app" });
    expect(client.appStoreVersions.getLocalizations).toHaveBeenCalledWith("new");
  });

  it("does not check copyright when version copyright is null", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({ description: "Clean app." }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    const copyrightError = result.errors.find((e) => e.rule === "copyrightDate");
    expect(copyrightError).toBeUndefined();
  });

  it("throws when app not found", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await expect(
      validateMetadata({
        client,
        bundleIdentifier: "com.nonexistent.app",
      })
    ).rejects.toThrow("App not found: com.nonexistent.app");
  });

  it("throws when no app store version found", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    await expect(
      validateMetadata({
        client,
        bundleIdentifier: "com.test.app",
      })
    ).rejects.toThrow("No app store version found");
  });

  it("runs all default rules when rules option not specified", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    // Text that triggers multiple rules
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "This app sucks and is a test with coming soon features on Android, lorem ipsum, only $5.99, fuck!",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    const ruleNames = new Set(result.errors.map((e) => e.rule));
    expect(ruleNames.has("negativeAppleSentiment")).toBe(true);
    expect(ruleNames.has("otherPlatforms")).toBe(true);
    expect(ruleNames.has("placeholderText")).toBe(true);
    expect(ruleNames.has("futureFunctionality")).toBe(true);
    expect(ruleNames.has("testWords")).toBe(true);
    expect(ruleNames.has("curseWords")).toBe(true);
    // `noPriceInTitle` is scoped to `name`/`subtitle` fields — it won't
    // fire against a description. That's the field-specific application
    // mirrored from Fastlane's rule.supported_fields_symbol_set.
    expect(ruleNames.has("noPriceInTitle")).toBe(false);
  });

  it("runs only specified rules when rules option provided", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "Also on Android! Test version with bugs and coming soon.",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
      rules: [{ name: "otherPlatforms", level: "error" }],
    });

    const ruleNames = result.errors.map((e) => e.rule);
    // Only otherPlatforms should be checked
    expect(ruleNames.every((r) => r === "otherPlatforms")).toBe(true);
  });

  it("skips null field values in localizations", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    // All fields are null
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization(),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    // No fields to check, so should pass
    expect(result.passed).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("checks multiple localizations", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({ locale: "en-US", description: "Clean English text." }),
      makeLocalization({
        locale: "ja",
        description: "This mentions Android",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    expect(result.passed).toBe(false);
    const jaErrors = result.errors.filter((e) => e.locale === "ja");
    expect(jaErrors.length).toBeGreaterThan(0);
    const enErrors = result.errors.filter((e) => e.locale === "en-US");
    expect(enErrors).toHaveLength(0);
  });

  it("skips unknown rule names gracefully", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({ description: "Some text." }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
      rules: [{ name: "nonExistentRule", level: "error" }],
    });

    // Should not throw and should pass (rule not found, skipped)
    expect(result.passed).toBe(true);
  });

  it("checks all text fields (keywords, whatsNew, supportUrl, etc.)", async () => {
    const client = createMockClient();
    (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "app-1",
    });
    (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: "ver-1",
        attributes: {
          platform: "IOS",
          appStoreState: "PREPARE_FOR_SUBMISSION",
          copyright: null,
        },
      },
    ]);
    (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
      makeLocalization({
        description: "Clean app.",
        keywords: "todo,placeholder",
        whatsNew: "Bug fixes",
        supportUrl: "https://support.example.com",
        marketingUrl: "https://marketing.example.com",
        promotionalText: "Great app for android users",
      }),
    ]);

    const result = await validateMetadata({
      client,
      bundleIdentifier: "com.test.app",
    });

    // keywords has "todo" and "placeholder" -> triggers placeholderText
    const keywordErrors = result.errors.filter((e) => e.field === "keywords");
    expect(keywordErrors.length).toBeGreaterThan(0);

    // promotionalText has "android" -> triggers otherPlatforms
    const promoErrors = result.errors.filter((e) => e.field === "promotionalText");
    expect(promoErrors.length).toBeGreaterThan(0);
  });
});
