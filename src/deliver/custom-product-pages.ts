import type { AppStoreConnectClient } from "../client/index.js";
import type { JsonApiResource, JsonApiResponse } from "../client/types.js";

/**
 * Custom product pages, for placing screenshots on a page instead of the
 * App Store version (fastlane 0c07bb5dc). Uses the client's raw HTTP: the
 * three calls deliver needs don't warrant a resource of their own.
 */

export type AppCustomProductPage = JsonApiResource<
  "appCustomProductPages",
  { name?: string | null; url?: string | null; visible?: boolean | null }
>;

export type AppCustomProductPageVersionState =
  | "PREPARE_FOR_SUBMISSION"
  | "READY_FOR_REVIEW"
  | "WAITING_FOR_REVIEW"
  | "IN_REVIEW"
  | "ACCEPTED"
  | "APPROVED"
  | "REPLACED_WITH_NEW_VERSION"
  | "REJECTED";

export type AppCustomProductPageVersion = JsonApiResource<
  "appCustomProductPageVersions",
  { version?: string | null; state?: AppCustomProductPageVersionState | null; deepLink?: string | null }
>;

export type AppCustomProductPageLocalization = JsonApiResource<
  "appCustomProductPageLocalizations",
  { locale: string; promotionalText?: string | null }
>;

/** States Apple documents as editable: the screenshots of other versions can't change. */
export const EDITABLE_CPP_VERSION_STATES: AppCustomProductPageVersionState[] = ["PREPARE_FOR_SUBMISSION", "REJECTED"];

/** Fetch the page and check it belongs to `appId`. */
export async function getCustomProductPage(
  client: AppStoreConnectClient,
  pageId: string,
  appId: string
): Promise<AppCustomProductPage> {
  const res = await client.http.get<JsonApiResponse<AppCustomProductPage>>(`/v1/appCustomProductPages/${pageId}`, {
    include: "app",
  });
  const page = res.data;
  if (!page) throw new Error(`Could not find Custom Product Page with id '${pageId}'`);
  const rel = page.relationships?.app?.data as { id?: string } | null | undefined;
  if (!rel?.id || rel.id !== appId) {
    throw new Error(`Custom Product Page '${page.attributes.name ?? pageId}' (${pageId}) does not belong to app ${appId}`);
  }
  return page;
}

/** The newest version of the page whose screenshots can still be changed. */
export async function getEditableCustomProductPageVersion(
  client: AppStoreConnectClient,
  page: AppCustomProductPage
): Promise<AppCustomProductPageVersion> {
  const versions = await client.http.all<AppCustomProductPageVersion>(
    `/v1/appCustomProductPages/${page.id}/appCustomProductPageVersions`,
    { limit: 200 }
  );
  const name = page.attributes.name ?? page.id;
  if (!versions.length) throw new Error(`Custom Product Page '${name}' has no versions to upload to`);
  const editable = versions
    .filter((v) => v.attributes.state && EDITABLE_CPP_VERSION_STATES.includes(v.attributes.state))
    .sort((a, b) => Number(b.attributes.version ?? 0) - Number(a.attributes.version ?? 0));
  if (!editable.length) {
    const states = versions.map((v) => `version ${v.attributes.version}: ${v.attributes.state}`).join(", ");
    throw new Error(
      `Custom Product Page '${name}' has no version in ${EDITABLE_CPP_VERSION_STATES.join(" or ")} (${states}). ` +
        "Create a new version of the page in App Store Connect and try again."
    );
  }
  return editable[0];
}

export async function listCustomProductPageLocalizations(
  client: AppStoreConnectClient,
  versionId: string
): Promise<AppCustomProductPageLocalization[]> {
  return client.http.all<AppCustomProductPageLocalization>(
    `/v1/appCustomProductPageVersions/${versionId}/appCustomProductPageLocalizations`,
    { limit: 200 }
  );
}

/** Localizations of the version, creating any of `locales` it doesn't have yet. */
export async function ensureCustomProductPageLocalizations(
  client: AppStoreConnectClient,
  versionId: string,
  locales: string[]
): Promise<AppCustomProductPageLocalization[]> {
  const existing = await listCustomProductPageLocalizations(client, versionId);
  const have = new Set(existing.map((l) => l.attributes.locale));
  const missing = locales.filter((l) => !have.has(l));
  if (!missing.length) return existing;
  for (const locale of missing) {
    await client.http.post(`/v1/appCustomProductPageLocalizations`, {
      data: {
        type: "appCustomProductPageLocalizations",
        attributes: { locale },
        relationships: {
          appCustomProductPageVersion: { data: { type: "appCustomProductPageVersions", id: versionId } },
        },
      },
    });
  }
  return listCustomProductPageLocalizations(client, versionId);
}
