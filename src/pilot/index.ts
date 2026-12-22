import emojiRegex from "emoji-regex";
import type { AppStoreConnectClient } from "../client/index.js";
import { AppStoreConnectError } from "../client/request.js";
import type { Build } from "../types/index.js";
import type {
  PilotUploadOptions,
  UploadBackend,
  UploadResult,
} from "./types.js";
import { uploadWithAltool } from "./upload-altool.js";
import { uploadWithTransporter } from "./upload-transporter.js";

export type { PilotUploadOptions, UploadBackend, UploadResult } from "./types.js";
export { uploadWithAltool } from "./upload-altool.js";
export { uploadWithTransporter } from "./upload-transporter.js";
export {
  classifyUploadError,
  isTransientUploadError,
} from "./classify.js";
export type { TransientUploadError } from "./classify.js";
export { resolveTransporter, verifyJava } from "./transporter-install.js";

export interface PilotDistributeOptions {
  client: AppStoreConnectClient;
  buildId: string;
  /** Beta groups to distribute to, each matched by name or by id (fastlane 4eadc9756). */
  groupNames?: string[];
  changelog?: string;
  locale?: string;
  expirePreviousBuilds?: boolean;
  submitForReview?: boolean;
  log?: (line: string) => void;
}

/**
 * External build states (spaceship BuildBetaDetail::ExternalState).
 * NOT_APPLICABLE is what Apple reports for builds that never go to
 * external testing (fastlane 23c8041f7).
 */
export const EXTERNAL_BUILD_STATES = [
  "PROCESSING",
  "PROCESSING_EXCEPTION",
  "MISSING_EXPORT_COMPLIANCE",
  "READY_FOR_BETA_TESTING",
  "IN_BETA_TESTING",
  "EXPIRED",
  "READY_FOR_BETA_SUBMISSION",
  "IN_EXPORT_COMPLIANCE_REVIEW",
  "WAITING_FOR_BETA_REVIEW",
  "IN_BETA_REVIEW",
  "BETA_REJECTED",
  "BETA_APPROVED",
  "NOT_APPLICABLE",
] as const;
export type ExternalBuildState = (typeof EXTERNAL_BUILD_STATES)[number];

/** True when a group's name or id is one of `identifiers` (spaceship BetaGroup#matches_identifiers?). */
export function groupMatches(
  group: { id: string; attributes: { name?: string | null } },
  identifiers: string[]
): boolean {
  return identifiers.some((x) => x === group.id || x === group.attributes.name);
}

/** Message fastlane logs when a build is not submitted for beta review, by external state. */
export function betaReviewStateMessage(state: string, build = "Build"): { level: "info" | "important"; message: string } {
  switch (state) {
    case "WAITING_FOR_BETA_REVIEW":
    case "IN_BETA_REVIEW":
      return { level: "info", message: `${build} has already been submitted for beta review (external state: ${state})` };
    case "BETA_APPROVED":
    case "IN_BETA_TESTING":
      return { level: "info", message: `${build} has already been approved for beta testing (external state: ${state})` };
    case "BETA_REJECTED":
      return { level: "important", message: `${build} was rejected during beta review (external state: ${state})` };
    default:
      return { level: "info", message: `${build} cannot be submitted for beta review (external state: ${state})` };
  }
}

// ── Upload ─────────────────────────────────────────────────────────────────

/**
 * Upload a build to TestFlight.
 *
 * Selects the upload backend based on the host OS:
 *   - macOS → altool (ships with Xcode CLI)
 *   - Linux → iTMSTransporter (standalone Java tool from Apple)
 *
 * Pass `backend` to force a specific path, e.g. for testing the
 * Linux path on a mac dev machine.
 */
export async function uploadToTestFlight(
  options: PilotUploadOptions
): Promise<UploadResult> {
  const backend = selectBackend(options.backend ?? "auto");
  if (backend === "altool") {
    return uploadWithAltool(options);
  }
  return uploadWithTransporter(options);
}

function selectBackend(pref: UploadBackend | "auto"): UploadBackend {
  if (pref !== "auto") return pref;
  return process.platform === "darwin" ? "altool" : "transporter";
}

// ── Wait for Processing ────────────────────────────────────────────────────

export async function waitForProcessing(
  client: AppStoreConnectClient,
  params: {
    bundleId: string;
    buildNumber: string;
    appVersion: string;
    timeout?: number;
    pollInterval?: number;
  }
): Promise<Build> {
  const timeout = params.timeout ?? 1_800_000; // 30 min
  const pollInterval = params.pollInterval ?? 30_000; // 30s
  const deadline = Date.now() + timeout;

  // Find app
  const app = await client.apps.findByBundleId(params.bundleId);
  if (!app) throw new Error(`App not found for bundle ID: ${params.bundleId}`);

  while (Date.now() < deadline) {
    const builds = await client.builds.list({
      filter: {
        app: app.id,
        version: params.buildNumber,
        "preReleaseVersion.version": params.appVersion,
      },
      maxItems: 1,
    });

    if (builds.length > 0) {
      const build = builds[0];
      const state = build.attributes.processingState;

      if (state === "VALID") return build;
      if (state === "FAILED" || state === "INVALID") {
        throw new Error(`Build processing ${state}: ${params.buildNumber}`);
      }
    }

    await sleep(pollInterval);
  }

  throw new Error(
    `Timeout waiting for build ${params.buildNumber} after ${timeout / 1000}s`
  );
}

// ── Distribute ─────────────────────────────────────────────────────────────

export async function distributeToGroups(
  options: PilotDistributeOptions
): Promise<string[]> {
  const groupNames = options.groupNames ?? [];
  if (groupNames.length === 0) return [];

  // Get the build's app
  const build = await options.client.builds.get(options.buildId, {
    include: "app",
  });
  const appId =
    build.relationships?.app?.data?.id;
  if (!appId) throw new Error("Could not determine app for build");

  // Set changelog if provided
  if (options.changelog) {
    await setChangelog({
      client: options.client,
      buildId: options.buildId,
      changelog: options.changelog,
      locale: options.locale,
    });
  }

  // Expire previous builds if requested
  if (options.expirePreviousBuilds) {
    const allBuilds = await options.client.builds.list({
      filter: { app: appId, expired: "false" },
      maxItems: 50,
    });
    for (const b of allBuilds) {
      if (b.id !== options.buildId) {
        await options.client.builds.expireBuild(b.id).catch(() => {});
      }
    }
  }

  // Find and add to groups, matching each by name or id
  const allGroups = await options.client.betaGroups.listForApp(appId);
  const matched: string[] = [];
  const added = new Set<string>();

  for (const identifier of groupNames) {
    const group = allGroups.find((g) => groupMatches(g, [identifier]));
    if (!group || added.has(group.id)) continue;
    added.add(group.id);

    try {
      await options.client.betaGroups.addBuilds(group.id, [options.buildId]);
      matched.push(identifier);
    } catch (err) {
      // 409 = already added, that's fine
      if (err instanceof AppStoreConnectError && err.status === 409) {
        matched.push(identifier);
      }
    }
  }

  // Submit for beta review only when the build can be submitted; otherwise
  // say why (fastlane 23c8041f7). Real failures are not swallowed.
  if (options.submitForReview) {
    const log = options.log ?? (() => {});
    const detail = await options.client.builds.getBetaDetail(options.buildId);
    const state = detail.attributes.externalBuildState;
    if (state === "READY_FOR_BETA_SUBMISSION") {
      await options.client.builds.submitForBetaReview(options.buildId);
      log(`Build ${options.buildId} submitted for beta review`);
    } else {
      const { level, message } = betaReviewStateMessage(state, `Build ${options.buildId}`);
      log(level === "important" ? `warning: ${message}` : message);
    }
  }

  return matched;
}

// ── Testers ────────────────────────────────────────────────────────────────

/**
 * Add a tester to the app's beta groups (matched by name or id) with an API
 * key, like fastlane 510da5c2a. A new tester is created in the first group
 * and added to the others with one request; an existing tester is added only
 * to the groups they are missing, since Apple rejects the whole request when
 * it names a group the tester is already in.
 */
export async function addTester(options: {
  client: AppStoreConnectClient;
  appId: string;
  email: string;
  firstName?: string;
  lastName?: string;
  groups: string[];
}): Promise<{ testerId: string | null; created: boolean; groupIds: string[] }> {
  const { client, email } = options;
  if (!options.groups.length) throw new Error("You must provide 1 or more groups");
  const groups = (await client.betaGroups.listForApp(options.appId)).filter((g) =>
    groupMatches(g, options.groups)
  );
  if (!groups.length) return { testerId: null, created: false, groupIds: [] };

  const existing = await client.betaTesters.findByEmail(email);
  if (!existing) {
    const tester = await client.betaTesters.create({
      email,
      firstName: options.firstName,
      lastName: options.lastName,
      betaGroupIds: groups.map((g) => g.id),
    });
    return { testerId: tester.id, created: true, groupIds: groups.map((g) => g.id) };
  }

  // include=betaGroups lists only 10 of a tester's groups: check each group.
  const missing: string[] = [];
  for (const g of groups) {
    const inGroup = await client.betaTesters.list({ filter: { email, betaGroups: g.id }, limit: 1 });
    if (!inGroup.length) missing.push(g.id);
  }
  await client.betaTesters.addToBetaGroups(existing.id, missing);
  return { testerId: existing.id, created: false, groupIds: missing };
}

// ── Changelog ──────────────────────────────────────────────────────────────

export async function setChangelog(options: {
  client: AppStoreConnectClient;
  buildId: string;
  changelog: string;
  locale?: string;
}): Promise<void> {
  const locale = options.locale ?? "en-US";
  const sanitized = sanitizeChangelog(options.changelog);

  const localizations = await options.client.builds.getLocalizations(
    options.buildId
  );
  const existing = localizations.find(
    (l) => l.attributes.locale === locale
  );

  if (existing) {
    await options.client.builds.updateLocalization(existing.id, {
      whatsNew: sanitized,
    });
  } else {
    await options.client.builds.createLocalization({
      buildId: options.buildId,
      locale,
      whatsNew: sanitized,
    });
  }
}

// ── Expire ─────────────────────────────────────────────────────────────────

export async function expireBuild(
  client: AppStoreConnectClient,
  buildId: string
): Promise<void> {
  await client.builds.expireBuild(buildId);
}

// ── Helpers ────────────────────────────────────────────────────────────────

function sanitizeChangelog(text: string): string {
  // Strip RGI-standard emojis using the `emoji-regex` package — same
  // approach as Fastlane's pilot (gem `emoji_regex`), which tracks the
  // Unicode "Recommended for General Interchange" spec so new emoji
  // sequences are covered without hand-maintaining ranges.
  let sanitized = text.replace(emojiRegex(), "");

  // Strip < characters (not allowed by Apple)
  sanitized = sanitized.replace(/</g, "");

  // Truncate to 4000 bytes
  const encoder = new TextEncoder();
  const encoded = encoder.encode(sanitized);
  if (encoded.length > 4000) {
    const decoder = new TextDecoder();
    sanitized = decoder.decode(encoded.slice(0, 3997)) + "...";
  }

  return sanitized;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
