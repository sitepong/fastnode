import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";

// ── Mock node:fs ──────────────────────────────────────────────────────────

vi.mock("node:fs", () => ({
  existsSync: vi.fn().mockReturnValue(true),
}));

// ── Mock node:fs/promises ─────────────────────────────────────────────────

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from("fake-image-data")),
  readdir: vi.fn().mockResolvedValue([]),
  stat: vi.fn().mockResolvedValue({ isDirectory: () => false }),
}));

// ── Mock metadata loader ──────────────────────────────────────────────────

vi.mock("../../src/deliver/metadata.js", () => ({
  loadMetadata: vi.fn().mockResolvedValue({
    localizations: [],
    copyright: undefined,
    reviewInfo: undefined,
  }),
}));

// ── Mock xcode upload ─────────────────────────────────────────────────────

vi.mock("../../src/xcode/upload.js", () => ({
  uploadWithAltool: vi.fn().mockResolvedValue(undefined),
}));

// ── Mock fetch for screenshot upload ──────────────────────────────────────

const fetchMock = vi.fn().mockResolvedValue({ ok: true });
vi.stubGlobal("fetch", fetchMock);

import {
  uploadToAppStore,
  submitForReview,
  uploadMetadata,
  uploadScreenshots,
} from "../../src/deliver/index.js";
import { loadMetadata } from "../../src/deliver/metadata.js";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";

// ── Helpers ───────────────────────────────────────────────────────────────

function createMockClient(): AppStoreConnectClient {
  return {
    apps: {
      findByBundleId: vi.fn(),
    },
    appStoreVersions: {
      listForApp: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      getLocalizations: vi.fn().mockResolvedValue([]),
      createLocalization: vi.fn().mockResolvedValue({}),
      updateLocalization: vi.fn().mockResolvedValue({}),
      get: vi.fn().mockResolvedValue({ id: "ver-1", attributes: { appStoreState: "READY_FOR_REVIEW" } }),
    },
    appScreenshots: {
      listSetsForLocalization: vi.fn().mockResolvedValue([]),
      createSet: vi.fn(),
      reserveScreenshot: vi.fn(),
      commitScreenshot: vi.fn().mockResolvedValue({}),
    },
    reviewSubmissions: {
      submitVersion: vi.fn().mockResolvedValue({}),
      listForApp: vi.fn().mockResolvedValue([]),
      createReviewSubmission: vi.fn().mockResolvedValue({ id: "rs-new", attributes: {} }),
      confirmReviewSubmission: vi.fn().mockResolvedValue({ id: "rs-new", attributes: { state: "WAITING_FOR_REVIEW" } }),
    },
    reviewSubmissionItems: {
      listForSubmission: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "item-1" }),
    },
  } as unknown as AppStoreConnectClient;
}

function makeVersion(overrides: Record<string, unknown> = {}) {
  return {
    id: "ver-1",
    type: "appStoreVersions",
    attributes: {
      platform: "IOS",
      versionString: "1.0.0",
      appStoreState: "PREPARE_FOR_SUBMISSION",
      copyright: null,
      ...overrides,
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("Deliver", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
  });

  // ── uploadToAppStore ────────────────────────────────────────────────────

  describe("uploadToAppStore", () => {
    it("finds app and existing editable version", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);

      const result = await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        skipBinaryUpload: true,
        skipMetadata: true,
        skipScreenshots: true,
      });

      expect(result.appId).toBe("app-1");
      expect(result.versionId).toBe("ver-1");
      expect(result.submitted).toBe(false);
    });

    it("throws when app not found", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue(null);

      await expect(
        uploadToAppStore({
          client,
          bundleIdentifier: "com.nonexistent.app",
          skipBinaryUpload: true,
        })
      ).rejects.toThrow("App not found: com.nonexistent.app");
    });

    it("creates version when none editable exists and appVersion provided", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      // No editable versions
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion({ appStoreState: "READY_FOR_SALE" }),
      ]);
      (client.appStoreVersions.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        makeVersion({ id: "ver-new" })
      );

      const result = await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        appVersion: "2.0.0",
        skipBinaryUpload: true,
      });

      expect(client.appStoreVersions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          appId: "app-1",
          versionString: "2.0.0",
          platform: "IOS",
        })
      );
    });

    it("throws when no editable version and no appVersion", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion({ appStoreState: "READY_FOR_SALE" }),
      ]);

      await expect(
        uploadToAppStore({
          client,
          bundleIdentifier: "com.test.app",
          skipBinaryUpload: true,
        })
      ).rejects.toThrow("No editable app store version found");
    });

    it("uploads metadata when metadataPath is provided", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [],
        copyright: undefined,
      });

      await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        metadataPath: "/path/to/metadata",
        skipBinaryUpload: true,
        skipScreenshots: true,
      });

      expect(loadMetadata).toHaveBeenCalledWith("/path/to/metadata");
    });

    it("skips metadata when skipMetadata is true", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);

      await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        metadataPath: "/path/to/metadata",
        skipMetadata: true,
        skipBinaryUpload: true,
        skipScreenshots: true,
      });

      expect(loadMetadata).not.toHaveBeenCalled();
    });

    it("sets copyright when provided", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);

      await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        copyright: "2026 Test Corp",
        skipBinaryUpload: true,
      });

      expect(client.appStoreVersions.update).toHaveBeenCalledWith("ver-1", {
        copyright: "2026 Test Corp",
      });
    });

    it("submits for review when requested", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);

      const result = await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        submitForReview: true,
        skipBinaryUpload: true,
      });

      expect(result.submitted).toBe(true);
      expect(client.reviewSubmissions.submitVersion).not.toHaveBeenCalled();
      expect(client.reviewSubmissionItems.create).toHaveBeenCalledWith({
        reviewSubmissionId: "rs-new",
        appStoreVersionId: "ver-1",
      });
      expect(client.reviewSubmissions.confirmReviewSubmission).toHaveBeenCalledWith("rs-new");
    });

    it("with customProductPageId uploads only screenshots, to the page (fastlane 0c07bb5dc)", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({ id: "app-1" });
      await expect(
        uploadToAppStore({
          client,
          bundleIdentifier: "com.test.app",
          customProductPageId: "cpp-1",
          skipScreenshots: true,
        })
      ).rejects.toThrow(/skipScreenshots/);
      await expect(
        uploadToAppStore({ client, bundleIdentifier: "com.test.app", customProductPageId: "cpp-1", metadataPath: "/m" })
      ).rejects.toThrow(/needs a screenshotsPath or assetsPath/);
      expect(client.appStoreVersions.listForApp).not.toHaveBeenCalled();
      expect(loadMetadata).not.toHaveBeenCalled();
    });

    it("picks DEVELOPER_REJECTED version as editable", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      const rejectedVersion = {
        ...makeVersion({ appStoreState: "DEVELOPER_REJECTED" }),
        id: "ver-rejected",
      };
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        rejectedVersion,
      ]);

      const result = await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        skipBinaryUpload: true,
      });

      expect(result.versionId).toBe("ver-rejected");
    });

    it("skips metadata upload when metadataPath does not exist on disk", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);

      await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        metadataPath: "/nonexistent/metadata",
        skipBinaryUpload: true,
      });

      expect(loadMetadata).not.toHaveBeenCalled();
    });

    it("uploads binary via altool when conditions met", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);

      await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "PRIVKEY",
      });

      const { uploadWithAltool } = await import("../../src/xcode/upload.js");
      expect(uploadWithAltool).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: "/path/to/app.ipa",
          apiKeyId: "KEY",
          apiIssuerId: "ISSUER",
        })
      );
    });

    it("uses custom platform", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.appStoreVersions.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        makeVersion(),
      ]);

      await uploadToAppStore({
        client,
        bundleIdentifier: "com.test.app",
        platform: "MAC_OS",
        skipBinaryUpload: true,
      });

      expect(client.appStoreVersions.listForApp).toHaveBeenCalledWith(
        "app-1",
        expect.objectContaining({ filter: { platform: "MAC_OS" } })
      );
    });
  });

  // ── submitForReview ─────────────────────────────────────────────────────

  describe("submitForReview (review submissions, fastlane 26564c140)", () => {
    const listForApp = (c: AppStoreConnectClient) => c.reviewSubmissions.listForApp as ReturnType<typeof vi.fn>;
    const items = (c: AppStoreConnectClient) => c.reviewSubmissionItems.listForSubmission as ReturnType<typeof vi.fn>;
    const inProgress = (subs: unknown[], ready: unknown[] = []) =>
      async (_app: string, p: { states: string[] }) => (p.states.includes("READY_FOR_REVIEW") ? ready : subs);

    it("creates a submission, adds the version as an item and confirms it", async () => {
      const client = createMockClient();
      await submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 });

      expect(listForApp(client)).toHaveBeenCalledWith("app-1", {
        states: ["WAITING_FOR_REVIEW", "IN_REVIEW", "UNRESOLVED_ISSUES"],
        platform: "IOS",
      });
      expect(client.reviewSubmissions.createReviewSubmission).toHaveBeenCalledWith({ appId: "app-1", platform: "IOS" });
      expect(client.reviewSubmissionItems.create).toHaveBeenCalledWith({ reviewSubmissionId: "rs-new", appStoreVersionId: "ver-1" });
      expect(client.reviewSubmissions.confirmReviewSubmission).toHaveBeenCalledWith("rs-new");
      expect(client.reviewSubmissions.submitVersion).not.toHaveBeenCalled();
    });

    it("reuses an empty READY_FOR_REVIEW submission", async () => {
      const client = createMockClient();
      listForApp(client).mockImplementation(inProgress([], [{ id: "rs-ready" }]));
      await submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 });
      expect(client.reviewSubmissions.createReviewSubmission).not.toHaveBeenCalled();
      expect(client.reviewSubmissions.confirmReviewSubmission).toHaveBeenCalledWith("rs-ready");
    });

    it("refuses a ready submission holding items it didn't add", async () => {
      const client = createMockClient();
      listForApp(client).mockImplementation(inProgress([], [{ id: "rs-ready" }]));
      items(client).mockResolvedValue([{ id: "other", attributes: {} }]);
      await expect(submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 })).rejects.toThrow(
        /items not managed by fastnode/
      );
      expect(client.reviewSubmissionItems.create).not.toHaveBeenCalled();
    });

    it("submits alongside an items-only in-progress submission", async () => {
      const client = createMockClient();
      listForApp(client).mockImplementation(inProgress([{ id: "page-review" }]));
      items(client).mockImplementation(async (id: string) =>
        id === "page-review"
          ? [
              {
                id: "page-item",
                attributes: { state: "READY_FOR_REVIEW" },
                relationships: {
                  appStoreVersion: { data: null },
                  appCustomProductPageVersion: { links: { related: "x" } },
                },
              },
            ]
          : []
      );
      await submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 });
      expect(items(client)).toHaveBeenCalledWith("page-review", { include: "appStoreVersion" });
      expect(client.reviewSubmissions.confirmReviewSubmission).toHaveBeenCalledWith("rs-new");
    });

    it("refuses when an in-progress submission includes an app store version", async () => {
      const client = createMockClient();
      listForApp(client).mockImplementation(inProgress([{ id: "page-review" }, { id: "version-review" }]));
      items(client).mockImplementation(async (id: string) =>
        id === "page-review"
          ? [{ id: "a", attributes: {}, relationships: { appStoreVersion: { data: null } } }]
          : [{ id: "b", attributes: {}, relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: "v0" } } } }]
      );
      await expect(submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 })).rejects.toThrow(
        "Cannot submit for review - A review submission is already in progress"
      );
      expect(client.reviewSubmissions.createReviewSubmission).not.toHaveBeenCalled();
    });

    it("ignores REMOVED items when deciding a submission is items-only", async () => {
      const client = createMockClient();
      listForApp(client).mockImplementation(inProgress([{ id: "page-review" }]));
      items(client).mockImplementation(async (id: string) =>
        id === "page-review"
          ? [
              { id: "a", attributes: {}, relationships: { appStoreVersion: { data: null } } },
              { id: "b", attributes: { state: "REMOVED" }, relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: "v0" } } } },
            ]
          : []
      );
      await submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 });
      expect(client.reviewSubmissions.confirmReviewSubmission).toHaveBeenCalled();
    });

    it("waits for the version to become READY_FOR_REVIEW before confirming", async () => {
      const client = createMockClient();
      (client.appStoreVersions.get as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ attributes: { appStoreState: "PREPARE_FOR_SUBMISSION" } })
        .mockResolvedValueOnce({ attributes: { appStoreState: "READY_FOR_REVIEW" } });
      await submitForReview({ client, appId: "app-1", versionId: "ver-1", pollIntervalMs: 0 });
      expect(client.appStoreVersions.get).toHaveBeenCalledTimes(2);
    });
  });

  // ── uploadMetadata ──────────────────────────────────────────────────────

  describe("uploadMetadata", () => {
    it("updates existing localization", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [
          {
            locale: "en-US",
            description: "A great app",
            keywords: "app,great",
          },
        ],
        copyright: undefined,
      });
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);

      await uploadMetadata({
        client,
        appId: "app-1",
        versionId: "ver-1",
        metadataPath: "/path/to/metadata",
      });

      expect(client.appStoreVersions.updateLocalization).toHaveBeenCalledWith("loc-1", {
        description: "A great app",
        keywords: "app,great",
      });
    });

    it("applies default/ values to locales that exist only on App Store Connect (fastlane 8316fa05c)", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [{ locale: "de-DE", description: "Beschreibung", releaseNotes: "from default" }],
        defaults: { releaseNotes: "from default", keywords: "kw" },
        copyright: undefined,
      });
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-de", attributes: { locale: "de-DE" } },
        { id: "loc-en", attributes: { locale: "en-US" } },
      ]);

      await uploadMetadata({ client, appId: "app-1", versionId: "ver-1", metadataPath: "/m" });

      expect(client.appStoreVersions.updateLocalization).toHaveBeenCalledWith("loc-en", {
        whatsNew: "from default",
        keywords: "kw",
      });
      expect(client.appStoreVersions.updateLocalization).toHaveBeenCalledWith("loc-de", {
        description: "Beschreibung",
        whatsNew: "from default",
      });
      const locales = (client.appStoreVersions.createLocalization as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0].locale);
      expect(locales).not.toContain("default");
    });

    it("leaves ASC-only locales alone without default/", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({ localizations: [], copyright: undefined });
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-en", attributes: { locale: "en-US" } },
      ]);
      await uploadMetadata({ client, appId: "app-1", versionId: "ver-1", metadataPath: "/m" });
      expect(client.appStoreVersions.updateLocalization).not.toHaveBeenCalled();
    });

    it("creates new localization when none exists", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [
          {
            locale: "ja",
            description: "Japanese description",
          },
        ],
        copyright: undefined,
      });
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      await uploadMetadata({
        client,
        appId: "app-1",
        versionId: "ver-1",
        metadataPath: "/path/to/metadata",
      });

      expect(client.appStoreVersions.createLocalization).toHaveBeenCalledWith(
        expect.objectContaining({
          versionId: "ver-1",
          locale: "ja",
          description: "Japanese description",
        })
      );
    });

    it("updates copyright when present in metadata", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [],
        copyright: "2026 Test Corp",
      });

      await uploadMetadata({
        client,
        appId: "app-1",
        versionId: "ver-1",
        metadataPath: "/path/to/metadata",
      });

      expect(client.appStoreVersions.update).toHaveBeenCalledWith("ver-1", {
        copyright: "2026 Test Corp",
      });
    });

    it("does not update copyright when absent from metadata", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [],
        copyright: undefined,
      });

      await uploadMetadata({
        client,
        appId: "app-1",
        versionId: "ver-1",
        metadataPath: "/path/to/metadata",
      });

      expect(client.appStoreVersions.update).not.toHaveBeenCalled();
    });

    it("maps all localization fields correctly", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [
          {
            locale: "en-US",
            description: "desc",
            keywords: "kw",
            releaseNotes: "notes",
            supportUrl: "https://support.example.com",
            marketingUrl: "https://marketing.example.com",
            promotionalText: "promo",
          },
        ],
        copyright: undefined,
      });
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);

      await uploadMetadata({
        client,
        appId: "app-1",
        versionId: "ver-1",
        metadataPath: "/path/to/metadata",
      });

      expect(client.appStoreVersions.updateLocalization).toHaveBeenCalledWith("loc-1", {
        description: "desc",
        keywords: "kw",
        whatsNew: "notes",
        supportUrl: "https://support.example.com",
        marketingUrl: "https://marketing.example.com",
        promotionalText: "promo",
      });
    });

    it("only includes non-empty fields in update", async () => {
      const client = createMockClient();
      (loadMetadata as ReturnType<typeof vi.fn>).mockResolvedValue({
        localizations: [
          {
            locale: "en-US",
            description: "desc",
            // no keywords, releaseNotes, etc.
          },
        ],
        copyright: undefined,
      });
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);

      await uploadMetadata({
        client,
        appId: "app-1",
        versionId: "ver-1",
        metadataPath: "/path/to/metadata",
      });

      const updateCall = (client.appStoreVersions.updateLocalization as ReturnType<typeof vi.fn>).mock.calls[0][1];
      expect(updateCall).toEqual({ description: "desc" });
      expect(updateCall).not.toHaveProperty("keywords");
    });
  });

  // ── uploadScreenshots ───────────────────────────────────────────────────

  describe("uploadScreenshots", () => {
    it("uploads screenshots with full flow: create set, reserve, upload, commit", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(["iphone_67_01.png"]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("png-data"));
      (client.appScreenshots.createSet as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "set-1",
        attributes: { screenshotDisplayType: "APP_IPHONE_67" },
      });
      (client.appScreenshots.reserveScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "ss-1",
        attributes: {
          uploadOperations: [
            {
              method: "PUT",
              url: "https://upload.example.com/chunk",
              offset: 0,
              length: 8,
              requestHeaders: [{ name: "Content-Type", value: "application/octet-stream" }],
            },
          ],
        },
      });

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(client.appScreenshots.createSet).toHaveBeenCalledWith({
        localizationId: "loc-1",
        screenshotDisplayType: "APP_IPHONE_67",
      });
      expect(client.appScreenshots.reserveScreenshot).toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledWith(
        "https://upload.example.com/chunk",
        expect.objectContaining({ method: "PUT" })
      );
      expect(client.appScreenshots.commitScreenshot).toHaveBeenCalledWith("ss-1", {
        sourceFileChecksum: expect.any(String),
        uploaded: true,
      });
    });

    it("skips a screenshot that has a _framed copy, keeping devices without one (fastlane ad12792f9)", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([
        "iphone_67_01.png",
        "iphone_67_01_framed.png",
        "ipad_pro_01.png",
      ]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("png-data"));
      (client.appScreenshots.createSet as ReturnType<typeof vi.fn>).mockImplementation(async (p: { screenshotDisplayType: string }) => ({
        id: `set-${p.screenshotDisplayType}`,
        attributes: { screenshotDisplayType: p.screenshotDisplayType },
      }));
      (client.appScreenshots.reserveScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "ss",
        attributes: { uploadOperations: [] },
      });

      await uploadScreenshots({ client, versionId: "ver-1", screenshotsPath: "/s" });

      const names = (client.appScreenshots.reserveScreenshot as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0].fileName);
      expect(names).toEqual(["iphone_67_01_framed.png", "ipad_pro_01.png"]);
    });

    it("skips locale dir that does not exist", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(client.appScreenshots.listSetsForLocalization).not.toHaveBeenCalled();
    });

    it("uses existing screenshot set when display type matches", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(["iphone_65_screen.png"]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("png"));
      (client.appScreenshots.listSetsForLocalization as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "existing-set", attributes: { screenshotDisplayType: "APP_IPHONE_65" } },
      ]);
      (client.appScreenshots.reserveScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "ss-1",
        attributes: { uploadOperations: null },
      });

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(client.appScreenshots.createSet).not.toHaveBeenCalled();
      expect(client.appScreenshots.reserveScreenshot).toHaveBeenCalledWith(
        expect.objectContaining({ setId: "existing-set" })
      );
    });

    it("skips files with unrecognized display type", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(["random_screenshot.png"]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("png"));

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(client.appScreenshots.reserveScreenshot).not.toHaveBeenCalled();
    });

    it("skips non-image files", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([
        "readme.txt",
        ".DS_Store",
        "notes.md",
      ]);

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(client.appScreenshots.reserveScreenshot).not.toHaveBeenCalled();
    });

    it("handles screenshots with no upload operations (null ops)", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(["6.7_shot.png"]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("data"));
      (client.appScreenshots.createSet as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "set-1",
        attributes: { screenshotDisplayType: "APP_IPHONE_67" },
      });
      (client.appScreenshots.reserveScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "ss-1",
        attributes: { uploadOperations: null },
      });

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(client.appScreenshots.commitScreenshot).toHaveBeenCalled();
    });
  });

  // ── detectDisplayType (tested through uploadScreenshots) ────────────────

  describe("detectDisplayType (integration)", () => {
    // We test display type detection via the uploadScreenshots flow

    const displayTypeCases: [string, string][] = [
      ["shot_6.7_01.png", "APP_IPHONE_67"],
      ["iphone_67_screen.png", "APP_IPHONE_67"],
      ["shot_6.5_01.png", "APP_IPHONE_65"],
      ["iphone_65_screen.png", "APP_IPHONE_65"],
      ["shot_5.5_01.png", "APP_IPHONE_55"],
      ["iphone_55_screen.png", "APP_IPHONE_55"],
      ["ipad_pro_3gen_screen.png", "APP_IPAD_PRO_3GEN_129"],
      ["shot_12.9_01.png", "APP_IPAD_PRO_3GEN_129"],
      ["ipad_pro_screen.png", "APP_IPAD_PRO_129"],
      ["ipad_screenshot.png", "APP_IPAD_PRO_129"],
    ];

    for (const [filename, expectedType] of displayTypeCases) {
      it(`detects ${expectedType} from filename "${filename}"`, async () => {
        const client = createMockClient();
        (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
          { id: "loc-1", attributes: { locale: "en-US" } },
        ]);
        (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
        (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([filename]);
        (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("data"));
        (client.appScreenshots.createSet as ReturnType<typeof vi.fn>).mockResolvedValue({
          id: "set-1",
          attributes: { screenshotDisplayType: expectedType },
        });
        (client.appScreenshots.reserveScreenshot as ReturnType<typeof vi.fn>).mockResolvedValue({
          id: "ss-1",
          attributes: { uploadOperations: null },
        });

        await uploadScreenshots({
          client,
          versionId: "ver-1",
          screenshotsPath: "/path/to/screenshots",
        });

        // Verify it was recognized and a set was created (or looked for)
        expect(client.appScreenshots.reserveScreenshot).toHaveBeenCalled();
      });
    }

    it("returns null for unrecognized filenames", async () => {
      const client = createMockClient();
      (client.appStoreVersions.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US" } },
      ]);
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(["unknown_device.png"]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(Buffer.from("data"));

      await uploadScreenshots({
        client,
        versionId: "ver-1",
        screenshotsPath: "/path/to/screenshots",
      });

      expect(client.appScreenshots.reserveScreenshot).not.toHaveBeenCalled();
    });
  });
});
