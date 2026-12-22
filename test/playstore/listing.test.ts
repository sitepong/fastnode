import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkPlayAccess, getPlayListing, pushPlayListing, uploadPlayImage, promotePlayRelease, listPlayReviews } from "../../src/playstore/index.js";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const auth = {
  packageName: "com.acme.app",
  serviceAccountJson: JSON.stringify({ client_email: "builds@x.iam.gserviceaccount.com", private_key: privateKey }),
};

type Call = { url: string; method: string; body?: unknown };

/** Fake Play: answers by URL suffix; records every call after the token. */
function fakePlay(routes: (c: Call) => { status?: number; body?: unknown } | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
    const c: Call = { url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body };
    calls.push(c);
    const r = routes(c) ?? (c.method === "POST" && url.endsWith("/edits") ? { body: { id: "e1" } } : { status: 204 });
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200 });
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("Play listing", () => {
  it("reads details, listings, graphics and tracks, then throws the edit away", async () => {
    const calls = fakePlay((c) => {
      if (c.url.endsWith("/details")) return { body: { defaultLanguage: "en-US", contactEmail: "a@b.c" } };
      if (c.url.endsWith("/listings")) return { body: { listings: [{ language: "en-US", title: "Acme" }] } };
      if (c.url.endsWith("/tracks")) return { body: { tracks: [{ track: "internal", releases: [{ versionCodes: ["7"], status: "completed" }] }] } };
      if (c.url.endsWith("/phoneScreenshots")) return { body: { images: [{ id: "i1", url: "https://x/1" }] } };
      if (c.url.endsWith("/icon") || c.url.endsWith("/featureGraphic")) return { body: {} };
      return undefined;
    });
    const listing = await getPlayListing(auth);
    // internal testing has no country setting, so it's never asked
    expect(listing.tracks[0].countries).toBeNull();
    expect(calls.some((c) => c.url.includes("countryAvailability"))).toBe(false);
    expect(listing.details.contactEmail).toBe("a@b.c");
    expect(listing.locales[0]).toMatchObject({ language: "en-US", title: "Acme", shortDescription: "" });
    expect(listing.images["en-US"].phoneScreenshots).toEqual([{ id: "i1", url: "https://x/1" }]);
    expect(listing.images["en-US"].icon).toEqual([]);
    expect(listing.tracks[0].track).toBe("internal");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
    expect(calls.some((c) => c.url.includes(":commit"))).toBe(false);
  });

  it("commits a listing push, retrying with changesNotSentForReview for a draft app", async () => {
    const calls = fakePlay((c) => {
      if (c.url.endsWith(":commit")) return { status: 400, body: { error: { message: "Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true." } } };
      return undefined;
    });
    await pushPlayListing(auth, { language: "en-US", title: "Acme", shortDescription: "s", fullDescription: "f", details: { contactEmail: "a@b.c" } });
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toContain("/edits/e1/listings/en-US");
    expect(put.body).toMatchObject({ title: "Acme", shortDescription: "s", fullDescription: "f" });
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toMatch(/\/edits\/e1\/details$/);
    expect(patch.body).toEqual({ contactEmail: "a@b.c" });
    expect(calls.filter((c) => c.url.includes(":commit")).map((c) => c.url.split(":commit")[1])).toEqual(["", "?changesNotSentForReview=true"]);
  });

  it("runs one edit at a time per app, as Play deletes an edit when another opens", async () => {
    // Play's rule: opening an edit deletes the app's open one.
    let n = 0;
    let open = "";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
      const method = init?.method ?? "GET";
      if (method === "POST" && url.endsWith("/edits")) {
        open = `e${++n}`;
        return new Response(JSON.stringify({ id: open }), { status: 200 });
      }
      const id = /\/edits\/(e\d+)/.exec(url)?.[1];
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (id !== open) return new Response(JSON.stringify({ error: { message: "This Edit has been deleted." } }), { status: 400 });
      await new Promise((r) => setTimeout(r, 5));
      if (url.endsWith("/listings")) return new Response(JSON.stringify({ listings: [{ language: "en-US", title: "Acme" }] }), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    }));
    const [a, b] = await Promise.all([getPlayListing(auth), getPlayListing(auth, { images: false, tracks: false })]);
    expect(a.locales[0].title).toBe("Acme");
    expect(b.locales[0].title).toBe("Acme");
  });

  it("reads again when another process took the edit over, but never replays a write", async () => {
    let edits = 0;
    const calls = fakePlay((c) => {
      if (c.method === "POST" && c.url.endsWith("/edits")) return { body: { id: `e${++edits}` } };
      if (c.url.includes("/edits/e1/")) return { status: 400, body: { error: { message: "This Edit has been deleted." } } };
      if (c.url.endsWith("/listings")) return { body: { listings: [{ language: "en-US", title: "Acme" }] } };
      return { body: {} };
    });
    const listing = await getPlayListing(auth, { images: false, tracks: false });
    expect(listing.locales[0].title).toBe("Acme");
    expect(edits).toBe(2);

    edits = 0;
    calls.length = 0;
    await expect(
      pushPlayListing(auth, { language: "en-US", title: "Acme", shortDescription: "s", fullDescription: "f" }),
    ).rejects.toThrow(/Edit has been deleted/);
    expect(edits).toBe(1);
  });

  it("replaces the single feature graphic but adds to phone screenshots", async () => {
    const calls = fakePlay((c) => (c.url.includes("/upload/") ? { body: { image: { id: "n1", url: "u" } } } : undefined));
    await uploadPlayImage(auth, { language: "en-US", imageType: "featureGraphic", png: Buffer.from("x") });
    expect(calls.map((c) => c.method)).toEqual(["POST", "DELETE", "POST", "POST"]);
    expect(calls[2].url).toBe("https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/com.acme.app/edits/e1/listings/en-US/featureGraphic?uploadType=media");

    const calls2 = fakePlay((c) => (c.url.includes("/upload/") ? { body: { image: { id: "n2", url: "u" } } } : undefined));
    const img = await uploadPlayImage(auth, { language: "en-US", imageType: "phoneScreenshots", png: Buffer.from("x") });
    expect(img.id).toBe("n2");
    expect(calls2.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("stages a rollout when the fraction is below 1", async () => {
    const calls = fakePlay(() => undefined);
    await promotePlayRelease(auth, { track: "production", versionCodes: ["12"], userFraction: 0.2 });
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      track: "production",
      releases: [{ versionCodes: ["12"], status: "inProgress", userFraction: 0.2 }],
    });
  });

  it("flattens reviews and their replies", async () => {
    fakePlay(() => ({
      body: {
        reviews: [{
          reviewId: "r1",
          authorName: "Sam",
          comments: [
            { userComment: { text: " Great ", starRating: 5, lastModified: { seconds: "1700000000" } } },
            { developerComment: { text: "Thanks!" } },
          ],
        }],
      },
    }));
    const [r] = await listPlayReviews(auth);
    expect(r).toMatchObject({ reviewId: "r1", authorName: "Sam", text: "Great", starRating: 5, reply: { text: "Thanks!" } });
    expect(r.lastModified).toBe("2023-11-14T22:13:20.000Z");
  });

  it("returns the bundles' hashes from a passing access check", async () => {
    fakePlay((c) => (c.url.endsWith("/bundles") ? { body: { bundles: [{ versionCode: 1, sha256: "ABC" }] } } : undefined));
    expect((await checkPlayAccess(auth)).bundleSha256s).toEqual(["abc"]);
  });
});

describe("Play testers", () => {
  it("reads each track's groups, keeping a track Google refuses as an error", async () => {
    fakePlay((c) => {
      if (c.url.endsWith("/testers/internal")) return { status: 400, body: { error: { message: "Testers are not supported for this track" } } };
      if (c.url.endsWith("/testers/alpha")) return { body: { googleGroups: ["qa@googlegroups.com"] } };
      if (c.url.endsWith("/testers/beta")) return { body: {} };
      return undefined;
    });
    const { getPlayTesters } = await import("../../src/playstore/index.js");
    const t = await getPlayTesters(auth);
    expect(t.find((x) => x.track === "alpha")!.googleGroups).toEqual(["qa@googlegroups.com"]);
    expect(t.find((x) => x.track === "beta")!.googleGroups).toEqual([]);
    expect(t.find((x) => x.track === "internal")!.error).toMatch(/not supported/);
  });

  it("puts the groups on the track and commits", async () => {
    const calls = fakePlay(() => undefined);
    const { setPlayTesters } = await import("../../src/playstore/index.js");
    await setPlayTesters(auth, "alpha", ["qa@googlegroups.com"]);
    expect(calls.find((c) => c.method === "PUT")).toMatchObject({ body: { googleGroups: ["qa@googlegroups.com"] } });
    expect(calls.some((c) => c.url.endsWith(":commit"))).toBe(true);
  });
});

describe("track countries", () => {
  it("reads countries for testing and production tracks, null when Google won't say", async () => {
    fakePlay((c) => {
      if (c.url.endsWith("/tracks")) return { body: { tracks: [{ track: "alpha", releases: [] }, { track: "production", releases: [] }, { track: "beta", releases: [] }] } };
      if (c.url.endsWith("/countryAvailability/alpha")) return { body: { countries: [], restOfWorld: false } };
      if (c.url.endsWith("/countryAvailability/production")) return { body: { countries: [{ countryCode: "US" }], restOfWorld: true } };
      if (c.url.endsWith("/countryAvailability/beta")) return { status: 400, body: { error: { message: "nope" } } };
      if (c.url.endsWith("/details") || c.url.endsWith("/listings")) return { body: {} };
      return undefined;
    });
    const l = await getPlayListing(auth, { images: false });
    expect(l.tracks.find((t) => t.track === "alpha")!.countries).toEqual({ count: 0, restOfWorld: false, syncWithProduction: false });
    expect(l.tracks.find((t) => t.track === "production")!.countries).toEqual({ count: 1, restOfWorld: true, syncWithProduction: false });
    expect(l.tracks.find((t) => t.track === "beta")!.countries).toBeNull();
  });
});

describe("listPlayReleases (fastlane 0d783350c)", () => {
  it("reads a track's release summaries without opening an edit", async () => {
    const calls = fakePlay((c) => {
      if (c.url.endsWith("/tracks/production/releases")) {
        return {
          body: {
            releases: [
              { releaseName: "1.0.0", releaseLifecycleState: "PUBLISHED", track: "production", activeArtifacts: [{ versionCode: "42" }] },
            ],
          },
        };
      }
      return undefined;
    });
    const { listPlayReleases } = await import("../../src/playstore/index.js");
    const r = await listPlayReleases(auth, "production");
    expect(r).toEqual([{ track: "production", releaseName: "1.0.0", releaseLifecycleState: "PUBLISHED", versionCodes: ["42"] }]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.acme.app/tracks/production/releases");
    expect(calls.some((c) => c.url.includes("/edits"))).toBe(false);
  });

  it("returns [] when there are no releases or no releases key", async () => {
    const { listPlayReleases } = await import("../../src/playstore/index.js");
    fakePlay(() => ({ body: { releases: [] } }));
    expect(await listPlayReleases(auth, "internal")).toEqual([]);
    fakePlay(() => ({ body: {} }));
    expect(await listPlayReleases(auth, "internal")).toEqual([]);
  });
});
