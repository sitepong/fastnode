import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, extname } from "node:path";
import { createHash } from "node:crypto";
import type { AppStoreConnectClient } from "../client/index.js";
import type { Platform, ReleaseType } from "../types/index.js";
import { loadMetadata, type LocalizedFields } from "./metadata.js";
import { runUploadOperations, skipFramedOriginals, uploadAssetLibrary } from "./assets.js";
import type { ReviewSubmission } from "../resources/review-submissions.js";
import { IN_PROGRESS_REVIEW_SUBMISSION_STATES } from "../resources/review-submissions.js";
import type { ReviewSubmissionItem } from "../resources/review-submission-items.js";

export { loadMetadata, applyDefaults, DEFAULT_LOCALE_DIR } from "./metadata.js";
export type { LocalizedMetadata, LocalizedFields, MetadataSet } from "./metadata.js";
export * from "./custom-product-pages.js";
export {
  ASSET_FOLDERS,
  uploadAssetLibrary,
  uploadLibraryAsset,
  resolveImageGroups,
  readImageSize,
  categoryFor,
  skipFramedOriginals,
} from "./assets.js";
export type { PlaceAssetsResult, UploadedAsset } from "./assets.js";

export interface DeliverOptions {
  client: AppStoreConnectClient;
  bundleIdentifier: string;
  appVersion?: string;
  platform?: Platform;
  ipaPath?: string;
  pkgPath?: string;
  metadataPath?: string;
  screenshotsPath?: string;
  submitForReview?: boolean;
  automaticRelease?: boolean;
  releaseType?: ReleaseType;
  skipBinaryUpload?: boolean;
  skipMetadata?: boolean;
  skipScreenshots?: boolean;
  /**
   * App Asset Library folder: `<locale>/{screenshots,previews,header,search_results}/…`.
   * Places screenshots, previews and creative assets (product page header,
   * search results) on the version. See ASSET_FOLDERS.
   */
  assetsPath?: string;
  /** Route `screenshotsPath` through the asset library instead of the deprecated screenshot sets. */
  useAssetLibrary?: boolean;
  /** Replace existing placements in each slot we upload into (fastlane's overwrite_screenshots). */
  overwriteAssets?: boolean;
  skipAssets?: boolean;
  /**
   * Upload `screenshotsPath` / `assetsPath` to this custom product page
   * ("Product Page ID" in App Store Connect) instead of the App Store version.
   * Only screenshots and assets are uploaded: metadata, binary and the
   * submission are skipped (fastlane 0c07bb5dc).
   */
  customProductPageId?: string;
  force?: boolean;
  apiKeyId?: string;
  apiIssuerId?: string;
  apiPrivateKey?: string;
  copyright?: string;
  onOutput?: (chunk: string) => void;
}

export interface DeliverResult {
  appId: string;
  /** App Store version id, or the custom product page version id with `customProductPageId`. */
  versionId: string;
  submitted: boolean;
}

export async function uploadToAppStore(options: DeliverOptions): Promise<DeliverResult> {
  const platform = options.platform ?? "IOS";

  // Find app
  const app = await options.client.apps.findByBundleId(options.bundleIdentifier);
  if (!app) throw new Error(`App not found: ${options.bundleIdentifier}`);

  if (options.customProductPageId) {
    return uploadCustomProductPageScreenshots(options, app.id);
  }

  // Find or create version
  const versions = await options.client.appStoreVersions.listForApp(app.id, {
    filter: { platform },
  });

  let version = versions.find(
    (v) =>
      v.attributes.appStoreState === "PREPARE_FOR_SUBMISSION" ||
      v.attributes.appStoreState === "DEVELOPER_REJECTED"
  );

  if (!version && options.appVersion) {
    version = await options.client.appStoreVersions.create({
      appId: app.id,
      versionString: options.appVersion,
      platform,
      releaseType: options.releaseType,
    });
  }

  if (!version) {
    throw new Error("No editable app store version found. Pass appVersion to create one.");
  }

  // Upload metadata
  if (!options.skipMetadata && options.metadataPath && existsSync(options.metadataPath)) {
    await uploadMetadata({
      client: options.client,
      appId: app.id,
      versionId: version.id,
      metadataPath: options.metadataPath,
    });
  }

  // Set copyright
  if (options.copyright) {
    await options.client.appStoreVersions.update(version.id, {
      copyright: options.copyright,
    });
  }

  const log = (line: string) => options.onOutput?.(`${line}\n`);

  // Upload screenshots
  if (!options.skipScreenshots && options.screenshotsPath && existsSync(options.screenshotsPath)) {
    if (options.useAssetLibrary) {
      await uploadAssetLibrary({
        client: options.client,
        appId: app.id,
        versionId: version.id,
        assetsPath: options.screenshotsPath,
        folders: {},
        rootPlacementType: "APP_SCREENSHOT",
        overwrite: options.overwriteAssets,
        log,
      });
    } else {
      await uploadScreenshots({
        client: options.client,
        versionId: version.id,
        screenshotsPath: options.screenshotsPath,
      });
    }
  }

  // Upload asset library media: screenshots, previews, header, search results
  if (!options.skipAssets && options.assetsPath && existsSync(options.assetsPath)) {
    await uploadAssetLibrary({
      client: options.client,
      appId: app.id,
      versionId: version.id,
      assetsPath: options.assetsPath,
      overwrite: options.overwriteAssets,
      log,
    });
  }

  // Upload binary
  if (!options.skipBinaryUpload) {
    const binaryPath = options.ipaPath ?? options.pkgPath;
    if (binaryPath && options.apiKeyId && options.apiIssuerId) {
      const { uploadWithAltool } = await import("../xcode/upload.js");
      await uploadWithAltool({
        filePath: binaryPath,
        apiKeyId: options.apiKeyId,
        apiIssuerId: options.apiIssuerId,
        apiPrivateKey: options.apiPrivateKey,
        onOutput: options.onOutput,
      });
    }
  }

  // Submit for review
  let submitted = false;
  if (options.submitForReview) {
    await submitForReview({
      client: options.client,
      appId: app.id,
      versionId: version.id,
      platform,
      log,
    });
    submitted = true;
  }

  return { appId: app.id, versionId: version.id, submitted };
}

/** Upload screenshots and assets to a custom product page, and nothing else. */
async function uploadCustomProductPageScreenshots(options: DeliverOptions, appId: string): Promise<DeliverResult> {
  const log = (line: string) => options.onOutput?.(`${line}\n`);
  if (options.skipScreenshots) {
    throw new Error("customProductPageId cannot be used with skipScreenshots: screenshots are the only thing uploaded to a custom product page");
  }
  const pageId = options.customProductPageId!.trim();
  if (!pageId) throw new Error("customProductPageId is empty");
  log(
    `Uploading screenshots to the Custom Product Page '${pageId}' only. ` +
      "Metadata, the binary and the submission for review are skipped."
  );

  const runs: Array<Parameters<typeof uploadAssetLibrary>[0]> = [];
  if (options.screenshotsPath && existsSync(options.screenshotsPath)) {
    runs.push({ client: options.client, appId, versionId: "", assetsPath: options.screenshotsPath, folders: {}, rootPlacementType: "APP_SCREENSHOT", overwrite: options.overwriteAssets, customProductPageId: pageId, log });
  }
  if (!options.skipAssets && options.assetsPath && existsSync(options.assetsPath)) {
    runs.push({ client: options.client, appId, versionId: "", assetsPath: options.assetsPath, overwrite: options.overwriteAssets, customProductPageId: pageId, log });
  }
  if (!runs.length) throw new Error("customProductPageId needs a screenshotsPath or assetsPath to upload");

  let versionId = "";
  for (const run of runs) {
    const result = await uploadAssetLibrary(run);
    versionId = result.customProductPageVersionId ?? versionId;
  }
  return { appId, versionId, submitted: false };
}

/**
 * Submit the version for App Review with a review submission (Apple
 * deprecated appStoreVersionSubmissions). Mirrors fastlane 26564c140:
 *
 *  1. Refuse if an in-progress submission holds anything but non-version
 *     items: Apple allows one app-version submission alongside an
 *     items-only one (e.g. a custom product page in review).
 *  2. Reuse the open READY_FOR_REVIEW submission if empty, else create one;
 *     refuse if it already holds items we didn't add.
 *  3. Add the version as an item, wait for READY_FOR_REVIEW, confirm.
 */
export async function submitForReview(options: {
  client: AppStoreConnectClient;
  appId: string;
  versionId: string;
  platform?: Platform;
  /** Polls of the version state before confirming; fastlane waits 10 × 15 s. */
  pollIntervalMs?: number;
  pollAttempts?: number;
  log?: (line: string) => void;
}): Promise<ReviewSubmission> {
  const { client, appId, versionId } = options;
  const platform = options.platform ?? "IOS";
  const log = options.log ?? (() => {});

  const inProgress = await client.reviewSubmissions.listForApp(appId, {
    states: IN_PROGRESS_REVIEW_SUBMISSION_STATES,
    platform,
  });
  for (const submission of inProgress) {
    if (!(await isItemsOnly(client, submission.id))) {
      throw new Error("Cannot submit for review - A review submission is already in progress");
    }
  }

  let submission = (
    await client.reviewSubmissions.listForApp(appId, { states: ["READY_FOR_REVIEW"], platform })
  )[0];
  if (submission) {
    const items = await client.reviewSubmissionItems.listForSubmission(submission.id);
    if (items.length) {
      throw new Error(
        "Cannot submit for review - A review submission already exists with items not managed by fastnode. " +
          "Please cancel or remove items from submission for the App Store Connect website"
      );
    }
  } else {
    submission = await client.reviewSubmissions.createReviewSubmission({ appId, platform });
  }

  await client.reviewSubmissionItems.create({ reviewSubmissionId: submission.id, appStoreVersionId: versionId });

  const attempts = options.pollAttempts ?? 10;
  const interval = options.pollIntervalMs ?? 15_000;
  for (let i = 0; i < attempts; i++) {
    const version = await client.appStoreVersions.get(versionId);
    const attrs = version.attributes as { appVersionState?: string; appStoreState?: string };
    if ((attrs.appVersionState ?? attrs.appStoreState) === "READY_FOR_REVIEW") break;
    log("Waiting for the state of the version to become READY_FOR_REVIEW...");
    if (interval > 0) await new Promise((r) => setTimeout(r, interval));
  }

  const confirmed = await client.reviewSubmissions.confirmReviewSubmission(submission.id);
  log("Successfully submitted the app for review!");
  return confirmed;
}

/**
 * True when every active item of the submission is explicitly linked to no
 * App Store version (spaceship ReviewSubmission#items_only?). An empty or
 * unreadable submission is not items-only.
 */
export async function isItemsOnly(client: AppStoreConnectClient, submissionId: string): Promise<boolean> {
  const items = await activeItems(client, submissionId);
  if (!items.length) return false;
  return items.every((item) => {
    const rel = item.relationships?.appStoreVersion;
    return rel !== undefined && "data" in rel && rel.data === null;
  });
}

/** True when an active item of the submission links an App Store version. */
export async function includesAppStoreVersion(client: AppStoreConnectClient, submissionId: string): Promise<boolean> {
  const items = await activeItems(client, submissionId);
  return items.some((item) => {
    const data = item.relationships?.appStoreVersion?.data as { type?: string; id?: string } | null | undefined;
    return !!data && !Array.isArray(data) && data.type === "appStoreVersions" && !!data.id;
  });
}

async function activeItems(client: AppStoreConnectClient, submissionId: string): Promise<ReviewSubmissionItem[]> {
  const items = await client.reviewSubmissionItems.listForSubmission(submissionId, { include: "appStoreVersion" });
  // Apple can keep a removed item's version linkage.
  return items.filter((i) => i.attributes?.state !== "REMOVED");
}

export async function uploadMetadata(options: {
  client: AppStoreConnectClient;
  appId: string;
  versionId: string;
  metadataPath: string;
}): Promise<void> {
  const metadata = await loadMetadata(options.metadataPath);

  // Get existing localizations
  const existingLocs = await options.client.appStoreVersions.getLocalizations(options.versionId);

  const versionAttrs = (loc: LocalizedFields) => {
    const attrs: Record<string, string | undefined> = {};
    if (loc.description) attrs.description = loc.description;
    if (loc.keywords) attrs.keywords = loc.keywords;
    if (loc.releaseNotes) attrs.whatsNew = loc.releaseNotes;
    if (loc.supportUrl) attrs.supportUrl = loc.supportUrl;
    if (loc.marketingUrl) attrs.marketingUrl = loc.marketingUrl;
    if (loc.promotionalText) attrs.promotionalText = loc.promotionalText;
    return attrs;
  };

  for (const loc of metadata.localizations) {
    const existing = existingLocs.find((e) => e.attributes.locale === loc.locale);
    const attrs = versionAttrs(loc);

    if (existing) {
      await options.client.appStoreVersions.updateLocalization(existing.id, attrs);
    } else {
      await options.client.appStoreVersions.createLocalization({
        versionId: options.versionId,
        locale: loc.locale,
        ...attrs,
      });
    }
  }

  // Locales that exist only on App Store Connect get the default/ values too
  // (fastlane 8316fa05c). "default" itself is never sent as a locale.
  if (metadata.defaults) {
    const local = new Set(metadata.localizations.map((l) => l.locale));
    for (const existing of existingLocs) {
      if (local.has(existing.attributes.locale)) continue;
      // Like fastlane, the locale has no local values, so every default applies.
      const attrs = versionAttrs(metadata.defaults);
      if (Object.keys(attrs).length) {
        await options.client.appStoreVersions.updateLocalization(existing.id, attrs);
      }
    }
  }

  // Update copyright
  if (metadata.copyright) {
    await options.client.appStoreVersions.update(options.versionId, {
      copyright: metadata.copyright,
    });
  }
}

/**
 * Legacy screenshot-set upload. Apple deprecated screenshot sets in ASC API
 * 4.5.1 — prefer `uploadAssetLibrary` (or `useAssetLibrary: true`).
 */
export async function uploadScreenshots(options: {
  client: AppStoreConnectClient;
  versionId: string;
  screenshotsPath: string;
}): Promise<void> {
  const localizations = await options.client.appStoreVersions.getLocalizations(options.versionId);

  for (const loc of localizations) {
    const localeDir = join(options.screenshotsPath, loc.attributes.locale);
    if (!existsSync(localeDir)) continue;

    const sets = await options.client.appScreenshots.listSetsForLocalization(loc.id);
    const images = (await readdir(localeDir)).filter((f) =>
      [".png", ".jpg", ".jpeg"].includes(extname(f).toLowerCase())
    );
    // Skip only the screenshots that have a `_framed` copy (fastlane ad12792f9).
    const files = skipFramedOriginals(images).kept;

    for (const file of files) {
      const filePath = join(localeDir, file);
      const fileData = await readFile(filePath);
      const checksum = createHash("md5").update(fileData).digest("hex");

      // Determine display type from filename convention
      const displayType = detectDisplayType(file);
      if (!displayType) continue;

      // Find or create screenshot set
      let set = sets.find((s) => s.attributes.screenshotDisplayType === displayType);
      if (!set) {
        set = await options.client.appScreenshots.createSet({
          localizationId: loc.id,
          screenshotDisplayType: displayType,
        });
      }

      // Reserve, upload, commit
      const reserved = await options.client.appScreenshots.reserveScreenshot({
        setId: set.id,
        fileName: file,
        fileSize: fileData.length,
      });

      await runUploadOperations(reserved.attributes.uploadOperations ?? [], fileData);

      await options.client.appScreenshots.commitScreenshot(reserved.id, {
        sourceFileChecksum: checksum,
        uploaded: true,
      });
    }
  }
}

function detectDisplayType(filename: string): string | null {
  const lower = filename.toLowerCase();
  if (lower.includes("6.7") || lower.includes("iphone_67")) return "APP_IPHONE_67";
  if (lower.includes("6.5") || lower.includes("iphone_65")) return "APP_IPHONE_65";
  if (lower.includes("5.5") || lower.includes("iphone_55")) return "APP_IPHONE_55";
  if (lower.includes("ipad_pro_3gen") || lower.includes("12.9")) return "APP_IPAD_PRO_3GEN_129";
  if (lower.includes("ipad_pro") || lower.includes("ipad")) return "APP_IPAD_PRO_129";
  return null;
}
