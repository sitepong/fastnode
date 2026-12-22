import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RequestClient, AppStoreConnectError } from "../../src/client/request.js";
import { TokenManager } from "../../src/client/auth.js";

// Mock TokenManager
function createMockTokenManager(): TokenManager {
  return {
    getToken: vi.fn().mockResolvedValue("mock-token"),
    refresh: vi.fn().mockResolvedValue("refreshed-token"),
    invalidate: vi.fn(),
  } as unknown as TokenManager;
}

describe("RequestClient", () => {
  let tokenManager: TokenManager;
  let client: RequestClient;

  beforeEach(() => {
    tokenManager = createMockTokenManager();
    client = new RequestClient(tokenManager);
  });

  describe("buildListParams", () => {
    it("builds filter params", () => {
      const params = client.buildListParams({
        filter: { certificateType: "IOS_DISTRIBUTION", name: "test" },
      });
      expect(params["filter[certificateType]"]).toBe("IOS_DISTRIBUTION");
      expect(params["filter[name]"]).toBe("test");
    });

    it("joins array filter values", () => {
      const params = client.buildListParams({
        filter: { certificateType: ["IOS_DISTRIBUTION", "IOS_DEVELOPMENT"] },
      });
      expect(params["filter[certificateType]"]).toBe("IOS_DISTRIBUTION,IOS_DEVELOPMENT");
    });

    it("builds include param", () => {
      const params = client.buildListParams({ include: "bundleId,certificates" });
      expect(params["include"]).toBe("bundleId,certificates");
    });

    it("builds fields params", () => {
      const params = client.buildListParams({
        fields: { certificates: "name,certificateType", profiles: "name" },
      });
      expect(params["fields[certificates]"]).toBe("name,certificateType");
      expect(params["fields[profiles]"]).toBe("name");
    });

    it("builds limit and sort", () => {
      const params = client.buildListParams({ limit: 50, sort: "-createdDate" });
      expect(params["limit"]).toBe("50");
      expect(params["sort"]).toBe("-createdDate");
    });

    it("builds cursor for pagination", () => {
      const params = client.buildListParams({ cursor: "abc123" });
      expect(params["page[after]"]).toBe("abc123");
    });

    it("omits undefined values", () => {
      const params = client.buildListParams({});
      expect(Object.keys(params)).toHaveLength(0);
    });
  });

  describe("request with mock fetch", () => {
    it("includes Authorization header", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: [] }),
      });
      vi.stubGlobal("fetch", mockFetch);

      await client.get("/v1/apps");

      expect(mockFetch).toHaveBeenCalledOnce();
      const [url, opts] = mockFetch.mock.calls[0];
      expect(url).toBe("https://api.appstoreconnect.apple.com/v1/apps");
      expect(opts.headers.Authorization).toBe("Bearer mock-token");

      vi.unstubAllGlobals();
    });

    it("uses enterprise base URL", async () => {
      const enterpriseClient = new RequestClient(tokenManager, true);
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: [] }),
      });
      vi.stubGlobal("fetch", mockFetch);

      await enterpriseClient.get("/v1/apps");

      const [url] = mockFetch.mock.calls[0];
      expect(url).toBe("https://api.enterprise.developer.apple.com/v1/apps");

      vi.unstubAllGlobals();
    });

    it("returns undefined for 204 No Content", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        status: 204,
      }));

      const result = await client.request("/v1/something", { method: "DELETE" });
      expect(result).toBeUndefined();

      vi.unstubAllGlobals();
    });

    it("throws ProgramLicenseAgreementError on 403 FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED", async () => {
      const { ProgramLicenseAgreementError } = await import(
        "../../src/client/apple-session.js"
      );
      const jsonBody = {
        errors: [
          {
            code: "FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED",
            status: "403",
            title: "Forbidden",
            detail: "You need to accept the updated agreement",
          },
        ],
      };
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          headers: new Headers(),
          json: () => Promise.resolve(jsonBody),
        })
      );

      await expect(client.get("/v1/apps")).rejects.toBeInstanceOf(
        ProgramLicenseAgreementError
      );

      vi.unstubAllGlobals();
    });

    it("retries 502 'Could not process this request' errors", async () => {
      const body = { message: "Could not process this request" };
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 502,
          headers: new Headers(),
          json: () => Promise.resolve(body),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: () => Promise.resolve({ data: [] }),
        });
      vi.stubGlobal("fetch", mockFetch);

      const result = await client.get("/v1/apps");
      expect(result).toEqual({ data: [] });
      expect(mockFetch).toHaveBeenCalledTimes(2);

      vi.unstubAllGlobals();
    });

    it("doubles backoff on consecutive 429 responses", async () => {
      const sleeps: number[] = [];
      const originalSetTimeout = globalThis.setTimeout;
      (globalThis as any).setTimeout = ((fn: () => void, ms: number) => {
        sleeps.push(ms);
        // Execute immediately so the test doesn't wait real seconds.
        return originalSetTimeout(fn, 0);
      }) as typeof setTimeout;

      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          headers: new Headers(),
          json: () => Promise.resolve({}),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          headers: new Headers(),
          json: () => Promise.resolve({}),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: () => Promise.resolve({ data: [] }),
        });
      vi.stubGlobal("fetch", mockFetch);

      try {
        await client.get("/v1/apps");
        expect(sleeps[0]).toBe(1000);
        expect(sleeps[1]).toBe(2000);
      } finally {
        (globalThis as any).setTimeout = originalSetTimeout;
        vi.unstubAllGlobals();
      }
    });
  });

  // ── fastlane 6ca648a66 + 5a3b1a97e: retries and single-try POSTs ─────────
  describe("5xx retries", () => {
    const fail = (status: number) => ({
      ok: false,
      status,
      headers: new Headers(),
      json: () => Promise.resolve({ errors: [{ status: String(status), code: "X", title: "Server", detail: `boom ${status}` }] }),
    });
    const ok = () => ({ ok: true, status: 201, headers: new Headers(), json: () => Promise.resolve({ data: { id: "1" } }) });

    let originalSetTimeout: typeof setTimeout;
    beforeEach(() => {
      originalSetTimeout = globalThis.setTimeout;
      (globalThis as any).setTimeout = ((fn: () => void) => originalSetTimeout(fn, 0)) as typeof setTimeout;
    });
    afterEach(() => {
      (globalThis as any).setTimeout = originalSetTimeout;
      vi.unstubAllGlobals();
    });

    it("retries every 5xx for a POST by default", async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce(fail(500)).mockResolvedValueOnce(fail(504)).mockResolvedValueOnce(ok());
      vi.stubGlobal("fetch", mockFetch);

      const result = await client.post("/v1/things", { data: {} });
      expect(result).toEqual({ data: { id: "1" } });
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it("gives up after the default 6 tries", async () => {
      const mockFetch = vi.fn().mockResolvedValue(fail(503));
      vi.stubGlobal("fetch", mockFetch);

      await expect(client.get("/v1/apps")).rejects.toThrow("boom 503");
      expect(mockFetch).toHaveBeenCalledTimes(6);
    });

    it("retry:false sends a POST once, even for a 502 'Could not process'", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        headers: new Headers(),
        json: () => Promise.resolve({ message: "Could not process this request" }),
      });
      vi.stubGlobal("fetch", mockFetch);

      const err: any = await client.post("/v1/certificates", { data: {} }, { retry: false }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AppStoreConnectError);
      expect(err.status).toBe(502);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("tries:N caps the 5xx attempts", async () => {
      const mockFetch = vi.fn().mockResolvedValue(fail(500));
      vi.stubGlobal("fetch", mockFetch);

      await expect(client.post("/v1/things", {}, { tries: 2 })).rejects.toThrow("boom 500");
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("retry:false still refreshes the token once on a 401 (Apple processed nothing)", async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 401, headers: new Headers(), json: () => Promise.resolve({}) })
        .mockResolvedValueOnce(ok());
      vi.stubGlobal("fetch", mockFetch);

      await client.post("/v1/certificates", {}, { retry: false });
      expect(tokenManager.invalidate).toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  // ── fastlane dfce6e20e: a cap on items, separate from the page size ──────
  describe("all / paginate maxItems", () => {
    const page = (ids: string[], next?: string) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () =>
        Promise.resolve({
          data: ids.map((id) => ({ id })),
          links: next ? { next: `https://api.appstoreconnect.apple.com/v1/builds?page[after]=${next}` } : {},
        }),
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("walks every page without a cap", async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce(page(["1", "2"], "c2")).mockResolvedValueOnce(page(["3"]));
      vi.stubGlobal("fetch", mockFetch);

      const items = await client.all<{ id: string }>("/v1/builds", { limit: 2 });
      expect(items.map((i) => i.id)).toEqual(["1", "2", "3"]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("maxItems:1 stops after one item and asks for a page of one", async () => {
      const mockFetch = vi.fn().mockResolvedValue(page(["1"], "c2"));
      vi.stubGlobal("fetch", mockFetch);

      const items = await client.all<{ id: string }>("/v1/builds", {}, { maxItems: 1 });
      expect(items.map((i) => i.id)).toEqual(["1"]);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(String(mockFetch.mock.calls[0][0])).toContain("limit=1");
    });

    it("maxItems larger than a page reads only the pages it needs", async () => {
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce(page(["1", "2"], "c2"))
        .mockResolvedValueOnce(page(["3", "4"], "c3"))
        .mockResolvedValueOnce(page(["5"]));
      vi.stubGlobal("fetch", mockFetch);

      const items = await client.all<{ id: string }>("/v1/builds", { limit: 2 }, { maxItems: 3 });
      expect(items.map((i) => i.id)).toEqual(["1", "2", "3"]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(String(mockFetch.mock.calls[0][0])).toContain("limit=2");
    });

    it("caps the page size at 200", async () => {
      const mockFetch = vi.fn().mockResolvedValue(page([]));
      vi.stubGlobal("fetch", mockFetch);

      await client.all("/v1/builds", {}, { maxItems: 500 });
      expect(String(mockFetch.mock.calls[0][0])).toContain("limit=200");
    });

    it("maxItems:0 fetches nothing", async () => {
      const mockFetch = vi.fn();
      vi.stubGlobal("fetch", mockFetch);
      expect(await client.all("/v1/builds", {}, { maxItems: 0 })).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
});
