/**
 * Google Play store listing, graphics, tracks and reviews — the Play side of
 * what `deliver` does for App Store Connect.
 *
 * Every read and write goes through an *edit*: open one, change things, then
 * commit (writes) or throw it away (reads). Reviews are the exception; they
 * live outside edits.
 */

import {
  API_BASE,
  PlayApiError,
  UPLOAD_BASE,
  getAccessToken,
  googleErrorMessage,
  parseServiceAccount,
  readErrorBody,
  type PlayTrack,
} from "./client.js";

// ── Types ──────────────────────────────────────────────────────────────────

export type PlayImageType = "icon" | "featureGraphic" | "phoneScreenshots";
export const PLAY_IMAGE_TYPES: PlayImageType[] = ["icon", "featureGraphic", "phoneScreenshots"];

export interface PlayImage {
  id: string;
  url: string;
  sha256?: string;
}

export interface PlayListingLocale {
  language: string;
  title: string;
  shortDescription: string;
  fullDescription: string;
  video: string;
}

export interface PlayAppDetails {
  defaultLanguage: string;
  contactEmail: string;
  contactWebsite: string;
  contactPhone: string;
}

export interface PlayRelease {
  name: string;
  versionCodes: string[];
  status: string;
  userFraction?: number;
  releaseNotes?: { language: string; text: string }[];
}

export interface PlayTrackInfo {
  track: string;
  releases: PlayRelease[];
  /**
   * Where the track is available. Google can only *read* this — choosing
   * countries is Play Console-only — so it's here to warn before a release
   * goes to a track nobody can get. null for internal testing (no country
   * setting) or when Google wouldn't say.
   */
  countries: { count: number; restOfWorld: boolean; syncWithProduction: boolean } | null;
}

export interface PlayListing {
  details: PlayAppDetails;
  locales: PlayListingLocale[];
  /** Graphics per language, by image type. */
  images: Record<string, Record<PlayImageType, PlayImage[]>>;
  tracks: PlayTrackInfo[];
}

export interface PlayAuth {
  packageName: string;
  /** Raw service-account JSON string. */
  serviceAccountJson: string;
}

export interface PlayReview {
  reviewId: string;
  authorName: string;
  text: string;
  starRating: number;
  lastModified: string | null;
  appVersionName: string | null;
  device: string | null;
  reply: { text: string; lastModified: string | null } | null;
}

// ── Plumbing ─────────────────────────────────────────────────────────────────

interface Session {
  token: string;
  appBase: string;
}

async function session(auth: PlayAuth): Promise<Session> {
  const token = await getAccessToken(parseServiceAccount(auth.serviceAccountJson));
  return { token, appBase: `${API_BASE}/applications/${encodeURIComponent(auth.packageName)}` };
}

async function call<T>(s: Session, url: string, init: RequestInit = {}, what = "Play request"): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${s.token}`,
      ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new PlayApiError(`${what} failed: ${res.status} - ${googleErrorMessage(await readErrorBody(res))}`, res.status);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * Play keeps one open edit per app: opening a second deletes the first, whose
 * next call fails "This Edit has been deleted". The Store tab reads the
 * listing and gleans it at the same moment, so edits for one package wait
 * their turn here.
 */
const editQueues = new Map<string, Promise<unknown>>();

function oneEditAtATime<T>(packageName: string, run: () => Promise<T>): Promise<T> {
  const prev = editQueues.get(packageName) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(run);
  editQueues.set(packageName, next);
  void next.catch(() => {}).finally(() => {
    if (editQueues.get(packageName) === next) editQueues.delete(packageName);
  });
  return next;
}

const isEditDeleted = (err: unknown) => err instanceof PlayApiError && /edit has been deleted/i.test(err.message);

/**
 * Run `fn` inside a fresh edit. With `commit`, the edit is committed after
 * `fn` (a new app still in draft refuses to "send for review" automatically,
 * so that refusal is retried with changesNotSentForReview); otherwise — and on
 * any failure — it is thrown away. A read whose edit another process (an
 * upload, Play Console) took over is simply read again; a write is not
 * replayed.
 */
async function withEdit<T>(
  auth: PlayAuth,
  fn: (s: Session, editBase: string) => Promise<T>,
  opts: { commit?: boolean } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await oneEditAtATime(auth.packageName, () => runEdit(auth, fn, opts));
    } catch (err) {
      if (opts.commit || attempt >= 3 || !isEditDeleted(err)) throw err;
    }
  }
}

async function runEdit<T>(
  auth: PlayAuth,
  fn: (s: Session, editBase: string) => Promise<T>,
  { commit = false }: { commit?: boolean },
): Promise<T> {
  const s = await session(auth);
  const edit = await call<{ id: string }>(s, `${s.appBase}/edits`, { method: "POST", body: "{}" }, "Opening an edit");
  const editBase = `${s.appBase}/edits/${edit.id}`;
  const discard = () => fetch(editBase, { method: "DELETE", headers: { Authorization: `Bearer ${s.token}` } }).catch(() => {});
  try {
    const result = await fn(s, editBase);
    if (commit) {
      try {
        await call(s, `${editBase}:commit`, { method: "POST" }, "Committing the edit");
      } catch (err) {
        if (err instanceof PlayApiError && /changesNotSentForReview/i.test(err.message)) {
          await call(s, `${editBase}:commit?changesNotSentForReview=true`, { method: "POST" }, "Committing the edit");
        } else {
          throw err;
        }
      }
    } else {
      await discard();
    }
    return result;
  } catch (err) {
    await discard();
    throw err;
  }
}

// ── Listing ──────────────────────────────────────────────────────────────────

/** The live listing: app details, every language's text and graphics, and the tracks. */
export async function getPlayListing(auth: PlayAuth, opts: { images?: boolean; tracks?: boolean } = {}): Promise<PlayListing> {
  const wantImages = opts.images ?? true;
  const wantTracks = opts.tracks ?? true;
  return withEdit(auth, async (s, editBase) => {
    const [details, listings, tracks] = await Promise.all([
      call<Partial<PlayAppDetails>>(s, `${editBase}/details`, {}, "Reading app details"),
      call<{ listings?: Partial<PlayListingLocale>[] }>(s, `${editBase}/listings`, {}, "Reading listings"),
      wantTracks ? call<{ tracks?: PlayTrackInfo[] }>(s, `${editBase}/tracks`, {}, "Reading tracks") : Promise.resolve({ tracks: [] }),
    ]);
    const locales: PlayListingLocale[] = (listings.listings ?? []).map((l) => ({
      language: l.language ?? "",
      title: l.title ?? "",
      shortDescription: l.shortDescription ?? "",
      fullDescription: l.fullDescription ?? "",
      video: l.video ?? "",
    }));
    const defaultLanguage = details.defaultLanguage ?? locales[0]?.language ?? "en-US";

    const images: PlayListing["images"] = {};
    if (wantImages) {
      const languages = locales.length ? locales.map((l) => l.language) : [defaultLanguage];
      await Promise.all(languages.map(async (language) => {
        const byType = {} as Record<PlayImageType, PlayImage[]>;
        await Promise.all(PLAY_IMAGE_TYPES.map(async (type) => {
          const res = await call<{ images?: PlayImage[] }>(s, `${editBase}/listings/${encodeURIComponent(language)}/${type}`, {}, `Reading ${type}`);
          byType[type] = res.images ?? [];
        }));
        images[language] = byType;
      }));
    }

    return {
      details: {
        defaultLanguage,
        contactEmail: details.contactEmail ?? "",
        contactWebsite: details.contactWebsite ?? "",
        contactPhone: details.contactPhone ?? "",
      },
      locales,
      images,
      tracks: await Promise.all((tracks.tracks ?? []).map(async (t) => ({
        track: t.track,
        releases: t.releases ?? [],
        countries: t.track === "internal" ? null : await trackCountries(s, editBase, t.track),
      }))),
    };
  });
}

async function trackCountries(s: Session, editBase: string, track: string): Promise<PlayTrackInfo["countries"]> {
  try {
    const res = await call<{ countries?: unknown[]; restOfWorld?: boolean; syncWithProduction?: boolean }>(
      s, `${editBase}/countryAvailability/${encodeURIComponent(track)}`, {}, `Reading ${track} countries`,
    );
    return { count: res?.countries?.length ?? 0, restOfWorld: !!res?.restOfWorld, syncWithProduction: !!res?.syncWithProduction };
  } catch {
    return null;
  }
}

/** Write one language's text (and, optionally, the app's contact details) and commit. */
export async function pushPlayListing(
  auth: PlayAuth,
  input: {
    language: string;
    title: string;
    shortDescription: string;
    fullDescription: string;
    video?: string;
    details?: Partial<Omit<PlayAppDetails, "defaultLanguage">>;
  },
): Promise<void> {
  await withEdit(auth, async (s, editBase) => {
    await call(s, `${editBase}/listings/${encodeURIComponent(input.language)}`, {
      method: "PUT",
      body: JSON.stringify({
        language: input.language,
        title: input.title,
        shortDescription: input.shortDescription,
        fullDescription: input.fullDescription,
        ...(input.video !== undefined ? { video: input.video } : {}),
      }),
    }, "Saving the listing");
    const d = input.details;
    if (d && Object.values(d).some((v) => v !== undefined)) {
      // edits.details.patch takes no updateMask: the fields in the body are the
      // ones it changes (undefined ones drop out of the JSON).
      await call(s, `${editBase}/details`, {
        method: "PATCH",
        body: JSON.stringify(d),
      }, "Saving contact details");
    }
  }, { commit: true });
}

// ── Graphics ─────────────────────────────────────────────────────────────────

/**
 * Upload one graphic. The icon and feature graphic are single images, so the
 * old one is removed first; phone screenshots add to the set (Play keeps 2–8).
 */
export async function uploadPlayImage(
  auth: PlayAuth,
  input: { language: string; imageType: PlayImageType; png: Buffer },
): Promise<PlayImage> {
  return withEdit(auth, async (s, editBase) => {
    const path = `listings/${encodeURIComponent(input.language)}/${input.imageType}`;
    if (input.imageType !== "phoneScreenshots") {
      await call(s, `${editBase}/${path}`, { method: "DELETE" }, `Removing the old ${input.imageType}`);
    }
    const editId = editBase.split("/edits/")[1];
    const res = await call<{ image: PlayImage }>(
      s,
      `${UPLOAD_BASE}/applications/${encodeURIComponent(auth.packageName)}/edits/${editId}/${path}?uploadType=media`,
      { method: "POST", body: new Uint8Array(input.png), headers: { "Content-Type": "image/png" } },
      `Uploading the ${input.imageType}`,
    );
    return res.image;
  }, { commit: true });
}

export async function deletePlayImage(
  auth: PlayAuth,
  input: { language: string; imageType: PlayImageType; imageId: string },
): Promise<void> {
  await withEdit(auth, async (s, editBase) => {
    await call(s, `${editBase}/listings/${encodeURIComponent(input.language)}/${input.imageType}/${encodeURIComponent(input.imageId)}`, {
      method: "DELETE",
    }, `Removing the ${input.imageType}`);
  }, { commit: true });
}

// ── Tracks ───────────────────────────────────────────────────────────────────

/**
 * Put a release (by version codes) on a track — promoting a build from
 * internal testing to production, say. A `userFraction` below 1 makes it a
 * staged rollout to that share of users. Play reviews the change on commit.
 */
export async function promotePlayRelease(
  auth: PlayAuth,
  input: { track: PlayTrack; versionCodes: string[]; name?: string; userFraction?: number; releaseNotes?: { language: string; text: string }[] },
): Promise<void> {
  const staged = input.userFraction !== undefined && input.userFraction > 0 && input.userFraction < 1;
  await withEdit(auth, async (s, editBase) => {
    await call(s, `${editBase}/tracks/${input.track}`, {
      method: "PUT",
      body: JSON.stringify({
        track: input.track,
        releases: [{
          versionCodes: input.versionCodes,
          status: staged ? "inProgress" : "completed",
          ...(staged ? { userFraction: input.userFraction } : {}),
          ...(input.name ? { name: input.name } : {}),
          ...(input.releaseNotes?.length ? { releaseNotes: input.releaseNotes } : {}),
        }],
      }),
    }, `Updating the ${input.track} track`);
  }, { commit: true });
}

// ── Reviews ──────────────────────────────────────────────────────────────────

interface RawComment {
  userComment?: { text?: string; starRating?: number; lastModified?: { seconds?: string }; appVersionName?: string; device?: string };
  developerComment?: { text?: string; lastModified?: { seconds?: string } };
}

const isoFromSeconds = (t?: { seconds?: string }) => (t?.seconds ? new Date(Number(t.seconds) * 1000).toISOString() : null);

/** Reviews with text from roughly the last week (all the Play API returns). */
export async function listPlayReviews(auth: PlayAuth): Promise<PlayReview[]> {
  const s = await session(auth);
  const res = await call<{ reviews?: { reviewId: string; authorName?: string; comments?: RawComment[] }[] }>(
    s, `${s.appBase}/reviews?maxResults=100`, {}, "Reading reviews",
  );
  return (res.reviews ?? []).map((r) => {
    const user = r.comments?.find((c) => c.userComment)?.userComment;
    const dev = r.comments?.find((c) => c.developerComment)?.developerComment;
    return {
      reviewId: r.reviewId,
      authorName: r.authorName ?? "",
      text: (user?.text ?? "").trim(),
      starRating: user?.starRating ?? 0,
      lastModified: isoFromSeconds(user?.lastModified),
      appVersionName: user?.appVersionName ?? null,
      device: user?.device ?? null,
      reply: dev?.text ? { text: dev.text, lastModified: isoFromSeconds(dev.lastModified) } : null,
    };
  });
}

/** Post (or replace) the developer reply. Play caps replies at 350 characters. */
export async function replyToPlayReview(auth: PlayAuth, reviewId: string, text: string): Promise<void> {
  const s = await session(auth);
  await call(s, `${s.appBase}/reviews/${encodeURIComponent(reviewId)}:reply`, {
    method: "POST",
    body: JSON.stringify({ replyText: text }),
  }, "Replying to the review");
}

// ── Release summaries ────────────────────────────────────────────────────────

/** A release on a track (Android Publisher ReleaseSummary). */
export interface PlayReleaseSummary {
  track: string;
  releaseName: string | null;
  /** DRAFT, NOT_SENT_FOR_REVIEW, IN_REVIEW, APPROVED_NOT_PUBLISHED, NOT_APPROVED, PUBLISHED, … */
  releaseLifecycleState: string | null;
  versionCodes: string[];
}

/**
 * The releases on a track, without opening an edit
 * (GET applications/{packageName}/tracks/{track}/releases; fastlane 0d783350c).
 */
export async function listPlayReleases(auth: PlayAuth, track: PlayTrack | string): Promise<PlayReleaseSummary[]> {
  const s = await session(auth);
  const res = await call<{
    releases?: { track?: string; releaseName?: string; releaseLifecycleState?: string; activeArtifacts?: { versionCode?: string | number }[] }[];
  } | undefined>(s, `${s.appBase}/tracks/${encodeURIComponent(track)}/releases`, {}, `Listing releases on ${track}`);
  return (res?.releases ?? []).map((r) => ({
    track: r.track ?? track,
    releaseName: r.releaseName ?? null,
    releaseLifecycleState: r.releaseLifecycleState ?? null,
    versionCodes: (r.activeArtifacts ?? []).map((a) => String(a.versionCode ?? "")).filter(Boolean),
  }));
}

// ── Testers ──────────────────────────────────────────────────────────────────

export interface PlayTrackTesters {
  track: string;
  /** Google Group emails whose members may opt in to this track. */
  googleGroups: string[];
  /** Google's refusal for this track, when it had one (e.g. a track it doesn't allow groups on). */
  error?: string;
}

/**
 * Who may test each track. Google's API manages testers only as Google
 * Groups; Play Console's lists of individual emails aren't reachable from it.
 */
export async function getPlayTesters(auth: PlayAuth, tracks: PlayTrack[] = ["internal", "alpha", "beta"]): Promise<PlayTrackTesters[]> {
  return withEdit(auth, async (s, editBase) =>
    Promise.all(tracks.map(async (track) => {
      try {
        const res = await call<{ googleGroups?: string[] }>(s, `${editBase}/testers/${track}`, {}, `Reading ${track} testers`);
        return { track, googleGroups: res?.googleGroups ?? [] };
      } catch (err) {
        return { track, googleGroups: [], error: err instanceof Error ? err.message : String(err) };
      }
    })),
  );
}

/** Replace the Google Groups that may test a track, and commit. */
export async function setPlayTesters(auth: PlayAuth, track: PlayTrack, googleGroups: string[]): Promise<void> {
  await withEdit(auth, async (s, editBase) => {
    await call(s, `${editBase}/testers/${track}`, {
      method: "PUT",
      body: JSON.stringify({ googleGroups }),
    }, `Saving ${track} testers`);
  }, { commit: true });
}
