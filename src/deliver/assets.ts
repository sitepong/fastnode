import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { createHash } from "node:crypto";
import type { AppStoreConnectClient } from "../client/index.js";
import type {
  AppAssetLibraryRefDatumAttributes,
  AppAssetLibraryImageSpec,
} from "../resources/app-asset-libraries.js";
import type { PlacementTarget } from "../resources/app-asset-library-placements.js";
import type { UploadOperation } from "../resources/app-screenshots.js";
import {
  ensureCustomProductPageLocalizations,
  getCustomProductPage,
  getEditableCustomProductPageVersion,
} from "./custom-product-pages.js";
import type {
  AppAssetLibraryAssetCategory,
  AppAssetLibraryAssetState,
  AppAssetLibraryFeature,
  AppAssetLibraryPlacementType,
} from "../types/enums.js";

/**
 * Folder name under `<assetsPath>/<locale>/` → what gets placed there.
 *
 *   assets/en-US/screenshots/01-home.png            APP_SCREENSHOT (group from image size)
 *   assets/en-US/screenshots/IPHONE_DUO/01.png      APP_SCREENSHOT in an explicit group
 *   assets/en-US/previews/IPHONE_…_PROFILE/a.mp4    APP_PREVIEW (videos need the group folder
 *                                                    unless the type has a single group)
 *   assets/en-US/header/hero.png                    PRODUCT_PAGE_HEADER_ASSET
 *   assets/en-US/search_results/card.png            APP_STORE_SEARCH_RESULTS_ASSET
 */
export const ASSET_FOLDERS: Record<string, AppAssetLibraryPlacementType> = {
  screenshots: "APP_SCREENSHOT",
  imessage_screenshots: "IMESSAGE_APP_SCREENSHOT",
  previews: "APP_PREVIEW",
  header: "PRODUCT_PAGE_HEADER_ASSET",
  search_results: "APP_STORE_SEARCH_RESULTS_ASSET",
  event_card: "EVENT_CARD_ASSET",
  event_details: "EVENT_DETAILS_PAGE_ASSET",
};

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg"];
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v"];
const READY_STATES: AppAssetLibraryAssetState[] = [
  "COMPLETE",
  "PREPARE_FOR_SUBMISSION",
  "READY_FOR_REVIEW",
  "WAITING_FOR_REVIEW",
  "IN_REVIEW",
  "ACCEPTED",
  "APPROVED",
];

export function categoryFor(placementType: AppAssetLibraryPlacementType): AppAssetLibraryAssetCategory {
  return placementType === "APP_SCREENSHOT" ||
    placementType === "IMESSAGE_APP_SCREENSHOT" ||
    placementType === "APP_PREVIEW"
    ? "APP_SCREENSHOTS_AND_PREVIEWS"
    : "CREATIVE_ASSETS";
}

// ── Image dimensions (PNG / JPEG headers, no dependency) ───────────────────

export function readImageSize(data: Buffer): { width: number; height: number; alpha?: boolean } | null {
  // PNG: signature, then IHDR width/height at 16/20, colour type at 25
  if (data.length >= 26 && data.readUInt32BE(0) === 0x89504e47) {
    const colorType = data[25];
    return {
      width: data.readUInt32BE(16),
      height: data.readUInt32BE(20),
      alpha: colorType === 4 || colorType === 6,
    };
  }
  // JPEG: walk markers to the first SOFn
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) return null;
      const marker = data[offset + 1];
      const length = data.readUInt16BE(offset + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7), alpha: false };
      }
      offset += 2 + length;
    }
  }
  return null;
}

// ── Spec / placement-group resolution ──────────────────────────────────────

function fits(spec: AppAssetLibraryImageSpec, width: number, height: number): boolean {
  const d = spec.dimensions;
  return width >= d.minWidth && width <= d.maxWidth && height >= d.minHeight && height <= d.maxHeight;
}

/** Placement groups the feature allows for a placement type (all, if the feature lists none). */
function groupsForFeature(
  refData: AppAssetLibraryRefDatumAttributes,
  feature: AppAssetLibraryFeature,
  placementType: AppAssetLibraryPlacementType
): string[] {
  const mappings = refData.placementTypes?.find((p) => p.placementTypeId === placementType)?.specMappings ?? [];
  const all = mappings.map((m) => m.placementGroupId);
  const policy = refData.features
    ?.find((f) => f.featureId === feature)
    ?.placementPolicies?.find((p) => p.placementType === placementType);
  const limited = policy?.groupLimits?.flatMap((l) => l.groupIds);
  return limited?.length ? all.filter((g) => limited.includes(g)) : all;
}

export function maxCountFor(
  refData: AppAssetLibraryRefDatumAttributes,
  feature: AppAssetLibraryFeature,
  placementType: AppAssetLibraryPlacementType,
  placementGroup: string
): number | undefined {
  return refData.features
    ?.find((f) => f.featureId === feature)
    ?.placementPolicies?.find((p) => p.placementType === placementType)
    ?.groupLimits?.find((l) => l.groupIds.includes(placementGroup))?.maxCount;
}

/**
 * Which placement groups an image of this size can go into, read from
 * Apple's reference data (never hard-coded — new devices appear there first).
 */
export function resolveImageGroups(
  refData: AppAssetLibraryRefDatumAttributes,
  feature: AppAssetLibraryFeature,
  placementType: AppAssetLibraryPlacementType,
  size: { width: number; height: number }
): { groups: string[]; spec?: AppAssetLibraryImageSpec } {
  const specs = (refData.imageSpecs ?? []).filter(
    (s) => s.compatiblePlacementTypes.includes(placementType) && fits(s, size.width, size.height)
  );
  const specIds = new Set(specs.map((s) => s.specId));
  const allowed = new Set(groupsForFeature(refData, feature, placementType));
  const mappings = refData.placementTypes?.find((p) => p.placementTypeId === placementType)?.specMappings ?? [];
  const groups = mappings
    .filter((m) => allowed.has(m.placementGroupId) && m.specs.some((id) => specIds.has(id)))
    .map((m) => m.placementGroupId);
  return { groups: [...new Set(groups)], spec: specs[0] };
}

// ── Upload ─────────────────────────────────────────────────────────────────

export async function runUploadOperations(ops: UploadOperation[], data: Buffer): Promise<void> {
  for (const op of ops) {
    const headers: Record<string, string> = {};
    for (const h of op.requestHeaders) headers[h.name] = h.value;
    const res = await fetch(op.url, {
      method: op.method,
      headers,
      body: data.subarray(op.offset, op.offset + op.length),
    });
    if (!res.ok) {
      throw new Error(`Upload operation failed: ${op.method} ${new URL(op.url).host} → HTTP ${res.status}`);
    }
  }
}

export interface UploadedAsset {
  kind: "image" | "video";
  id: string;
  state: AppAssetLibraryAssetState;
  reused: boolean;
}

/**
 * Upload one file into the app's asset library and wait until it can be
 * placed. A file already in the library (same content hash in its reference
 * name) is reused instead of uploaded again.
 */
export async function uploadLibraryAsset(options: {
  client: AppStoreConnectClient;
  libraryId: string;
  filePath: string;
  category: AppAssetLibraryAssetCategory;
  referenceName?: string;
  previewFrameTimeCode?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}): Promise<UploadedAsset> {
  const { client, libraryId, filePath, category } = options;
  const data = await readFile(filePath);
  const fileName = basename(filePath);
  const kind = VIDEO_EXTENSIONS.includes(extname(filePath).toLowerCase()) ? "video" : "image";
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 12);
  const referenceName = `${options.referenceName ?? fileName} #${hash}`;
  const media = kind === "image" ? client.appAssetLibraryImages : client.appAssetLibraryVideos;

  const filter = { filter: { referenceName } };
  const existing: Array<{ id: string; attributes: { category?: string; state?: AppAssetLibraryAssetState } }> =
    kind === "image"
      ? await client.appAssetLibraries.listImages(libraryId, filter)
      : await client.appAssetLibraries.listVideos(libraryId, filter);
  const reusable = existing.find(
    (a) => a.attributes.category === category && a.attributes.state && READY_STATES.includes(a.attributes.state)
  );
  if (reusable) {
    return { kind, id: reusable.id, state: reusable.attributes.state!, reused: true };
  }

  const reserved =
    kind === "image"
      ? await client.appAssetLibraryImages.create({ libraryId, fileName, fileSize: data.length, category, referenceName })
      : await client.appAssetLibraryVideos.create({
          libraryId,
          fileName,
          fileSize: data.length,
          category,
          referenceName,
          previewFrameTimeCode: options.previewFrameTimeCode,
        });

  await runUploadOperations(reserved.attributes.uploadOperations ?? [], data);
  await media.update(reserved.id, { uploaded: true });
  options.log?.(`uploaded ${fileName} (${kind}, ${data.length} bytes)`);

  const state = await waitForAssetReady(
    () => media.get(reserved.id),
    options.pollIntervalMs ?? 3000,
    options.timeoutMs ?? (kind === "video" ? 30 * 60_000 : 5 * 60_000)
  );
  return { kind, id: reserved.id, state, reused: false };
}

export async function waitForAssetReady(
  get: () => Promise<{ attributes: { state?: AppAssetLibraryAssetState; stateDetails?: Array<{ code?: string; message?: string }> | null } }>,
  intervalMs: number,
  timeoutMs: number
): Promise<AppAssetLibraryAssetState> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const asset = await get();
    const state = asset.attributes.state;
    if (state === "FAILED") {
      const why = (asset.attributes.stateDetails ?? []).map((d) => d.message ?? d.code).filter(Boolean).join("; ");
      throw new Error(`Asset processing failed${why ? `: ${why}` : ""}`);
    }
    if (state && READY_STATES.includes(state)) return state;
    if (Date.now() > deadline) throw new Error(`Asset still ${state ?? "unknown"} after ${timeoutMs / 1000}s`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// ── Placing a folder of assets on App Store version localizations ──────────

interface PlannedFile {
  filePath: string;
  placementType: AppAssetLibraryPlacementType;
  groups: string[];
}

/**
 * Split file names into the ones to upload and the originals that have a
 * framed copy (`<name>_framed.<ext>`, case-insensitive) beside them. Only
 * originals with a framed sibling are skipped: devices frameit has no frame
 * for keep their plain screenshots (fastlane ad12792f9, ac1c0902e). Names
 * only, never parent folders.
 */
export function skipFramedOriginals(fileNames: string[]): { kept: string[]; skipped: string[] } {
  const framedOriginals = new Set(
    fileNames.filter((f) => /_framed\.[^.]+$/i.test(f)).map((f) => f.replace(/_framed\.[^.]+$/i, "").toLowerCase())
  );
  const kept: string[] = [];
  const skipped: string[] = [];
  for (const f of fileNames) {
    if (framedOriginals.has(f.replace(/\.[^.]+$/, "").toLowerCase())) skipped.push(f);
    else kept.push(f);
  }
  return { kept, skipped };
}

async function listFiles(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((f) => !f.startsWith(".")).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

async function isDir(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}

/** Read `<locale>/<folder>/[<GROUP>/]file` and decide where each file goes. */
async function planLocale(
  localeDir: string,
  refData: AppAssetLibraryRefDatumAttributes,
  feature: AppAssetLibraryFeature,
  folders: Record<string, AppAssetLibraryPlacementType>,
  warn: (line: string) => void,
  log: (line: string) => void = () => {}
): Promise<PlannedFile[]> {
  const planned: PlannedFile[] = [];
  for (const [folder, placementType] of Object.entries(folders)) {
    const typeDir = join(localeDir, folder);
    if (!existsSync(typeDir)) continue;
    const known = new Set(groupsForFeature(refData, feature, placementType));

    const entries: Array<{ filePath: string; group?: string }> = [];
    const unframed = (dir: string, names: string[]) => {
      const { kept, skipped } = skipFramedOriginals(names);
      for (const f of skipped) log(`${relative(localeDir, join(dir, f))}: has a framed copy — skipped`);
      return kept;
    };
    const typeEntries = await listFiles(typeDir);
    const typeFiles: string[] = [];
    for (const entry of typeEntries) {
      const full = join(typeDir, entry);
      if (await isDir(full)) {
        if (!known.has(entry)) {
          warn(`${relative(localeDir, full)}: "${entry}" is not a ${placementType} placement group for ${feature} — skipped`);
          continue;
        }
        for (const f of unframed(full, await listFiles(full))) entries.push({ filePath: join(full, f), group: entry });
      } else {
        typeFiles.push(entry);
      }
    }
    for (const f of unframed(typeDir, typeFiles)) entries.push({ filePath: join(typeDir, f) });

    for (const { filePath, group } of entries) {
      const ext = extname(filePath).toLowerCase();
      const isVideo = VIDEO_EXTENSIONS.includes(ext);
      if (!isVideo && !IMAGE_EXTENSIONS.includes(ext)) continue;
      const needsVideo = placementType === "APP_PREVIEW";
      const needsImage = placementType === "APP_SCREENSHOT" || placementType === "IMESSAGE_APP_SCREENSHOT";
      if ((needsVideo && !isVideo) || (needsImage && isVideo)) {
        warn(`${relative(localeDir, filePath)}: ${isVideo ? "video" : "image"} cannot be a ${placementType} — skipped`);
        continue;
      }
      if (group) {
        planned.push({ filePath, placementType, groups: [group] });
        continue;
      }
      if (isVideo) {
        if (known.size === 1) planned.push({ filePath, placementType, groups: [...known] });
        else warn(`${relative(localeDir, filePath)}: put videos in a placement-group folder (one of ${[...known].join(", ")}) — skipped`);
        continue;
      }
      const size = readImageSize(await readFile(filePath));
      if (!size) {
        warn(`${relative(localeDir, filePath)}: could not read image size — skipped`);
        continue;
      }
      const { groups, spec } = resolveImageGroups(refData, feature, placementType, size);
      if (!groups.length) {
        warn(`${relative(localeDir, filePath)}: ${size.width}×${size.height} matches no ${placementType} spec — skipped`);
        continue;
      }
      if (size.alpha && spec && spec.alphaAllowed === false) {
        warn(`${relative(localeDir, filePath)}: has an alpha channel, which Apple rejects for this spec`);
      }
      // A size can fit several groups (2732×2048 is both IPAD_13 and IPAD_129).
      // Apple lists the largest device first; place there once. A group folder
      // places it anywhere else on purpose.
      planned.push({ filePath, placementType, groups: groups.slice(0, 1) });
    }
  }
  return planned;
}

export interface PlaceAssetsResult {
  uploaded: number;
  reused: number;
  placed: number;
  removed: number;
  warnings: string[];
  /** Files (relative to assetsPath) that failed twice and were skipped. */
  failed: string[];
  /** Custom product page version placed on, with `customProductPageId`. */
  customProductPageVersionId?: string;
}

/**
 * Upload a folder of screenshots, previews and creative assets (product page
 * header, search results) into the app's asset library and place them on each
 * App Store version localization. See ASSET_FOLDERS for the layout.
 *
 * With `overwrite`, existing placements of each (type, group) we upload into
 * are removed first, so the folder becomes the source of truth. Without it,
 * new placements are added and files already placed are left alone.
 */
export async function uploadAssetLibrary(options: {
  client: AppStoreConnectClient;
  appId: string;
  versionId: string;
  assetsPath: string;
  overwrite?: boolean;
  /** Override the folder → placement type map (e.g. screenshots-only from a legacy screenshots path). */
  folders?: Record<string, AppAssetLibraryPlacementType>;
  /** Treat files directly under `<locale>/` as this placement type (legacy screenshots layout). */
  rootPlacementType?: AppAssetLibraryPlacementType;
  /**
   * Place on a custom product page instead of the App Store version: the
   * page's newest editable version, adding any locale folder the page lacks
   * (fastlane 0c07bb5dc). `versionId` is ignored when set.
   */
  customProductPageId?: string;
  log?: (line: string) => void;
}): Promise<PlaceAssetsResult> {
  const { client } = options;
  const log = options.log ?? (() => {});
  const feature: AppAssetLibraryFeature = options.customProductPageId ? "CUSTOM_PRODUCT_PAGES" : "APP_STORE_VERSIONS";
  const result: PlaceAssetsResult = { uploaded: 0, reused: 0, placed: 0, removed: 0, warnings: [], failed: [] };
  const warn = (line: string) => {
    result.warnings.push(line);
    log(`warning: ${line}`);
  };

  const [library, refData, localizations] = await Promise.all([
    client.appAssetLibraries.getForApp(options.appId),
    client.appAssetLibraries.refData({ features: [feature] }),
    placementTargets(options, log, (v) => (result.customProductPageVersionId = v)),
  ]);
  const folders = { ...(options.folders ?? ASSET_FOLDERS) };
  if (options.rootPlacementType) folders["."] = options.rootPlacementType;

  // Same file in several locales is uploaded once.
  const uploads = new Map<string, Promise<UploadedAsset>>();
  const uploadOnce = (filePath: string, placementType: AppAssetLibraryPlacementType) => {
    const key = `${filePath}|${categoryFor(placementType)}`;
    if (!uploads.has(key)) {
      uploads.set(
        key,
        uploadLibraryAsset({
          client,
          libraryId: library.id,
          filePath,
          category: categoryFor(placementType),
          referenceName: relative(options.assetsPath, filePath),
          log,
        }).then((a) => {
          if (a.reused) result.reused++;
          else result.uploaded++;
          return a;
        })
      );
    }
    return uploads.get(key)!;
  };

  for (const { locale, target } of localizations) {
    const localeDir = join(options.assetsPath, locale);
    if (!existsSync(localeDir)) continue;
    const plan = await planLocale(localeDir, refData, feature, folders, warn, log);

    // Group the plan by (type, group) so limits, overwrite and ordering apply per slot.
    const slots = new Map<string, { placementType: AppAssetLibraryPlacementType; group: string; files: string[] }>();
    for (const p of plan) {
      for (const group of p.groups) {
        const key = `${p.placementType}|${group}`;
        if (!slots.has(key)) slots.set(key, { placementType: p.placementType, group, files: [] });
        slots.get(key)!.files.push(p.filePath);
      }
    }

    for (const slot of slots.values()) {
      const where = `${locale} ${slot.placementType} ${slot.group}`;
      const max = maxCountFor(refData, feature, slot.placementType, slot.group);
      if (max !== undefined && slot.files.length > max) {
        warn(`${where}: ${slot.files.length} files but Apple allows ${max} — keeping the first ${max}`);
        slot.files = slot.files.slice(0, max);
      }

      const existing = await client.appAssetLibraryPlacements.listForTarget(target, {
        placementType: slot.placementType,
        placementGroup: slot.group,
        include: "image,video",
      });
      if (options.overwrite) {
        for (const p of existing) {
          await client.appAssetLibraryPlacements.delete(p.id);
          result.removed++;
        }
      }
      const kept = options.overwrite ? [] : existing;
      const keptAssetIds = new Set(kept.map((p) => placementAssetId(p)).filter(Boolean));

      const ours: string[] = [];
      for (const filePath of slot.files) {
        // One file failing (a 500 from ASC, a processing error) must not end
        // the run: warn, try it once more, then go on (fastlane f07ea36d7).
        const placeFile = async () => {
          const asset = await uploadOnce(filePath, slot.placementType);
          if (keptAssetIds.has(asset.id)) return;
          const placement = await client.appAssetLibraryPlacements.create({
            placementType: slot.placementType,
            placementGroup: slot.group,
            ...(asset.kind === "image" ? { imageId: asset.id } : { videoId: asset.id }),
            target,
          });
          ours.push(placement.id);
          result.placed++;
        };
        const name = relative(options.assetsPath, filePath);
        try {
          await placeFile();
        } catch (err) {
          warn(`${where}: couldn't upload ${name}: ${errorMessage(err)} — retrying`);
          uploads.delete(`${filePath}|${categoryFor(slot.placementType)}`);
          try {
            await placeFile();
          } catch (retryErr) {
            warn(`${where}: couldn't upload ${name}: ${errorMessage(retryErr)} — skipped`);
            result.failed.push(name);
          }
        }
      }
      log(`${where}: placed ${ours.length}${kept.length ? `, kept ${kept.length}` : ""}`);

      const orderable = slot.placementType === "APP_SCREENSHOT" || slot.placementType === "APP_PREVIEW" || slot.placementType === "IMESSAGE_APP_SCREENSHOT";
      if (orderable && ours.length + kept.length > 1) {
        await client.appAssetLibraryPlacements.order({
          placementGroup: slot.group,
          placementIds: [...ours, ...kept.map((p) => p.id)],
          target,
        });
      }
    }
  }
  return result;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The localizations to place on: the App Store version's, or a custom product page version's. */
async function placementTargets(
  options: { client: AppStoreConnectClient; appId: string; versionId: string; assetsPath: string; customProductPageId?: string },
  log: (line: string) => void,
  setCppVersion: (id: string) => void
): Promise<Array<{ locale: string; target: PlacementTarget }>> {
  const { client } = options;
  if (!options.customProductPageId) {
    const locs = await client.appStoreVersions.getLocalizations(options.versionId);
    return locs.map((l) => ({ locale: l.attributes.locale, target: { kind: "appStoreVersionLocalization", id: l.id } }));
  }
  const page = await getCustomProductPage(client, options.customProductPageId.trim(), options.appId);
  const version = await getEditableCustomProductPageVersion(client, page);
  setCppVersion(version.id);
  log(
    `Custom Product Page '${page.attributes.name ?? page.id}' version ${version.attributes.version} (${version.attributes.state})`
  );
  const localeDirs: string[] = [];
  for (const entry of await listFiles(options.assetsPath)) {
    if (await isDir(join(options.assetsPath, entry))) localeDirs.push(entry);
  }
  const locs = await ensureCustomProductPageLocalizations(client, version.id, localeDirs);
  return locs.map((l) => ({
    locale: l.attributes.locale,
    target: { kind: "appCustomProductPageLocalization", id: l.id },
  }));
}

function placementAssetId(p: { relationships?: Record<string, { data: unknown }> }): string | undefined {
  for (const rel of ["image", "video"]) {
    const data = p.relationships?.[rel]?.data as { id?: string } | null | undefined;
    if (data?.id) return data.id;
  }
  return undefined;
}
