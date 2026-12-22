import { Command } from "commander";

export function createDeliverCommand(): Command {
  return new Command("deliver")
    .description("Upload metadata and binary to App Store Connect")
    .option("-a, --app-identifier <id>", "Bundle identifier")
    .option("-i, --ipa <path>", "Path to IPA file")
    .option("-m, --metadata-path <path>", "Path to metadata directory")
    .option("--screenshots-path <path>", "Path to screenshots directory")
    .option("--submit-for-review", "Submit for review after upload")
    .option("--skip-binary-upload", "Skip binary upload")
    .option("--skip-metadata", "Skip metadata upload")
    .option("--skip-screenshots", "Skip screenshot upload")
    .option(
      "--assets-path <path>",
      "App Asset Library folder: <locale>/{screenshots,previews,header,search_results}/"
    )
    .option("--asset-library", "Upload --screenshots-path through the App Asset Library (screenshot sets are deprecated)")
    .option("--overwrite-assets", "Replace existing placements in each slot that gets new files")
    .option("--skip-assets", "Skip asset library upload")
    .option("--app-version <version>", "App version string")
    .option(
      "--custom-product-page-id <id>",
      "Upload the screenshots to this Custom Product Page ('Product Page ID' in App Store Connect). Only screenshots are uploaded: metadata, binary and submission are skipped",
      process.env.DELIVER_CUSTOM_PRODUCT_PAGE_ID
    )
    .action(async (opts) => {
      const { resolveClientFromEnv } = await import("../options.js");
      const { uploadToAppStore } = await import("../../deliver/index.js");

      const client = await resolveClientFromEnv();
      const bundleId = opts.appIdentifier ?? process.env.APP_IDENTIFIER;
      if (!bundleId) { console.error("--app-identifier is required"); process.exit(1); }

      const result = await uploadToAppStore({
        client,
        bundleIdentifier: bundleId,
        appVersion: opts.appVersion,
        ipaPath: opts.ipa,
        metadataPath: opts.metadataPath,
        screenshotsPath: opts.screenshotsPath,
        submitForReview: opts.submitForReview,
        skipBinaryUpload: opts.skipBinaryUpload,
        skipMetadata: opts.skipMetadata,
        skipScreenshots: opts.skipScreenshots,
        assetsPath: opts.assetsPath,
        useAssetLibrary: opts.assetLibrary,
        overwriteAssets: opts.overwriteAssets,
        skipAssets: opts.skipAssets,
        customProductPageId: opts.customProductPageId,
        onOutput: (chunk) => process.stdout.write(chunk),
      });

      console.log(`App: ${result.appId}`);
      console.log(`Version: ${result.versionId}`);
      console.log(`Submitted: ${result.submitted}`);
    });
}
