import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadAppPrivacyDetails, usagesConfigFromRemote, validateUsages } from "../../src/privacy/index.js";
import type { AppleSession } from "../../src/client/apple-session.js";

const session = (): AppleSession => ({
  cookies: { myacinfo: "x" }, sessionId: "", scnt: "", serviceKey: "", userEmail: "a@b.c", pendingAgreements: [],
});

type Call = { method: string; url: string; body: any };

const usage = (id: string, category: string | null, purpose: string | null, protection: string) => ({
  id, type: "appDataUsages",
  relationships: {
    category: { data: category ? { type: "appDataUsageCategories", id: category } : null },
    purpose: { data: purpose ? { type: "appDataUsagePurposes", id: purpose } : null },
    dataProtection: { data: { type: "appDataUsageDataProtections", id: protection } },
  },
});

/** A fake iris: the app is visible, has two old answers (or `remote`), and a publish state. */
function fakeIris(calls: Call[], remote: unknown[] = [{ id: "old1" }, { id: "old2" }]) {
  return vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status });
    if (url.includes("/apps/42?")) return json(200, { data: { id: "42" } });
    if (url.includes("/apps/42/dataUsages")) return json(200, { data: remote, links: {} });
    if (method === "DELETE") return json(204, null);
    if (url.endsWith("/appDataUsages") && method === "POST") return json(201, { data: { id: `n${calls.length}` } });
    if (url.includes("/dataUsagePublishState")) return json(200, { data: { id: "ps1", attributes: { published: true } } });
    if (url.includes("/appDataUsagesPublishState/ps1")) return json(200, { data: { id: "ps1" } });
    return json(404, { errors: [{ detail: `unexpected ${method} ${url}` }] });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("uploadAppPrivacyDetails", () => {
  it("replaces every answer, one usage per purpose × protection, then publishes", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls));
    const result = await uploadAppPrivacyDetails({
      session: session(),
      appId: "42",
      usages: [
        { category: "EMAIL_ADDRESS", purposes: ["APP_FUNCTIONALITY"], data_protections: ["DATA_LINKED_TO_YOU"] },
        { category: "CRASH_DATA", purposes: ["APP_FUNCTIONALITY", "ANALYTICS"], data_protections: ["DATA_LINKED_TO_YOU"] },
      ],
    });

    expect(result).toEqual({ deleted: 2, created: 3, published: true });
    const deletes = calls.filter((c) => c.method === "DELETE").map((c) => c.url.split("/").pop());
    expect(deletes).toEqual(["old1", "old2"]);

    const creates = calls.filter((c) => c.method === "POST").map((c) => c.body.data.relationships);
    expect(creates.map((r) => [r.category.data.id, r.purpose.data.id, r.dataProtection.data.id])).toEqual([
      ["EMAIL_ADDRESS", "APP_FUNCTIONALITY", "DATA_LINKED_TO_YOU"],
      ["CRASH_DATA", "APP_FUNCTIONALITY", "DATA_LINKED_TO_YOU"],
      ["CRASH_DATA", "ANALYTICS", "DATA_LINKED_TO_YOU"],
    ]);
    expect(creates[0].app.data).toEqual({ type: "apps", id: "42" });

    const publish = calls.find((c) => c.method === "PATCH");
    expect(publish?.body).toEqual({ data: { type: "appDataUsagesPublishState", id: "ps1", attributes: { published: true } } });
  });

  it("creates a single category-less usage for an app that collects nothing", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls));
    await uploadAppPrivacyDetails({ session: session(), appId: "42", usages: [{ data_protections: ["DATA_NOT_COLLECTED"] }] });
    const creates = calls.filter((c) => c.method === "POST").map((c) => c.body.data.relationships);
    expect(creates).toHaveLength(1);
    expect(creates[0].category).toBeUndefined();
    expect(creates[0].purpose).toBeUndefined();
    expect(creates[0].dataProtection.data.id).toBe("DATA_NOT_COLLECTED");
  });

  it("does not touch App Store Connect when the answers are invalid", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls));
    await expect(uploadAppPrivacyDetails({
      session: session(), appId: "42",
      usages: [{ category: "EMAIL_ADDRESS", purposes: [], data_protections: ["DATA_LINKED_TO_YOU"] }],
    })).rejects.toThrow(/at least one purpose/);
    expect(calls).toHaveLength(0);
  });
});

describe("ADVERTISING_DATA (fastlane bd548d378)", () => {
  const remote = [
    usage("ad1", "ADVERTISING_DATA", "THIRD_PARTY_ADVERTISING", "DATA_USED_TO_TRACK_YOU"),
    usage("ad2", "ADVERTISING_DATA", "THIRD_PARTY_ADVERTISING", "DATA_LINKED_TO_YOU"),
    usage("loc", "PRECISE_LOCATION", "APP_FUNCTIONALITY", "DATA_LINKED_TO_YOU"),
  ];
  const localAd = { category: "ADVERTISING_DATA" as const, purposes: ["THIRD_PARTY_ADVERTISING" as const], data_protections: ["DATA_LINKED_TO_YOU" as const, "DATA_USED_TO_TRACK_YOU" as const] };
  const localLoc = { category: "PRECISE_LOCATION" as const, purposes: ["APP_FUNCTIONALITY" as const], data_protections: ["DATA_LINKED_TO_YOU" as const] };

  it("keeps the remote ADVERTISING_DATA when local has it too, and still replaces the rest", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls, remote));
    const logs: string[] = [];
    const result = await uploadAppPrivacyDetails({ session: session(), appId: "42", usages: [localAd, localLoc], onLog: (m) => logs.push(m) });

    const deletes = calls.filter((c) => c.method === "DELETE").map((c) => c.url.split("/").pop());
    expect(deletes).toEqual(["loc"]);
    const created = calls.filter((c) => c.method === "POST").map((c) => c.body.data.relationships.category.data.id);
    expect(created).toEqual(["PRECISE_LOCATION"]);
    expect(result).toEqual({ deleted: 1, created: 1, published: true, keptAdvertisingData: true });
    expect(logs.join("\n")).not.toMatch(/differ/);
  });

  it("warns, keeps the remote one and does not create the local one when they differ", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls, remote));
    const logs: string[] = [];
    const changed = { ...localAd, purposes: ["THIRD_PARTY_ADVERTISING" as const, "ANALYTICS" as const] };
    const result = await uploadAppPrivacyDetails({ session: session(), appId: "42", usages: [changed, localLoc], onLog: (m) => logs.push(m) });
    expect(result.keptAdvertisingData).toBe("differs");
    expect(calls.filter((c) => c.method === "POST").every((c) => c.body.data.relationships.category.data.id !== "ADVERTISING_DATA")).toBe(true);
    expect(logs.join("\n")).toMatch(/ADVERTISING_DATA answers differ/);
  });

  it("deletes the remote ADVERTISING_DATA (with a warning) when local no longer has it", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls, remote));
    const logs: string[] = [];
    const result = await uploadAppPrivacyDetails({ session: session(), appId: "42", usages: [localLoc], onLog: (m) => logs.push(m) });
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url.split("/").pop())).toEqual(["ad1", "ad2", "loc"]);
    expect(result.keptAdvertisingData).toBeUndefined();
    expect(logs.join("\n")).toMatch(/NSUserTrackingUsageDescription/);
  });

  it("creates ADVERTISING_DATA normally when App Store Connect has none", async () => {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", fakeIris(calls, [remote[2]]));
    await uploadAppPrivacyDetails({ session: session(), appId: "42", usages: [localAd] });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("groups remote usages per category like fastlane's helper", () => {
    expect(usagesConfigFromRemote([
      { id: "1", category: "ADVERTISING_DATA", purpose: "THIRD_PARTY_ADVERTISING", dataProtection: "DATA_USED_TO_TRACK_YOU" },
      { id: "2", category: "ADVERTISING_DATA", purpose: "THIRD_PARTY_ADVERTISING", dataProtection: "DATA_LINKED_TO_YOU" },
    ])).toEqual([{ category: "ADVERTISING_DATA", purposes: ["THIRD_PARTY_ADVERTISING"], data_protections: ["DATA_LINKED_TO_YOU", "DATA_USED_TO_TRACK_YOU"] }]);
    expect(usagesConfigFromRemote([{ id: "1", category: null, purpose: null, dataProtection: "DATA_NOT_COLLECTED" }]))
      .toEqual([{ data_protections: ["DATA_NOT_COLLECTED"] }]);
  });
});

describe("validateUsages", () => {
  it("refuses a category App Store Connect does not have, naming the real ones", () => {
    expect(() => validateUsages([
      { category: "OTHER_DATA_TYPES" as never, purposes: ["APP_FUNCTIONALITY"], data_protections: ["DATA_LINKED_TO_YOU"] },
    ])).toThrow(/"OTHER_DATA_TYPES" is not an App Store Connect data category.*OTHER_DATA/);
  });
  it("refuses collecting nothing alongside something", () => {
    expect(() => validateUsages([
      { data_protections: ["DATA_NOT_COLLECTED"] },
      { category: "NAME", purposes: ["APP_FUNCTIONALITY"], data_protections: ["DATA_LINKED_TO_YOU"] },
    ])).toThrow(/only entry/);
  });
  it("refuses linked and not linked together", () => {
    expect(() => validateUsages([
      { category: "NAME", purposes: ["APP_FUNCTIONALITY"], data_protections: ["DATA_LINKED_TO_YOU", "DATA_NOT_LINKED_TO_YOU"] },
    ])).toThrow(/both linked/);
  });
});
