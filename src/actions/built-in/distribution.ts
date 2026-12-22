import { registerAction } from "../index.js";
import type { AppStoreConnectClient } from "../../client/index.js";

registerAction({
  name: "upload_to_testflight",
  aliases: ["pilot", "testflight"],
  description: "Upload a build to TestFlight",
  async run(params, ctx) {
    const pilot = await import("../../pilot/index.js");

    // Upload if IPA provided
    const ipaPath = (params.ipa ?? ctx.get("IPA_OUTPUT_PATH")) as string | undefined;
    if (ipaPath && params.api_key_id) {
      const uploadResult = await pilot.uploadToTestFlight({
        ipaPath,
        apiKeyId: params.api_key_id as string,
        apiIssuerId: params.api_issuer_id as string,
        apiPrivateKey: params.api_private_key as string,
        onOutput: params.on_output as ((chunk: string) => void) | undefined,
      });
      if (!uploadResult.success) {
        throw new Error(`Upload failed: ${uploadResult.output.slice(-500)}`);
      }
    }

    // Wait for processing
    const client = params.client as AppStoreConnectClient ?? ctx.get<AppStoreConnectClient>("client");
    if (client && params.bundle_id && params.build_number) {
      const build = await pilot.waitForProcessing(client, {
        bundleId: params.bundle_id as string,
        buildNumber: String(params.build_number),
        appVersion: (params.app_version ?? "1.0") as string,
      });
      ctx.set("PILOT_BUILD_ID", build.id);

      // Distribute
      const groups = (params.groups ?? params.beta_groups) as string[] | undefined;
      if (groups && groups.length > 0) {
        await pilot.distributeToGroups({
          client,
          buildId: build.id,
          groupNames: groups,
          changelog: params.changelog as string | undefined,
        });
      }

      // Changelog
      if (params.changelog && !groups) {
        await pilot.setChangelog({
          client,
          buildId: build.id,
          changelog: params.changelog as string,
          locale: params.locale as string | undefined,
        });
      }

      return build;
    }

    return { uploaded: true };
  },
});

registerAction({
  name: "upload_to_app_store",
  aliases: ["deliver", "appstore"],
  description: "Upload metadata and binary to App Store Connect",
  async run(params, ctx) {
    const { uploadToAppStore } = await import("../../deliver/index.js");
    const client = params.client as AppStoreConnectClient ?? ctx.get<AppStoreConnectClient>("client");
    if (!client) throw new Error("deliver: client is required");
    return uploadToAppStore({
      client,
      bundleIdentifier: (params.app_identifier ?? ctx.get("APP_IDENTIFIER")) as string,
      appVersion: params.app_version as string | undefined,
      ipaPath: (params.ipa ?? ctx.get("IPA_OUTPUT_PATH")) as string | undefined,
      metadataPath: params.metadata_path as string | undefined,
      screenshotsPath: params.screenshots_path as string | undefined,
      submitForReview: params.submit_for_review as boolean | undefined,
      skipBinaryUpload: params.skip_binary_upload as boolean | undefined,
      skipMetadata: params.skip_metadata as boolean | undefined,
      skipScreenshots: params.skip_screenshots as boolean | undefined,
      force: params.force as boolean | undefined,
      apiKeyId: params.api_key_id as string | undefined,
      apiIssuerId: params.api_issuer_id as string | undefined,
      apiPrivateKey: params.api_private_key as string | undefined,
      onOutput: params.on_output as ((chunk: string) => void) | undefined,
    });
  },
});

registerAction({
  name: "produce",
  aliases: ["create_app_online"],
  description: "Register a new app on Apple Developer Portal and App Store Connect",
  async run(params, ctx) {
    const { createApp } = await import("../../produce/index.js");
    const client = params.client as AppStoreConnectClient ?? ctx.get<AppStoreConnectClient>("client");
    if (!client) throw new Error("produce: client is required");
    return createApp({
      client,
      bundleIdentifier: (params.app_identifier ?? ctx.get("APP_IDENTIFIER")) as string,
      appName: (params.app_name ?? params.name) as string,
      sku: params.sku as string | undefined,
      primaryLocale: params.primary_locale as string | undefined,
    });
  },
});

// ── update_app_age_rating (fastlane 3f73c2197) ─────────────────────────────

/** Spaceship AgeRatingDeclaration::LEGACY_AGE_RATING_ITC_MAP. */
const LEGACY_AGE_RATING_ITC_MAP: Record<string, string> = {
  CARTOON_FANTASY_VIOLENCE: "violenceCartoonOrFantasy",
  REALISTIC_VIOLENCE: "violenceRealistic",
  PROLONGED_GRAPHIC_SADISTIC_REALISTIC_VIOLENCE: "violenceRealisticProlongedGraphicOrSadistic",
  PROFANITY_CRUDE_HUMOR: "profanityOrCrudeHumor",
  MATURE_SUGGESTIVE: "matureOrSuggestiveThemes",
  HORROR: "horrorOrFearThemes",
  MEDICAL_TREATMENT_INFO: "medicalOrTreatmentInformation",
  ALCOHOL_TOBACCO_DRUGS: "alcoholTobaccoOrDrugUseOrReferences",
  GAMBLING: "gamblingSimulated",
  SEXUAL_CONTENT_NUDITY: "sexualContentOrNudity",
  GRAPHIC_SEXUAL_CONTENT_NUDITY: "sexualContentGraphicAndNudity",
  UNRESTRICTED_WEB_ACCESS: "unrestrictedWebAccess",
  GAMBLING_CONTESTS: "gamblingAndContests",
};

/** Declaration attributes that are booleans; every other one is a NONE/INFREQUENT_OR_MILD/FREQUENT_OR_INTENSE rating. */
const AGE_RATING_BOOLEAN_KEYS = new Set([
  "advertising", "ageAssurance", "datingAndRelationships", "gambling", "gamblingAndContests",
  "healthOrWellnessTopics", "lootBox", "messagingAndChat", "parentalControls", "sharedLocation",
  "socialMedia", "socialMediaAgeRestricted", "unrestrictedWebAccess", "userGeneratedContent",
]);

const LEGACY_RATING_VALUES: Record<number, string> = { 0: "NONE", 1: "INFREQUENT_OR_MILD", 2: "FREQUENT_OR_INTENSE" };
const LEGACY_BOOLEAN_VALUES: Record<number, boolean> = { 0: false, 1: true };

/**
 * Spaceship's map_key_from_itc / map_value_from_itc / map_deprecation_if_possible:
 * turn a deliver age rating JSON (legacy ITC keys and 0/1/2 values, or App Store
 * Connect keys) into ageRatingDeclarations attributes.
 */
export function buildAgeRatingAttributes(config: Record<string, unknown>): {
  attributes: Record<string, unknown>;
  messages: string[];
} {
  const attributes: Record<string, unknown> = {};
  for (const [rawKey, value] of Object.entries(config)) {
    const stripped = rawKey.replace(/MZGenre\./g, "");
    if (!stripped) continue;
    const key = LEGACY_AGE_RATING_ITC_MAP[stripped] ?? stripped;
    if (AGE_RATING_BOOLEAN_KEYS.has(key)) {
      attributes[key] = typeof value === "number" && value in LEGACY_BOOLEAN_VALUES ? LEGACY_BOOLEAN_VALUES[value] : value;
    } else {
      attributes[key] = typeof value === "number" && value in LEGACY_RATING_VALUES ? LEGACY_RATING_VALUES[value] : value;
    }
  }

  const messages: string[] = [];
  if ("gamblingAndContests" in attributes) {
    const value = attributes.gamblingAndContests;
    delete attributes.gamblingAndContests;
    if (value !== null && value !== undefined) {
      messages.push("Age Rating 'gamblingAndContests' has been deprecated and split into 'gambling' and 'contests'");
      attributes.gambling = value;
      attributes.contests = value === true ? value : "NONE";
    }
  }
  return { attributes, messages };
}

/** Spaceship App#fetch_edit_app_info: the app info in one of these states can be edited. */
const EDITABLE_APP_INFO_STATES = new Set([
  "PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "WAITING_FOR_REVIEW",
]);

registerAction({
  name: "update_app_age_rating",
  description: "Update your app's age rating on App Store Connect, and nothing else",
  async run(params, ctx) {
    const client = (params.client as AppStoreConnectClient | undefined) ?? ctx.get<AppStoreConnectClient>("client");
    if (!client) throw new Error("update_app_age_rating: client is required (set it with app_store_connect_api_key)");
    const appIdentifier = (params.app_identifier ?? ctx.get("APP_IDENTIFIER") ?? process.env.DELIVER_APP_IDENTIFIER) as string | undefined;
    if (!appIdentifier) throw new Error("update_app_age_rating: app_identifier is required");

    let config = params.age_rating_config as Record<string, unknown> | undefined;
    if (!config) {
      const configPath = (params.age_rating_config_path ?? process.env.DELIVER_AGE_RATING_CONFIG_PATH) as string | undefined;
      if (!configPath) throw new Error("update_app_age_rating: age_rating_config_path is required");
      const { readFile } = await import("node:fs/promises");
      let text: string;
      try {
        text = await readFile(configPath, "utf-8");
      } catch (err) {
        throw new Error(`Could not read age rating configuration file '${configPath}': ${(err as Error).message}`);
      }
      try {
        config = JSON.parse(text) as Record<string, unknown>;
      } catch (err) {
        throw new Error(`Invalid JSON in age rating configuration file '${configPath}': ${(err as Error).message}`);
      }
    }

    const app = await client.apps.findByBundleId(appIdentifier);
    if (!app) throw new Error(`Could not find app with identifier '${appIdentifier}'`);

    const infos = await client.appInfos.listForApp(app.id);
    const editable = infos.find((i) => EDITABLE_APP_INFO_STATES.has((i.attributes.state ?? i.attributes.appStoreState ?? "") as string));
    if (!editable) {
      throw new Error(
        `Could not fetch editable app info for '${appIdentifier}'. Ensure the app is in an editable state in App Store Connect.`
      );
    }

    const withDeclaration = await client.appInfos.get(editable.id, { include: "ageRatingDeclaration" });
    const rel = withDeclaration.relationships?.ageRatingDeclaration?.data;
    const declarationId = rel && !Array.isArray(rel) ? rel.id : undefined;
    if (!declarationId) throw new Error(`Could not fetch age rating declaration for '${appIdentifier}'`);

    const { attributes, messages } = buildAgeRatingAttributes(config);
    const log = params.on_log as ((msg: string) => void) | undefined;
    for (const m of messages) log?.(m);

    type DeclarationUpdate = Parameters<AppStoreConnectClient["ageRatingDeclarations"]["update"]>[1];
    await client.ageRatingDeclarations.update(declarationId, attributes as DeclarationUpdate);
    log?.(`Successfully updated age rating for '${appIdentifier}'`);
    return true;
  },
});
