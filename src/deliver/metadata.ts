import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface LocalizedMetadata {
  locale: string;
  description?: string;
  keywords?: string;
  releaseNotes?: string;
  supportUrl?: string;
  marketingUrl?: string;
  promotionalText?: string;
  name?: string;
  subtitle?: string;
  privacyUrl?: string;
}

/**
 * Review information submitted to App Store Connect for App Review.
 * Mirrors Fastlane deliver's `review_first_name`, `review_last_name`,
 * etc. (upload_metadata.rb lines 45-51), mapping to ASC's
 * `appStoreReviewDetails` attribute names.
 */
export interface ReviewInformation {
  firstName?: string;
  lastName?: string;
  phoneNumber?: string;
  emailAddress?: string;
  demoUser?: string;
  demoPassword?: string;
  notes?: string;
}

export type LocalizedFields = Omit<LocalizedMetadata, "locale">;

/** Folder whose values fill the fields a locale leaves out. Never a real locale. */
export const DEFAULT_LOCALE_DIR = "default";

export interface MetadataSet {
  /** Real locales only; `default/` values are already merged into them. */
  localizations: LocalizedMetadata[];
  /**
   * Values from `metadata/default/`. Fill any field a locale leaves out,
   * including locales that exist only on App Store Connect (fastlane 8316fa05c).
   */
  defaults?: LocalizedFields;
  copyright?: string;
  /** Typed review information extracted from `review_information/`. */
  reviewInformation?: ReviewInformation;
  /** Raw review information map, including any unrecognised filenames. */
  reviewInfo?: Record<string, string>;
}

/**
 * Map from a `metadata/review_information/` filename (without `.txt`) to
 * its `ReviewInformation` field. Supports both the modern ASC-aligned
 * names and Fastlane's legacy `review_*` names.
 */
const REVIEW_FILENAME_TO_FIELD: Record<string, keyof ReviewInformation> = {
  // Modern (ASC-aligned) filenames
  first_name: "firstName",
  last_name: "lastName",
  phone_number: "phoneNumber",
  email_address: "emailAddress",
  demo_user: "demoUser",
  demo_password: "demoPassword",
  notes: "notes",
  // Legacy Fastlane filenames
  review_first_name: "firstName",
  review_last_name: "lastName",
  review_phone_number: "phoneNumber",
  review_email: "emailAddress",
  review_demo_user: "demoUser",
  review_demo_password: "demoPassword",
  review_notes: "notes",
};

const LOCALE_FILES: Record<string, string> = {
  "description.txt": "description",
  "keywords.txt": "keywords",
  "release_notes.txt": "releaseNotes",
  "support_url.txt": "supportUrl",
  "marketing_url.txt": "marketingUrl",
  "promotional_text.txt": "promotionalText",
  "name.txt": "name",
  "subtitle.txt": "subtitle",
  "privacy_url.txt": "privacyUrl",
};

export async function loadMetadata(metadataPath: string): Promise<MetadataSet> {
  const localizations: LocalizedMetadata[] = [];
  let copyright: string | undefined;
  let reviewInfo: Record<string, string> | undefined;
  let reviewInformation: ReviewInformation | undefined;

  // Read copyright
  try {
    copyright = (await readFile(join(metadataPath, "copyright.txt"), "utf-8")).trim();
  } catch {
    // Optional
  }

  // Read review info
  const reviewDir = join(metadataPath, "review_information");
  try {
    const reviewStat = await stat(reviewDir);
    if (reviewStat.isDirectory()) {
      reviewInfo = {};
      reviewInformation = {};
      const files = await readdir(reviewDir);
      for (const file of files) {
        if (!file.endsWith(".txt")) continue;
        const key = file.replace(".txt", "");
        const content = (await readFile(join(reviewDir, file), "utf-8")).trim();
        reviewInfo[key] = content;
        const field = REVIEW_FILENAME_TO_FIELD[key];
        if (field && content) reviewInformation[field] = content;
      }
    }
  } catch {
    // Optional
  }

  // Read locale directories
  let defaults: LocalizedFields | undefined;
  const entries = await readdir(metadataPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "review_information" || entry.name === "trade_representative_contact_information") continue;

    const fields = await readLocaleFields(join(metadataPath, entry.name));
    if (entry.name === DEFAULT_LOCALE_DIR) {
      defaults = fields;
      continue;
    }
    localizations.push({ locale: entry.name, ...fields });
  }

  if (defaults && Object.keys(defaults).length) {
    for (let i = 0; i < localizations.length; i++) {
      localizations[i] = applyDefaults(localizations[i], defaults);
    }
  } else {
    defaults = undefined;
  }

  return { localizations, copyright, reviewInfo, reviewInformation, ...(defaults ? { defaults } : {}) };
}

async function readLocaleFields(localeDir: string): Promise<LocalizedFields> {
  const fields: Record<string, string> = {};
  for (const [filename, key] of Object.entries(LOCALE_FILES)) {
    try {
      const content = (await readFile(join(localeDir, filename), "utf-8")).trim();
      if (content) fields[key] = content;
    } catch {
      // File doesn't exist — optional
    }
  }
  return fields as LocalizedFields;
}

/** Fill the fields `loc` leaves empty with the `default/` values. */
export function applyDefaults<T extends LocalizedFields>(loc: T, defaults: LocalizedFields | undefined): T {
  if (!defaults) return loc;
  const out: Record<string, unknown> = { ...loc };
  for (const [key, value] of Object.entries(defaults)) {
    if (value && !out[key]) out[key] = value;
  }
  return out as T;
}
