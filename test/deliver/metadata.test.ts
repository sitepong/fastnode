import { describe, it, expect, vi, beforeEach } from "vitest";
import { join } from "node:path";

// ── Track mock filesystem state ───────────────────────────────────────────

const mockFiles: Map<string, string> = new Map();
const mockDirs: Map<string, { isDirectory: boolean; entries: string[] }> = new Map();

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(async (filePath: string) => {
    const content = mockFiles.get(filePath);
    if (content === undefined) {
      const err = new Error(`ENOENT: no such file or directory, open '${filePath}'`) as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    }
    return content;
  }),
  readdir: vi.fn(async (dirPath: string, options?: { withFileTypes?: boolean }) => {
    const dir = mockDirs.get(dirPath);
    if (!dir) {
      const err = new Error(`ENOENT: no such file or directory, scandir '${dirPath}'`) as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    }
    if (options?.withFileTypes) {
      return dir.entries.map((name) => {
        const childInfo = mockDirs.get(join(dirPath, name));
        return {
          name,
          isDirectory: () => childInfo?.isDirectory ?? false,
        };
      });
    }
    return dir.entries;
  }),
  stat: vi.fn(async (filePath: string) => {
    const dir = mockDirs.get(filePath);
    if (!dir) {
      const err = new Error(`ENOENT: no such file or directory, stat '${filePath}'`) as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    }
    return { isDirectory: () => dir.isDirectory };
  }),
}));

import { loadMetadata } from "../../src/deliver/metadata.js";

// ── Helpers ───────────────────────────────────────────────────────────────

function setupMetadataDir(basePath: string, structure: {
  copyright?: string;
  reviewInfo?: Record<string, string>;
  locales?: Record<string, Record<string, string>>;
}) {
  mockFiles.clear();
  mockDirs.clear();

  const rootEntries: string[] = [];

  // Copyright
  if (structure.copyright) {
    mockFiles.set(join(basePath, "copyright.txt"), structure.copyright);
  }

  // Review info
  if (structure.reviewInfo) {
    const reviewDir = join(basePath, "review_information");
    rootEntries.push("review_information");
    const reviewFiles = Object.keys(structure.reviewInfo).map((k) => `${k}.txt`);
    mockDirs.set(reviewDir, { isDirectory: true, entries: reviewFiles });
    for (const [key, value] of Object.entries(structure.reviewInfo)) {
      mockFiles.set(join(reviewDir, `${key}.txt`), value);
    }
  }

  // Locales
  if (structure.locales) {
    for (const [locale, files] of Object.entries(structure.locales)) {
      rootEntries.push(locale);
      const localeDir = join(basePath, locale);
      mockDirs.set(localeDir, { isDirectory: true, entries: Object.keys(files) });
      for (const [filename, content] of Object.entries(files)) {
        mockFiles.set(join(localeDir, filename), content);
      }
    }
  }

  // Root directory
  mockDirs.set(basePath, { isDirectory: true, entries: rootEntries });
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("loadMetadata", () => {
  const BASE_PATH = "/tmp/test-metadata";

  beforeEach(() => {
    mockFiles.clear();
    mockDirs.clear();
  });

  it("treats default/ as a fallback, never as a locale (fastlane 8316fa05c)", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        default: {
          "release_notes.txt": "from default",
          "keywords.txt": "default,kw",
        },
        "en-US": { "keywords.txt": "en,kw", "description.txt": "English" },
        "de-DE": {},
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.localizations.map((l) => l.locale).sort()).toEqual(["de-DE", "en-US"]);
    expect(result.defaults).toEqual({ releaseNotes: "from default", keywords: "default,kw" });
    const en = result.localizations.find((l) => l.locale === "en-US")!;
    expect(en).toEqual({ locale: "en-US", description: "English", keywords: "en,kw", releaseNotes: "from default" });
    const de = result.localizations.find((l) => l.locale === "de-DE")!;
    expect(de).toEqual({ locale: "de-DE", releaseNotes: "from default", keywords: "default,kw" });
  });

  it("has no defaults without a default/ folder", async () => {
    setupMetadataDir(BASE_PATH, { locales: { "en-US": { "description.txt": "x" } } });
    const result = await loadMetadata(BASE_PATH);
    expect(result.defaults).toBeUndefined();
  });

  it("loads all metadata fields for a locale", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "A great app for everyone.",
          "keywords.txt": "app,great,useful",
          "release_notes.txt": "Bug fixes and improvements",
          "support_url.txt": "https://support.example.com",
          "marketing_url.txt": "https://marketing.example.com",
          "promotional_text.txt": "Try our new features!",
          "name.txt": "GreatApp",
          "subtitle.txt": "The best app",
          "privacy_url.txt": "https://privacy.example.com",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.localizations).toHaveLength(1);

    const loc = result.localizations[0];
    expect(loc.locale).toBe("en-US");
    expect(loc.description).toBe("A great app for everyone.");
    expect(loc.keywords).toBe("app,great,useful");
    expect(loc.releaseNotes).toBe("Bug fixes and improvements");
    expect(loc.supportUrl).toBe("https://support.example.com");
    expect(loc.marketingUrl).toBe("https://marketing.example.com");
    expect(loc.promotionalText).toBe("Try our new features!");
    expect(loc.name).toBe("GreatApp");
    expect(loc.subtitle).toBe("The best app");
    expect(loc.privacyUrl).toBe("https://privacy.example.com");
  });

  it("loads copyright from copyright.txt", async () => {
    setupMetadataDir(BASE_PATH, {
      copyright: "  2026 Test Corp  ",
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.copyright).toBe("2026 Test Corp");
  });

  it("handles missing copyright.txt gracefully", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.copyright).toBeUndefined();
  });

  it("loads review information", async () => {
    setupMetadataDir(BASE_PATH, {
      reviewInfo: {
        first_name: "John",
        last_name: "Doe",
        email_address: "john@example.com",
        phone_number: "+1234567890",
      },
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.reviewInfo).toEqual({
      first_name: "John",
      last_name: "Doe",
      email_address: "john@example.com",
      phone_number: "+1234567890",
    });
  });

  it("handles missing review_information directory gracefully", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.reviewInfo).toBeUndefined();
  });

  it("loads multiple locales", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "English description",
        },
        "ja": {
          "description.txt": "Japanese description",
        },
        "fr-FR": {
          "description.txt": "French description",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.localizations).toHaveLength(3);

    const locales = result.localizations.map((l) => l.locale).sort();
    expect(locales).toEqual(["en-US", "fr-FR", "ja"]);
  });

  it("skips optional files that do not exist in locale dir", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "Only description",
          // No other files
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    const loc = result.localizations[0];
    expect(loc.locale).toBe("en-US");
    expect(loc.description).toBe("Only description");
    expect(loc.keywords).toBeUndefined();
    expect(loc.releaseNotes).toBeUndefined();
    expect(loc.supportUrl).toBeUndefined();
    expect(loc.marketingUrl).toBeUndefined();
    expect(loc.promotionalText).toBeUndefined();
  });

  it("skips review_information and trade_representative directories as locales", async () => {
    setupMetadataDir(BASE_PATH, {
      reviewInfo: {
        email: "test@example.com",
      },
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    // Add trade_representative_contact_information entry
    const rootDir = mockDirs.get(BASE_PATH)!;
    rootDir.entries.push("trade_representative_contact_information");
    mockDirs.set(join(BASE_PATH, "trade_representative_contact_information"), {
      isDirectory: true,
      entries: [],
    });

    const result = await loadMetadata(BASE_PATH);
    // Should only have en-US, not review_information or trade_representative_contact_information
    expect(result.localizations).toHaveLength(1);
    expect(result.localizations[0].locale).toBe("en-US");
  });

  it("skips non-directory entries (files) at root level", async () => {
    setupMetadataDir(BASE_PATH, {
      copyright: "2026 Test Corp",
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    // Add a non-directory file at root
    const rootDir = mockDirs.get(BASE_PATH)!;
    rootDir.entries.push("copyright.txt");
    // Don't add copyright.txt to mockDirs so isDirectory returns false

    const result = await loadMetadata(BASE_PATH);
    // copyright.txt should not be treated as a locale
    expect(result.localizations).toHaveLength(1);
    expect(result.localizations[0].locale).toBe("en-US");
  });

  it("trims whitespace from file contents", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "  Padded description  \n",
          "keywords.txt": "  keyword1, keyword2  \n",
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.localizations[0].description).toBe("Padded description");
    expect(result.localizations[0].keywords).toBe("keyword1, keyword2");
  });

  it("skips empty file contents", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "Real description",
          "keywords.txt": "   ",  // whitespace-only = empty after trim
        },
      },
    });

    const result = await loadMetadata(BASE_PATH);
    expect(result.localizations[0].description).toBe("Real description");
    expect(result.localizations[0].keywords).toBeUndefined();
  });

  it("only reads .txt files from review_information", async () => {
    setupMetadataDir(BASE_PATH, {
      locales: {
        "en-US": {
          "description.txt": "Desc",
        },
      },
    });

    // Manually add review_information with non-txt files
    const reviewDir = join(BASE_PATH, "review_information");
    const rootDir = mockDirs.get(BASE_PATH)!;
    rootDir.entries.push("review_information");
    mockDirs.set(reviewDir, {
      isDirectory: true,
      entries: ["email.txt", "photo.png", ".DS_Store"],
    });
    mockFiles.set(join(reviewDir, "email.txt"), "test@example.com");

    const result = await loadMetadata(BASE_PATH);
    expect(result.reviewInfo).toEqual({ email: "test@example.com" });
    // photo.png and .DS_Store should NOT be in reviewInfo
    expect(result.reviewInfo!.photo).toBeUndefined();
  });
});
