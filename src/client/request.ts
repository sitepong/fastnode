import type { TokenManager } from "./auth.js";
import { ProgramLicenseAgreementError } from "./apple-session.js";
import type {
  JsonApiErrorResponse,
  JsonApiListResponse,
  JsonApiResponse,
  ListParams,
  RequestOptions,
} from "./types.js";

const PRODUCTION_BASE = "https://api.appstoreconnect.apple.com";
const ENTERPRISE_BASE = "https://api.enterprise.developer.apple.com";

const MAX_RETRIES = 5;
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60_000;
/** Fastlane's TooManyRequestsError gives up after 3600s cumulative backoff. */
const MAX_RATE_LIMIT_BACKOFF_MS = 3_600_000;

export class AppStoreConnectError extends Error {
  constructor(
    message: string,
    public status: number,
    public errors: JsonApiErrorResponse["errors"] = []
  ) {
    super(message);
    this.name = "AppStoreConnectError";
  }
}

export class RateLimitError extends AppStoreConnectError {
  constructor(public retryAfter: number) {
    super(`Rate limited. Retry after ${retryAfter}s`, 429);
    this.name = "RateLimitError";
  }
}

/**
 * Per-request retry control. Mirrors fastlane's `post(url, body, tries:)`
 * (spaceship 6ca648a66 / 5a3b1a97e): Apple can answer a 5xx after it has
 * already processed a POST, so resending it creates a duplicate (a second
 * certificate, a second profile) or is refused. Pass `retry: false` (or
 * `tries: 1`) for requests that must be sent at most once. A 401 token
 * refresh and a 429 back-off still resend, because Apple refused those
 * requests without processing them.
 */
export interface RetryOptions {
  /** `false` sends the request once: a 5xx fails at once. Default `true`. */
  retry?: boolean;
  /** Total attempts for 5xx errors (default 6: one try plus five retries). */
  tries?: number;
}

/** Caps how many items `all`/`paginate` read, separately from the page size. */
export interface PaginateOptions {
  /**
   * Stop after this many items, without fetching further pages. Mirrors
   * fastlane's `Response#models_up_to` (dfce6e20e): `limit` on the API is the
   * page size, so `limit: 1` alone still walks every page.
   */
  maxItems?: number;
}

/** The App Store Connect API's largest `limit` (page size). */
export const MAX_PAGE_SIZE = 200;

export class RequestClient {
  private baseUrl: string;
  private tokenManager: TokenManager;

  constructor(tokenManager: TokenManager, enterprise = false) {
    this.tokenManager = tokenManager;
    this.baseUrl = enterprise ? ENTERPRISE_BASE : PRODUCTION_BASE;
  }

  async request<T>(path: string, options: RequestOptions & RetryOptions = {}): Promise<T> {
    const { method = "GET", body, params, headers: extraHeaders } = options;
    // Attempts allowed for a 5xx: one try plus MAX_RETRIES retries by default.
    const serverErrorTries =
      options.retry === false ? 1 : Math.max(1, Math.min(options.tries ?? MAX_RETRIES + 1, MAX_RETRIES + 1));
    let serverErrorAttempts = 0;

    let url = `${this.baseUrl}${path}`;
    if (params) {
      const searchParams = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          searchParams.set(key, value.join(","));
        } else {
          searchParams.set(key, String(value));
        }
      }
      const qs = searchParams.toString();
      if (qs) url += `?${qs}`;
    }

    let lastError: Error | null = null;
    // Soft-cumulative backoff for 429 that doubles on each hit, mirroring
    // Fastlane's Spaceship::ConnectAPI::APIClient#with_asc_retry 429 handler:
    // `Kernel.sleep(backoff); backoff *= 2`, giving up past 3600s.
    let rateLimitBackoffMs = INITIAL_BACKOFF_MS;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const token = await this.tokenManager.getToken();

      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...extraHeaders,
      };

      const res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });

      if (res.ok) {
        if (res.status === 204) return undefined as T;
        return (await res.json()) as T;
      }

      // Handle 401 — refresh token and retry once
      if (res.status === 401 && attempt === 0) {
        this.tokenManager.invalidate();
        continue;
      }

      // Handle 429 — rate limit. Prefer server's Retry-After header when
      // provided, otherwise fall back to Fastlane's doubling backoff.
      if (res.status === 429) {
        if (rateLimitBackoffMs > MAX_RATE_LIMIT_BACKOFF_MS) {
          throw new RateLimitError(Math.floor(rateLimitBackoffMs / 1000));
        }
        const retryAfterHeader = res.headers.get("Retry-After");
        const sleepMs = retryAfterHeader
          ? parseInt(retryAfterHeader, 10) * 1000
          : rateLimitBackoffMs;
        await sleep(sleepMs);
        rateLimitBackoffMs *= 2;
        continue;
      }

      // Parse error body early so we can inspect it for 403/502 special cases.
      const errorBody = await res.json().catch(() => null);
      if (res.status >= 500) serverErrorAttempts++;
      const mayRetryServerError = serverErrorAttempts < serverErrorTries && attempt < MAX_RETRIES;
      const errors = (errorBody as JsonApiErrorResponse)?.errors || [];

      // Handle 403 — detect missing/expired program license agreement.
      // Mirrors api_client.rb's ProgramLicenseAgreementUpdated branch.
      if (res.status === 403) {
        const firstCode = errors[0]?.code;
        if (firstCode === "FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED") {
          const detail =
            errors.map((e) => e.detail || e.title).join("; ") ||
            "Required agreements are missing or expired.";
          throw new ProgramLicenseAgreementError(
            `${detail} Please manually log into your Apple Developer account to review and accept the updated agreement.`,
            []
          );
        }
      }

      // Handle 502 — special-case "Could not process this request" retry.
      // Mirrors api_client.rb's BadGatewayError branch (issue fastlane#19264).
      if (res.status === 502 && mayRetryServerError) {
        const bodyText = errorBody ? JSON.stringify(errorBody) : "";
        if (bodyText.includes("Could not process this request")) {
          const backoff = Math.min(
            INITIAL_BACKOFF_MS * Math.pow(2, attempt),
            MAX_BACKOFF_MS
          );
          await sleep(backoff + Math.random() * 500);
          continue;
        }
      }

      // Handle 5xx — retry with exponential backoff, every method included
      // (fastlane retries POSTs too), unless the caller asked for one try.
      if (res.status >= 500 && mayRetryServerError) {
        const backoff = Math.min(
          INITIAL_BACKOFF_MS * Math.pow(2, attempt),
          MAX_BACKOFF_MS
        );
        await sleep(backoff + Math.random() * 500);
        continue;
      }

      const detail = errors.map((e) => e.detail || e.title).join("; ") || `HTTP ${res.status}`;

      lastError = new AppStoreConnectError(detail, res.status, errors);
      break;
    }

    throw lastError || new Error("Request failed after retries");
  }

  async get<T>(path: string, params?: Record<string, string | string[] | number | undefined>): Promise<T> {
    return this.request<T>(path, { method: "GET", params });
  }

  async post<T>(path: string, body: unknown, options: RetryOptions = {}): Promise<T> {
    return this.request<T>(path, { method: "POST", body, ...options });
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(path, { method: "PATCH", body });
  }

  async delete(path: string): Promise<void> {
    await this.request(path, { method: "DELETE" });
  }

  // Build query params from ListParams
  buildListParams(params: ListParams): Record<string, string | undefined> {
    const result: Record<string, string | undefined> = {};

    if (params.filter) {
      for (const [key, value] of Object.entries(params.filter)) {
        result[`filter[${key}]`] = Array.isArray(value) ? value.join(",") : value;
      }
    }

    if (params.include) {
      result["include"] = params.include;
    }

    if (params.fields) {
      for (const [key, value] of Object.entries(params.fields)) {
        result[`fields[${key}]`] = value;
      }
    }

    if (params.limit !== undefined) {
      result["limit"] = String(params.limit);
    }

    if (params.sort) {
      result["sort"] = params.sort;
    }

    if (params.cursor) {
      // ASC uses page[after] for cursor pagination
      result["page[after]"] = params.cursor;
    }

    return result;
  }

  async list<T>(path: string, params: ListParams = {}): Promise<JsonApiListResponse<T>> {
    const queryParams = this.buildListParams(params);
    return this.get<JsonApiListResponse<T>>(path, queryParams);
  }

  async *paginate<T>(
    path: string,
    params: ListParams = {},
    options: PaginateOptions = {}
  ): AsyncGenerator<T, void, undefined> {
    let cursor: string | undefined = params.cursor;
    const maxItems = options.maxItems;
    if (maxItems !== undefined && maxItems <= 0) return;
    // Ask for no bigger a page than the cap needs.
    const pageParams: ListParams =
      maxItems !== undefined
        ? { ...params, limit: Math.min(params.limit ?? MAX_PAGE_SIZE, maxItems, MAX_PAGE_SIZE) }
        : params;
    let yielded = 0;

    while (true) {
      const response = await this.list<T>(path, { ...pageParams, cursor });

      for (const item of response.data) {
        yield item;
        yielded++;
        if (maxItems !== undefined && yielded >= maxItems) return;
      }

      // Check for next page
      const nextLink = response.links?.next;
      if (!nextLink) break;

      // Extract cursor from next link
      const nextUrl = new URL(nextLink);
      cursor = nextUrl.searchParams.get("page[after]") || undefined;
      if (!cursor) break;
    }
  }

  async all<T>(path: string, params: ListParams = {}, options: PaginateOptions = {}): Promise<T[]> {
    const results: T[] = [];
    for await (const item of this.paginate<T>(path, params, options)) {
      results.push(item);
    }
    return results;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
