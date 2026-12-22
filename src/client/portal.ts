/**
 * Apple Developer Portal Client
 * 1:1 port of Fastlane Spaceship PortalClient
 *
 * Uses session cookies (from loginWithAppleId) to talk to
 * developer.apple.com/services-account/QH65B2/
 *
 * This is the web portal API — separate from the ASC REST API (JWT).
 * Fastlane uses this for: certs, profiles, devices, bundle IDs, app groups, etc.
 */

import type { AppleSession } from "./apple-session.js";
import { checkPortalResponse } from "./apple-session.js";

const PORTAL_BASE = "https://developer.apple.com/services-account/QH65B2";

/**
 * Base URL of the portal's newer JSON:API endpoints. Same session cookies and
 * CSRF tokens as PORTAL_BASE, but no `QH65B2` path segment.
 */
const PORTAL_V1_BASE = "https://developer.apple.com/services-account/v1";

/**
 * Pull Apple's own message out of a JSON:API error body:
 * `{ "errors": [{ "status", "code", "title", "detail" }] }`.
 */
function jsonApiErrorText(body: any): string | undefined {
  if (!Array.isArray(body?.errors)) return undefined;
  const messages = body.errors.map((e: any) => e?.detail || e?.title || e?.code).filter(Boolean);
  return messages.length > 0 ? messages.join("; ") : undefined;
}

/**
 * Pick a key name that doesn't collide with any existing key in the
 * team. Apple rejects duplicate names with "Another key with same name
 * exists" (resultCode 35). On collision we append " - 1", " - 2", …
 * until we find a free slot.
 *
 * Note: Apple's auth key name validator is stricter than the profile
 * name validator — it rejects parentheses (resultCode 29106 "Invalid
 * Auth Key name") so the suffix is " - N" not " (N)".
 */
function pickUniqueKeyName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let n = 1;
  while (taken.has(`${base} - ${n}`)) n++;
  return `${base} - ${n}`;
}

export class PortalClient {
  private session: AppleSession;
  private teamId: string;
  private csrf = "";
  private csrfTs = "";
  private cookieStr: string;

  constructor(session: AppleSession, teamId: string) {
    this.session = session;
    this.teamId = teamId;
    this.cookieStr = Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  }

  /** Initialize CSRF tokens — must be called before mutations */
  async init(): Promise<void> {
    await this.post("account/listTeams.action", {});
  }

  /**
   * JSON POST — different content type than the standard form-encoded
   * `post()`. Used by the App Store Connect API key endpoints
   * (`account/auth/key/v2/create`), which Spaceship discovered take a
   * JSON body even though every other portal mutation is form-encoded.
   *
   * Like the form-encoded `post()`, this also runs the response through
   * `checkPortalResponse` — Apple returns HTTP 200 even for errors and
   * encodes the error in `resultCode`/`userString` fields, so a raw
   * status check would silently miss real failures.
   */
  private async postJson(path: string, body: unknown): Promise<{ status: number; body: any; rawText: string }> {
    const headers: Record<string, string> = {
      Cookie: this.cookieStr,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.csrf) { headers["csrf"] = this.csrf; headers["csrf_ts"] = this.csrfTs; }

    console.log(`[portal] POST(json) ${path}`);
    const res = await fetch(`${PORTAL_BASE}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    if (res.headers.get("csrf")) { this.csrf = res.headers.get("csrf")!; this.csrfTs = res.headers.get("csrf_ts") ?? ""; }
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const m = raw.match(/^([^=]+)=([^;]*)/);
      if (m && !this.cookieStr.includes(m[1] + "=")) this.cookieStr += "; " + m[1] + "=" + m[2];
    }

    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    console.log(`[portal] POST(json) ${path} → ${res.status} ${text.slice(0, 400)}`);
    // Apple's portal returns HTTP 200 with resultCode != 0 for failures;
    // checkPortalResponse throws on those.
    checkPortalResponse(data, this.session);
    return { status: res.status, body: data, rawText: text };
  }

  /**
   * POST to the portal's JSON:API endpoints (`services-account/v1/…`), which
   * the developer portal's own pages use for newer features. Fetches the CSRF
   * tokens first if no earlier call has.
   *
   * Unlike the `.action` endpoints, these report failures through the HTTP
   * status and an `errors` array, so `checkPortalResponse` alone would miss
   * them.
   */
  private async postV1(path: string, body: unknown): Promise<any> {
    if (!this.csrf) await this.init();

    const headers: Record<string, string> = {
      Cookie: this.cookieStr,
      Accept: "application/vnd.api+json, application/json",
      "Content-Type": "application/vnd.api+json",
      "X-Requested-With": "XMLHttpRequest",
    };
    if (this.csrf) { headers["csrf"] = this.csrf; headers["csrf_ts"] = this.csrfTs; }

    if (process.env.FASTNODE_DEBUG) console.log(`[portal] POST(v1) ${path}`);
    const res = await fetch(`${PORTAL_V1_BASE}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    if (res.headers.get("csrf")) { this.csrf = res.headers.get("csrf")!; this.csrfTs = res.headers.get("csrf_ts") ?? ""; }
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const m = raw.match(/^([^=]+)=([^;]*)/);
      if (m && !this.cookieStr.includes(m[1] + "=")) this.cookieStr += "; " + m[1] + "=" + m[2];
    }

    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch {}

    const errorText = jsonApiErrorText(data);
    if (errorText) throw new Error(errorText);
    checkPortalResponse(data, this.session);
    if (!res.ok) throw new Error(`Portal request failed (${res.status}): ${text.slice(0, 200)}`);
    return data;
  }

  /**
   * GET helper for the portal endpoints that take query parameters
   * (currently just `account/auth/key/download`). Returns the raw text
   * since download endpoints can return PEMs or JSON depending on Apple's
   * mood — caller decides how to parse.
   */
  private async getRaw(path: string, params: Record<string, string> = {}): Promise<{ status: number; rawText: string; contentType: string }> {
    const url = new URL(`${PORTAL_BASE}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const headers: Record<string, string> = {
      Cookie: this.cookieStr,
      Accept: "application/json, text/plain, application/x-pem-file, */*",
    };
    if (this.csrf) { headers["csrf"] = this.csrf; headers["csrf_ts"] = this.csrfTs; }

    console.log(`[portal] GET ${url.pathname}${url.search}`);
    const res = await fetch(url.toString(), { headers });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const m = raw.match(/^([^=]+)=([^;]*)/);
      if (m && !this.cookieStr.includes(m[1] + "=")) this.cookieStr += "; " + m[1] + "=" + m[2];
    }
    const text = await res.text();
    const contentType = res.headers.get("content-type") ?? "";
    console.log(`[portal] GET ${url.pathname} → ${res.status} ${contentType} ${text.length}b`);
    return { status: res.status, rawText: text, contentType };
  }

  // ── App Store Connect API Keys (.p8) ────────────────────────────────────

  /**
   * Create an App Store Connect API key via the developer portal's
   * `account/auth/key/v2/create` endpoint. Reverse-engineered from the
   * _current_ @expo/apple-utils npm package (v2.1.21), which is what
   * EAS CLI uses to manage Apple credentials in production.
   *
   * This differs from older published reverse-engineering guides:
   *   • URL uses the `/v2/create` suffix (Apple kept it)
   *   • Field is `serviceConfigurations`, shape is an object keyed by
   *     service id (NOT `serviceConfigurationsRequests: [...]` array)
   *   • Body REQUIRES `scope: "team"`
   *   • Needs a scope-specific CSRF warmup via the `keys` endpoint
   *     before the create call (EAS's `ensureCSRFAsync("keys", …)`)
   *
   * For an App Store Connect API key (PUBLIC_API, used by altool for
   * TestFlight uploads), `serviceConfigurations` is an empty object `{}`.
   * For an APNs auth key, it's `{ "U27F4V844T": [] }`. For MusicKit:
   * `{ "6A7HVUVQ3M": [musicId] }`, etc.
   *
   * Apple's name validator rejects parentheses, brackets, and most
   * punctuation — sanitize to alphanumeric + space + dash + underscore
   * + period and collapse whitespace.
   */
  async createApiKey(
    rawName: string,
    serviceConfigurations: Record<string, unknown[]> = {}
  ): Promise<{ keyId: string; raw: any }> {
    // Sanitize: drop forbidden chars, leave headroom for a "(N)" suffix
    // since Apple caps key names at 50 chars and we may need to dedupe.
    const baseName = rawName
      .replace(/[^A-Za-z0-9 _\-.]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 45);
    if (!baseName) throw new Error("createApiKey: name is empty after sanitization");

    // EAS-style CSRF warmup AND name-collision discovery in one trip:
    // listApiKeys refreshes the scoped CSRF for the "keys" area
    // (per-section tokens, the listTeams CSRF isn't valid here) and
    // hands us back the existing key names so we can dodge Apple's
    // duplicate-name rejection ("Another key with same name exists").
    let existingNames = new Set<string>();
    try {
      const list = await this.listApiKeys();
      existingNames = new Set(
        (list.keys ?? []).map((k: any) => String(k.keyName ?? "").trim())
      );
    } catch {
      // Non-fatal — the create call will surface CSRF / collision
      // errors if the warmup mattered and failed.
    }

    const name = pickUniqueKeyName(baseName, existingNames);

    // EAS's portalRequestAsync auto-injects teamId into every body.
    // Apple rejects the create call without it with resultCode 35.
    const body = {
      teamId: this.teamId,
      name,
      serviceConfigurations,
      scope: "team",
    };
    const result = await this.postJson("account/auth/key/v2/create", body);
    // checkPortalResponse inside postJson already throws on resultCode != 0,
    // so any error like "Invalid Auth Key name" surfaces as an exception
    // before reaching this point.
    const created = result.body?.keys?.[0] ?? result.body?.key ?? result.body?.data ?? result.body;
    const keyId =
      created?.keyId ??
      created?.id ??
      created?.kid ??
      created?.attributes?.kid;
    if (!keyId) {
      throw new Error(`createApiKey: no key id in response. Body: ${result.rawText.slice(0, 400)}`);
    }
    return { keyId, raw: created };
  }

  /**
   * Fetch a single API key by id via `account/auth/key/get`. Reverse-
   * engineered from Spaceship's `get_key`. Returns the raw key record so
   * the caller can extract whatever fields it needs (e.g. issuerId).
   *
   * Form-encoded POST — same shape as every other PortalClient mutation
   * except the JSON `create` endpoint.
   */
  async getApiKey(keyId: string): Promise<any> {
    const data = await this.post("account/auth/key/get", {
      teamId: this.teamId,
      keyId,
    });
    return data?.keys?.[0] ?? data?.key ?? data?.data ?? data;
  }

  /**
   * Revoke an existing key. Form-encoded POST per Spaceship's
   * `revoke_key!`. Used for cleaning up orphan keys created during
   * failed wizard runs.
   */
  async revokeApiKey(keyId: string): Promise<void> {
    await this.post("account/auth/key/revoke", {
      teamId: this.teamId,
      keyId,
    });
  }

  // ── APNs Authentication Keys (.p8) ──────────────────────────────────────

  /** Apple's hardcoded service id for APNs auth keys (from Spaceship). */
  static readonly APNS_SERVICE_ID = "U27F4V844T";

  /**
   * Create an APNs Authentication Key (.p8) via the developer portal.
   *
   * Apple requires BOTH `serviceConfigurations` (the map) AND
   * `serviceConfigurationsRequests` (the array of full config objects)
   * in the v2/create body. Just sending the map alone results in
   * "No value was provided for the parameter 'serviceConfigurations'".
   *
   * The exact body comes from @expo/apple-utils v2.1.21 — both fields
   * are produced by separate functions (`d` for the map, `h` for the
   * array) and merged into the create payload.
   *
   * Apple also rejects duplicate key names ("Another key with same
   * name exists") — we dedupe by listing existing keys first and
   * appending " (N)" until we find a free slot, mirroring the
   * provisioning profile dedup.
   */
  async createApnsAuthKey(rawName: string): Promise<{ keyId: string; pem: string; raw: any }> {
    const baseName = rawName
      .replace(/[^A-Za-z0-9 _\-.]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 45); // headroom for a " (N)" suffix
    if (!baseName) throw new Error("createApnsAuthKey: name is empty after sanitization");

    // CSRF warmup + name-collision discovery in one trip
    let existingNames = new Set<string>();
    try {
      const list = await this.listApiKeys();
      existingNames = new Set(
        (list.keys ?? []).map((k: any) => String(k.keyName ?? "").trim())
      );
    } catch { /* ignore */ }

    const name = pickUniqueKeyName(baseName, existingNames);

    const body = {
      teamId: this.teamId,
      name,
      serviceConfigurations: {
        [PortalClient.APNS_SERVICE_ID]: [],
      },
      serviceConfigurationsRequests: [
        {
          isNew: true,
          serviceId: PortalClient.APNS_SERVICE_ID,
          identifiers: {},
          environment: "all",
          scope: "team",
        },
      ],
      scope: "team",
    };
    const result = await this.postJson("account/auth/key/v2/create", body);
    const created = result.body?.keys?.[0];
    if (!created?.keyId) {
      throw new Error(`createApnsAuthKey: no key id in response. Body: ${result.rawText.slice(0, 400)}`);
    }
    // Download the .p8 — Apple only allows this once
    const pem = await this.downloadApiKey(created.keyId);
    return { keyId: created.keyId, pem, raw: created };
  }

  /**
   * Find existing APNs auth keys in the team. Used by the wizard to
   * detect "you already have one" cases and offer to reuse rather than
   * proliferate keys.
   */
  async listApnsAuthKeys(): Promise<{ keyId: string; keyName: string; canDownload: boolean }[]> {
    const list = await this.listApiKeys();
    return (list.keys ?? [])
      .filter((k: any) =>
        (k.services ?? []).some((s: any) => s.id === PortalClient.APNS_SERVICE_ID || /apns/i.test(s.name ?? ""))
      )
      .map((k: any) => ({
        keyId: k.keyId,
        keyName: k.keyName,
        canDownload: Boolean(k.canDownload),
      }));
  }

  /**
   * Download an existing App Store Connect API key as PEM. Spaceship's
   * `download_key` endpoint — GET with teamId + keyId in query string.
   * Returns the raw .p8 PEM text. Apple shows the .p8 exactly once
   * (after creation), so call this immediately after createApiKey.
   */
  async downloadApiKey(keyId: string): Promise<string> {
    const { status, rawText, contentType } = await this.getRaw("account/auth/key/download", {
      teamId: this.teamId,
      keyId,
    });
    if (status !== 200) {
      throw new Error(`downloadApiKey failed (${status}): ${rawText.slice(0, 200)}`);
    }
    // Plain PEM text response
    if (rawText.includes("BEGIN PRIVATE KEY")) return rawText;
    // JSON wrapper variants
    if (contentType.includes("json")) {
      try {
        const parsed = JSON.parse(rawText);
        const candidates = [
          parsed?.privateKey,
          parsed?.key?.privateKey,
          parsed?.keys?.[0]?.privateKey,
          parsed?.data?.attributes?.privateKey,
          parsed?.value,
        ];
        for (const c of candidates) {
          if (typeof c === "string" && c.includes("BEGIN PRIVATE KEY")) return c;
        }
      } catch { /* fall through */ }
    }
    throw new Error(`downloadApiKey returned no PEM. Content-Type=${contentType} body=${rawText.slice(0, 300)}`);
  }

  /**
   * List existing API keys via the portal. Used to discover the team's
   * issuer id — every key in the team shares the same issuer id, and
   * altool needs it alongside the key id and .p8 file.
   *
   * Form-encoded POST (NOT JSON), with pagination params, per Spaceship's
   * `list_keys` method. JSON returned 415 from this endpoint.
   */
  async listApiKeys(): Promise<{ keys: any[]; issuerId?: string }> {
    const data = await this.post("account/auth/key/list", {
      teamId: this.teamId,
      pageNumber: "1",
      pageSize: "500",
      sort: "name=asc",
    });
    const keys = data?.keys ?? [];
    // Issuer id may live on the response root, in a metadata bag, or on
    // each key — try all known paths.
    const issuerId =
      data?.issuerId ??
      data?.issuer ??
      data?.team?.issuerId ??
      keys[0]?.issuerId ??
      keys[0]?.issuer;
    return { keys, issuerId };
  }

  private async post(path: string, params: Record<string, string | string[]>): Promise<any> {
    // Build form body using URLSearchParams (proper encoding)
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) { for (const item of v) body.append(k, item); }
      else body.set(k, v);
    }
    const bodyStr = body.toString();

    const headers: Record<string, string> = {
      Cookie: this.cookieStr,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    if (this.csrf) { headers["csrf"] = this.csrf; headers["csrf_ts"] = this.csrfTs; }

    if (process.env.FASTNODE_DEBUG) console.log(`[portal] POST ${path} body=${bodyStr.slice(0, 200)}`);
    const res = await fetch(`${PORTAL_BASE}/${path}`, { method: "POST", headers, body: bodyStr });

    // Update CSRF
    if (res.headers.get("csrf")) { this.csrf = res.headers.get("csrf")!; this.csrfTs = res.headers.get("csrf_ts") ?? ""; }
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const m = raw.match(/^([^=]+)=([^;]*)/);
      if (m && !this.cookieStr.includes(m[1] + "=")) this.cookieStr += "; " + m[1] + "=" + m[2];
    }

    const text = await res.text();
    let data: any;
    try { data = JSON.parse(text); } catch { throw new Error(`Portal returned non-JSON: ${text.slice(0, 200)}`); }
    checkPortalResponse(data, this.session);
    return data;
  }

  // ── Teams ──────────────────────────────────────────────────────────────

  async listTeams(): Promise<any[]> {
    // Pass pagination params (matching the other list* methods) — without them
    // Apple's listTeams.action returns only a small default page, hiding teams
    // for users who belong to many.
    const data = await this.post("account/listTeams.action", {
      pageSize: "500", pageNumber: "1",
    });
    return data.teams ?? [];
  }

  // ── App IDs / Bundle IDs ───────────────────────────────────────────────

  async listAppIds(): Promise<any[]> {
    const data = await this.post("account/ios/identifiers/listAppIds.action", {
      teamId: this.teamId, pageSize: "500", pageNumber: "1", sort: "name=asc",
    });
    return data.appIds ?? [];
  }

  async createAppId(params: { identifier: string; name: string; enablePush?: boolean; enableIAP?: boolean }): Promise<any> {
    // Apple's App ID name validator allows only alphanumerics + spaces
    // ("Please choose a name containing only alphanumeric characters and
    // spaces") — sanitize so a caller can safely pass a bundle id as the
    // display name. The `identifier` is unaffected.
    const safeName =
      params.name.replace(/[^0-9A-Za-z\s]/g, " ").replace(/\s+/g, " ").trim() || "App";
    const reqParams: Record<string, string> = {
      teamId: this.teamId, type: "explicit", identifier: params.identifier, name: safeName,
    };
    if (params.enablePush) reqParams.push = "on";
    if (params.enableIAP !== false) reqParams.inAppPurchase = "on";
    const data = await this.post("account/ios/identifiers/addAppId.action", reqParams);
    return data.appId;
  }

  async deleteAppId(appIdId: string): Promise<void> {
    await this.post("account/ios/identifiers/deleteAppId.action", { teamId: this.teamId, appIdId });
  }

  /**
   * Toggle a capability (a.k.a. "service") on a bundle ID. Mirrors
   * Spaceship::Portal's `update_service` — the legacy portal endpoint
   * still works and is the only session-cookie-authenticated way to flip
   * capabilities like Push Notifications and Sign in with Apple from
   * outside the Apple Developer web UI.
   *
   * Common service codes (from Spaceship portal/portal_client.rb):
   *   push          → push notifications
   *   APG3427HIY    → Sign in with Apple
   *   IAD53UNK2F    → in-app purchase
   *   homeKit       → HomeKit
   *   healthKit     → HealthKit
   *
   * @param featureType  Apple's internal capability key (string code or short name)
   * @param enabled      true → turn on, false → turn off
   */
  async setBundleCapability(params: {
    appIdId: string;
    featureType: string;
    enabled: boolean;
  }): Promise<void> {
    await this.post("account/ios/identifiers/updateAppService.action", {
      teamId: this.teamId,
      displayId: params.appIdId,
      featureType: params.featureType,
      featureValue: params.enabled ? "on" : "off",
    });
  }

  // ── Application Groups ──────────────────────────────────────────────────
  //
  // App Groups (e.g. `group.com.playspina.com`) are the only clean way to
  // share data — an auth token, in our case — between a host app and an
  // embedded extension (Messages / Notification Service / etc.). App Store
  // Connect API keys (.p8) genuinely cannot manage them; Apple only exposes
  // group create/associate through this legacy session-cookie portal API,
  // which is why they live on PortalClient (Apple ID session) and not on the
  // ASC REST client. Endpoint shapes ported 1:1 from Spaceship's
  // portal_client.rb (listApplicationGroups / addApplicationGroup /
  // assignApplicationGroupToAppId).

  /** Apple's internal feature code for the App Groups capability. */
  static readonly APP_GROUPS_FEATURE = "APG3427HIY";

  /** List all app groups in the team. */
  async listAppGroups(): Promise<any[]> {
    const data = await this.post("account/ios/identifiers/listApplicationGroups.action", {
      teamId: this.teamId, pageNumber: "1", pageSize: "500", sort: "name=asc",
    });
    return data.applicationGroupList ?? [];
  }

  /**
   * Create an app group, returning the raw group record. Idempotent —
   * Apple rejects a duplicate group identifier ("Multiple App Groups may
   * not have the same identifier"), so we list first and reuse an existing
   * group when the identifier already exists in the team.
   *
   * Note the two ids on the returned record: `identifier` is the
   * `group.com.…` string you type, while `applicationGroup` is Apple's
   * opaque internal handle that association actually requires — do NOT pass
   * the human identifier to assignAppGroups.
   */
  async createAppGroup(params: { identifier: string; name: string }): Promise<any> {
    const existing = await this.listAppGroups();
    const hit = existing.find((g: any) => g.identifier === params.identifier);
    if (hit) return hit;
    // Apple's App Group *name* validator rejects punctuation — periods,
    // in particular ("An invalid value … for the parameter 'name'"). Mirror
    // Spaceship's valid_name_for: keep alphanumerics + spaces, collapse the
    // rest. The `identifier` (group.com.…) is unaffected.
    const safeName =
      params.name.replace(/[^0-9A-Za-z\s]/g, " ").replace(/\s+/g, " ").trim() || "App Group";
    const data = await this.post("account/ios/identifiers/addApplicationGroup.action", {
      teamId: this.teamId, identifier: params.identifier, name: safeName,
    });
    return data.applicationGroup;
  }

  /**
   * Enable the App Groups capability on an App ID. Required before an
   * App ID can have a group associated with it — mirrors Spaceship
   * enabling `AppService::AppGroup` before `associate_groups`.
   */
  async enableAppGroups(appIdId: string): Promise<void> {
    // App Groups enables via the legacy `updateService.action` endpoint with
    // a boolean-string featureValue — NOT `updateAppService.action` (which
    // reports "Service mapping to the requested URL is not available" for
    // this feature). Mirrors Spaceship's AppService::AppGroup service_uri +
    // value. Must succeed before assignAppGroups, or Apple rejects the
    // association ("Application Group feature should be enabled before …").
    await this.post("account/ios/identifiers/updateService.action", {
      teamId: this.teamId,
      displayId: appIdId,
      featureType: PortalClient.APP_GROUPS_FEATURE,
      featureValue: "true",
    });
  }

  /**
   * Associate one or more app groups with an App ID. `appGroupIds` are the
   * internal ids (Spaceship's `app_group_id`), NOT the `group.com.…`
   * identifiers. Apple wants both `appIdId` and `displayId` set to the
   * App ID's internal id, per Spaceship's associate_groups_with_app.
   */
  async assignAppGroups(params: { appIdId: string; appGroupIds: string[] }): Promise<void> {
    await this.post("account/ios/identifiers/assignApplicationGroupToAppId.action", {
      teamId: this.teamId,
      appIdId: params.appIdId,
      displayId: params.appIdId,
      applicationGroups: params.appGroupIds,
    });
  }

  // ── Apple Pay merchants (OMCs) ─────────────────────────────────────────
  //
  // Merchant IDs are team-level identifiers (merchant.com.…) that an App ID's
  // Apple Pay capability must be LINKED to — enabling the capability alone
  // produces profiles that fail with "doesn't support the … Merchant ID".
  // Like App Groups, merchants are only manageable through the legacy
  // session-cookie portal API. Endpoint shapes ported 1:1 from Spaceship's
  // portal_client.rb (merchants / create_merchant! /
  // associate_merchants_with_app).

  /** Apple's internal feature code for the Apple Pay capability. */
  static readonly APPLE_PAY_FEATURE = "OM633U5T5G";

  /**
   * List all Apple Pay merchant IDs in the team. Each record maps
   * (per Spaceship's merchant.rb attr_mapping): `omcId` = internal id,
   * `identifier` = the human `merchant.com.…` string, `name` = display name.
   */
  async listMerchants(): Promise<any[]> {
    const data = await this.post("account/ios/identifiers/listOMCs.action", {
      teamId: this.teamId, pageNumber: "1", pageSize: "500", sort: "name=asc",
    });
    return data.identifierList ?? [];
  }

  /**
   * Register (or reuse) a merchant ID, returning its INTERNAL id (`omcId`) —
   * Apple's opaque handle that association requires, NOT the human
   * `merchant.com.…` identifier. Idempotent: lists first and reuses an
   * existing merchant with the same identifier. Endpoint + params ported 1:1
   * from Spaceship's create_merchant! (addOMC.action).
   */
  async createMerchant(params: { identifier: string; name: string }): Promise<string> {
    const existing = await this.listMerchants();
    const hit = existing.find((m: any) => m.identifier === params.identifier);
    if (hit?.omcId) return String(hit.omcId);
    // Same name validator as App Groups: alphanumerics + spaces only.
    const safeName =
      params.name.replace(/[^0-9A-Za-z\s]/g, " ").replace(/\s+/g, " ").trim() || "Merchant";
    const data = await this.post("account/ios/identifiers/addOMC.action", {
      name: safeName, identifier: params.identifier, teamId: this.teamId,
    });
    // Spaceship's create_merchant! reads parse_response(r, 'omcId'); the
    // created record may be nested under `omcId` or returned flat.
    const rec = data.omcId ?? data;
    const id = typeof rec === "string" ? rec : (rec?.omcId ?? rec?.merchantId);
    if (!id) {
      throw new Error("Apple returned no internal merchant id (omcId) for the registered merchant.");
    }
    return String(id);
  }

  /**
   * Enable the Apple Pay capability on an App ID. Apple Pay is a standard
   * AppService (service_id OM633U5T5G) whose service_uri is the default
   * `updateService.action` — confirmed in Spaceship's app_service.rb.
   */
  async enableApplePay(appIdId: string): Promise<void> {
    await this.post("account/ios/identifiers/updateService.action", {
      teamId: this.teamId,
      displayId: appIdId,
      featureType: PortalClient.APPLE_PAY_FEATURE,
      featureValue: "true",
    });
  }

  /**
   * Associate merchant IDs with an App ID's Apple Pay capability. `omcIds`
   * are the internal ids (each merchant record's `omcId`), NOT the
   * `merchant.com.…` identifiers. Endpoint + params ported 1:1 from
   * Spaceship's associate_merchants_with_app (assignOMCToAppId.action — note
   * the singular "OMC", and NO displayId param).
   */
  async assignMerchants(params: { appIdId: string; omcIds: string[] }): Promise<void> {
    await this.post("account/ios/identifiers/assignOMCToAppId.action", {
      teamId: this.teamId,
      appIdId: params.appIdId,
      omcIds: params.omcIds,
    });
  }

  /**
   * Create an Apple Pay **Payment Processing Certificate** on a merchant ID
   * from a CSR — the certificate a PSP (e.g. Stripe) hands you as a CSR, which
   * must be uploaded to the Merchant ID in Apple Developer, then the resulting
   * `.cer` downloaded and given back to the PSP so it can decrypt payment
   * tokens. This is the one manual Apple-portal step in wiring up Apple Pay.
   *
   * Ported 1:1 from Spaceship's create_certificate! (submitCertificateRequest
   * .action): the merchant's INTERNAL id (`omcId`) is passed as BOTH `appIdId`
   * and `specialIdentifierDisplayId` — the latter is how the portal scopes a
   * cert to a merchant/special identifier rather than an App ID. The cert type
   * is APPLE_PAY (`4APLUP237T`). Returns the created certRequest (its
   * `certificateId` feeds `downloadApplePayCertificate`).
   *
   * @param omcId       the merchant's internal id (from createMerchant/listMerchants)
   * @param csrContent  the PEM CSR string (Stripe's "Apple Pay CSR")
   */
  async createApplePayCertificate(params: { omcId: string; csrContent: string }): Promise<any> {
    const data = await this.post("account/ios/certificate/submitCertificateRequest.action", {
      teamId: this.teamId,
      type: PortalClient.CERT_TYPES.APPLE_PAY,
      csrContent: params.csrContent,
      appIdId: params.omcId,
      specialIdentifierDisplayId: params.omcId,
    });
    return data.certRequest;
  }

  /**
   * Download an Apple Pay Payment Processing Certificate's raw bytes by its
   * certificate id (from `createApplePayCertificate`). Thin wrapper over
   * `downloadCertificate` pinned to the APPLE_PAY type — the DER `.cer` you
   * upload back into Stripe.
   */
  async downloadApplePayCertificate(certificateId: string): Promise<Buffer> {
    return this.downloadCertificate(certificateId, PortalClient.CERT_TYPES.APPLE_PAY);
  }

  // ── Certificates ───────────────────────────────────────────────────────

  async listCertificates(types?: string[]): Promise<any[]> {
    // Default to all known iOS cert type codes plus Fastlane's list of
    // legacy type codes (OLDER_IOS_CERTIFICATE_TYPES). The portal may still
    // return these older codes for pre-existing certs and Fastlane's
    // `Certificate.all` includes them — see certificate.rb line 278.
    const iosTypes = types ?? [
      PortalClient.CERT_TYPES.IOS_DEVELOPMENT,
      PortalClient.CERT_TYPES.IOS_DISTRIBUTION,
      ...PortalClient.OLDER_IOS_CERTIFICATE_TYPES,
    ];
    const data = await this.post("account/ios/certificate/listCertRequests.action", {
      teamId: this.teamId, pageSize: "500", pageNumber: "1",
      sort: "certRequestStatusCode=asc", types: iosTypes.join(","),
    });
    return data.certRequests ?? [];
  }

  async listPushCertificates(): Promise<any[]> {
    // iOS-only push cert type codes, deduplicated. The endpoint
    // `account/ios/certificate/listCertRequests.action` rejects any code
    // that isn't an iOS code (so Mac push types, even if listed in
    // CERT_TYPES, must be excluded) and rejects duplicates in the comma
    // list. We also include the legacy push cert codes from before
    // Apple's 2017 cert restructuring — they still occasionally appear
    // for older bundles.
    //
    // The modern unified "Apple Push Services" cert (one cert for both
    // prod + sandbox) reuses IOS_PRODUCTION_PUSH (UPV3DW712I), so the
    // first two codes catch every modern case.
    const types = Array.from(
      new Set([
        PortalClient.CERT_TYPES.IOS_PRODUCTION_PUSH,
        PortalClient.CERT_TYPES.IOS_DEVELOPMENT_PUSH,
        // Legacy push codes from OLDER_IOS_CERTIFICATE_TYPES
        "3BQKVH9I2X",
        "BKLRAVXMGM",
      ])
    );
    const data = await this.post("account/ios/certificate/listCertRequests.action", {
      teamId: this.teamId, pageSize: "500", pageNumber: "1",
      sort: "certRequestStatusCode=asc",
      types: types.join(","),
    });
    return data.certRequests ?? [];
  }

  /**
   * Create a certificate from a CSR. Returns a record with at least
   * `certificateId`, plus `certificateContent` (base64 DER) when Apple's
   * reply includes it.
   */
  async createCertificate(params: { type: string; csrContent: string; appIdId?: string }): Promise<any> {
    // Apple's certificate page makes this type through a newer endpoint.
    if (params.type === PortalClient.CERT_TYPES.DEVELOPER_ID_APPLICATION) {
      return this.createDeveloperIdApplicationCertificate(params.csrContent);
    }
    const reqParams: Record<string, string> = {
      teamId: this.teamId, type: params.type, csrContent: params.csrContent,
    };
    if (params.appIdId) reqParams.appIdId = params.appIdId;
    const data = await this.post("account/ios/certificate/submitCertificateRequest.action", reqParams);
    return data.certRequest;
  }

  /**
   * Create a "Developer ID Application" certificate through the JSON:API
   * endpoint that Apple's own certificate page uses. The reply is a JSON:API
   * resource, not a `certRequest`, so it is flattened to the field names that
   * callers of `createCertificate` already read.
   */
  private async createDeveloperIdApplicationCertificate(csrContent: string): Promise<any> {
    const reply = await this.postV1("certificates", {
      data: {
        type: "certificates",
        attributes: {
          certificateType: PortalClient.CERT_TYPES.DEVELOPER_ID_APPLICATION,
          teamId: this.teamId,
          csrContent,
        },
      },
    });
    const id = reply?.data?.id;
    if (!id) {
      throw new Error("createCertificate: Apple accepted the request but returned no certificate id.");
    }
    return { ...reply.data.attributes, certificateId: id };
  }

  async downloadCertificate(certId: string, type: string): Promise<Buffer> {
    const headers: Record<string, string> = { Cookie: this.cookieStr, Accept: "application/json" };
    const res = await fetch(
      `${PORTAL_BASE}/account/ios/certificate/downloadCertificateContent.action?teamId=${this.teamId}&certificateId=${certId}&type=${type}`,
      { headers }
    );
    return Buffer.from(await res.arrayBuffer());
  }

  async revokeCertificate(certId: string, type: string): Promise<void> {
    await this.post("account/ios/certificate/revokeCertificate.action", {
      teamId: this.teamId, certificateId: certId, type,
    });
  }

  // ── Devices ────────────────────────────────────────────────────────────

  async listDevices(): Promise<any[]> {
    const data = await this.post("account/ios/device/listDevices.action", {
      teamId: this.teamId, pageSize: "500", pageNumber: "1", sort: "name=asc", includeRemovedDevices: "false",
    });
    return data.devices ?? [];
  }

  async registerDevice(params: { name: string; udid: string; deviceClass?: string }): Promise<any> {
    const data = await this.post("account/ios/device/addDevices.action", {
      teamId: this.teamId, deviceNames: params.name, deviceNumbers: params.udid,
      register: "single", deviceClasses: params.deviceClass ?? "iphone",
    });
    return (data.devices ?? [])[0];
  }

  // ── Provisioning Profiles ──────────────────────────────────────────────

  async listProfiles(): Promise<any[]> {
    const data = await this.post("account/ios/profile/listProvisioningProfiles.action", {
      teamId: this.teamId, includeInactiveProfiles: "true",
      pageSize: "500", pageNumber: "1", sort: "name=asc",
    });
    return data.provisioningProfiles ?? [];
  }

  async createProfile(params: {
    appIdId: string;
    name: string;
    distributionType: string; // "limited" (dev), "store" (appstore), "adhoc"
    certificateIds: string[];
    deviceIds?: string[];
  }): Promise<any> {
    const reqParams: Record<string, string | string[]> = {
      teamId: this.teamId,
      appIdId: params.appIdId,
      distributionType: params.distributionType,
      provisioningProfileName: params.name,
      certificateIds: params.certificateIds,
    };
    if (params.deviceIds?.length) reqParams.deviceIds = params.deviceIds;
    const data = await this.post("account/ios/profile/createProvisioningProfile.action", reqParams);
    return data.provisioningProfile;
  }

  async deleteProfile(profileId: string): Promise<void> {
    await this.post("account/ios/profile/deleteProvisioningProfile.action", {
      teamId: this.teamId, provisioningProfileId: profileId,
    });
  }

  async downloadProfile(profileId: string): Promise<Buffer> {
    const headers: Record<string, string> = { Cookie: this.cookieStr };
    const res = await fetch(
      `${PORTAL_BASE}/account/ios/profile/downloadProfileContent?teamId=${this.teamId}&provisioningProfileId=${profileId}`,
      { headers }
    );
    return Buffer.from(await res.arrayBuffer());
  }

  // ── Certificate Type Constants ─────────────────────────────────────────

  /**
   * Apple certificate type codes. Most come from Fastlane's
   * spaceship/portal/certificate.rb IOS_CERTIFICATE_TYPE_IDS / MAC_CERTIFICATE_TYPE_IDS.
   *
   * The Developer ID Application entry deliberately differs. Fastlane maps
   * `DIVN2GW3XT` to DeveloperIdApplication, but Apple's certificate page uses
   * that code for the kernel extension certificate, so here it is
   * DEVELOPER_ID_KEXT. DEVELOPER_ID_APPLICATION is the type name that the
   * JSON:API endpoint takes; see `createCertificate`.
   */
  static CERT_TYPES = {
    // iOS
    IOS_DEVELOPMENT: "5QPB9NHCEI",
    IOS_DISTRIBUTION: "R58UK2EWSO",        // App Store Production
    IOS_IN_HOUSE: "9RQEK7MSXA",
    IOS_DEVELOPMENT_PUSH: "JKG5JZ54H7",
    IOS_PRODUCTION_PUSH: "UPV3DW712I",
    APPLE_PUSH_PRODUCTION: "UPV3DW712I",   // alias
    APPLE_PUSH_SANDBOX: "JKG5JZ54H7",      // alias
    PASSBOOK: "Y3B2F3TYSI",
    WEBSITE_PUSH: "3T2ZP62QW8",
    VOIP_PUSH: "E5D663CMZW",
    APPLE_PAY: "4APLUP237T",
    APPLE_PAY_MERCHANT_IDENTITY: "MD8Q2VRT6A",
    // Universal (Apple Development/Distribution)
    APPLE_DEVELOPMENT: "83Q87W3TGH",
    APPLE_DISTRIBUTION: "WXV89964HE",
    // Mac
    MAC_DEVELOPMENT: "749Y1QAGU7",
    MAC_APP_DISTRIBUTION: "HXZEUKP0FP",
    MAC_INSTALLER_DISTRIBUTION: "2PQI8IDXNH",
    MAC_PRODUCTION_PUSH: "CDZ7EMXIZ1",
    MAC_DEVELOPMENT_PUSH: "HQ4KP3I34R",
    DEVELOPER_ID_APPLICATION: "DEVELOPER_ID_APPLICATION_G2",
    DEVELOPER_ID_KEXT: "DIVN2GW3XT",
    DEVELOPER_ID_INSTALLER: "OYVN2GW35E",
  } as const;

  /**
   * Legacy iOS certificate type codes that can still appear in the portal
   * responses. Port of Fastlane's Spaceship::Portal::Certificate
   * OLDER_IOS_CERTIFICATE_TYPES list (certificate.rb lines 180-189).
   */
  static OLDER_IOS_CERTIFICATE_TYPES: readonly string[] = [
    "3BQKVH9I2X", // old ProductionPush
    "BKLRAVXMGM", // old DevelopmentPush
    // Also sent by the browser, but not sure what they represent:
    "T44PTHVNID",
    "DZQUP8189Y",
    "FGQUP4785Z",
    "S5WE21TULA",
    "FUOY7LWJET",
  ] as const;
}
