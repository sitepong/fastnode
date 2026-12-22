import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import type { AppAssetLibraryRefDatumAttributes } from "../../src/resources/app-asset-libraries.js";
import {
  readImageSize,
  resolveImageGroups,
  uploadAssetLibrary,
  categoryFor,
  skipFramedOriginals,
} from "../../src/deliver/assets.js";
import { AppAssetLibraryPlacementsResource } from "../../src/resources/app-asset-library-placements.js";
import { AppAssetLibrariesResource } from "../../src/resources/app-asset-libraries.js";
import { ReviewSubmissionItemsResource } from "../../src/resources/review-submission-items.js";
import { createMockHttp } from "../helpers/mock-client.js";

function png(width: number, height: number, colorType = 2): Buffer {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8;
  b[25] = colorType;
  return b;
}

function jpeg(width: number, height: number): Buffer {
  // SOI, an APP0 segment, then SOF0
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(11);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(9, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

const REF: AppAssetLibraryRefDatumAttributes = {
  features: [
    {
      featureId: "APP_STORE_VERSIONS",
      placementPolicies: [
        { placementType: "APP_SCREENSHOT", groupLimits: [{ groupIds: ["IPHONE_69", "IPAD_13", "IPAD_129"], maxCount: 2 }] },
        { placementType: "PRODUCT_PAGE_HEADER_ASSET", groupLimits: [{ groupIds: ["ANY_HEADER"], maxCount: 1 }] },
      ],
    },
  ],
  imageSpecs: [
    {
      specId: "s-iphone",
      dimensions: { minWidth: 1320, maxWidth: 1320, minHeight: 2868, maxHeight: 2868 },
      compatiblePlacementTypes: ["APP_SCREENSHOT"],
      alphaAllowed: false,
    },
    {
      specId: "s-ipad",
      dimensions: { minWidth: 2064, maxWidth: 2064, minHeight: 2752, maxHeight: 2752 },
      compatiblePlacementTypes: ["APP_SCREENSHOT"],
    },
    {
      specId: "s-header",
      dimensions: { minWidth: 3840, maxWidth: 3840, minHeight: 1646, maxHeight: 1646 },
      compatiblePlacementTypes: ["PRODUCT_PAGE_HEADER_ASSET"],
      universalAsset: true,
    },
  ],
  placementTypes: [
    {
      placementTypeId: "APP_SCREENSHOT",
      specMappings: [
        { placementGroupId: "IPHONE_69", specs: ["s-iphone"] },
        { placementGroupId: "IPAD_13", specs: ["s-ipad"] },
        { placementGroupId: "IPAD_129", specs: ["s-ipad"] }, // same size, older device
        { placementGroupId: "WATCH_ULTRA", specs: ["s-iphone"] }, // not allowed for versions
      ],
    },
    {
      placementTypeId: "PRODUCT_PAGE_HEADER_ASSET",
      specMappings: [{ placementGroupId: "ANY_HEADER", specs: ["s-header"] }],
    },
  ],
};

describe("readImageSize", () => {
  it("reads PNG size and alpha", () => {
    expect(readImageSize(png(1320, 2868))).toEqual({ width: 1320, height: 2868, alpha: false });
    expect(readImageSize(png(10, 20, 6))?.alpha).toBe(true);
  });

  it("reads JPEG size from the first SOF marker", () => {
    expect(readImageSize(jpeg(3840, 1646))).toEqual({ width: 3840, height: 1646, alpha: false });
  });

  it("returns null for anything else", () => {
    expect(readImageSize(Buffer.from("not an image"))).toBeNull();
  });
});

describe("resolveImageGroups", () => {
  it("maps an image size to the groups the feature allows", () => {
    expect(resolveImageGroups(REF, "APP_STORE_VERSIONS", "APP_SCREENSHOT", { width: 1320, height: 2868 }).groups).toEqual([
      "IPHONE_69",
    ]);
    expect(resolveImageGroups(REF, "APP_STORE_VERSIONS", "PRODUCT_PAGE_HEADER_ASSET", { width: 3840, height: 1646 }).groups).toEqual([
      "ANY_HEADER",
    ]);
  });

  it("matches nothing for a wrong size", () => {
    expect(resolveImageGroups(REF, "APP_STORE_VERSIONS", "APP_SCREENSHOT", { width: 100, height: 100 }).groups).toEqual([]);
  });
});

describe("categoryFor", () => {
  it("puts headers and search results in CREATIVE_ASSETS", () => {
    expect(categoryFor("APP_SCREENSHOT")).toBe("APP_SCREENSHOTS_AND_PREVIEWS");
    expect(categoryFor("APP_PREVIEW")).toBe("APP_SCREENSHOTS_AND_PREVIEWS");
    expect(categoryFor("PRODUCT_PAGE_HEADER_ASSET")).toBe("CREATIVE_ASSETS");
    expect(categoryFor("APP_STORE_SEARCH_RESULTS_ASSET")).toBe("CREATIVE_ASSETS");
  });
});

describe("uploadAssetLibrary", () => {
  let dir: string;
  const fetchMock = vi.fn();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fastnode-assets-"));
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  function mockClient(existingPlacements: Array<{ id: string }> = []) {
    let n = 0;
    const reserve = vi.fn().mockImplementation(async (p: { fileName: string }) => ({
      id: `asset-${++n}`,
      attributes: {
        state: "AWAITING_UPLOAD",
        uploadOperations: [{ method: "PUT", url: `https://upload.example/${p.fileName}`, offset: 0, length: 33, requestHeaders: [] }],
      },
    }));
    let p = 0;
    const client = {
      appAssetLibraries: {
        getForApp: vi.fn().mockResolvedValue({ id: "lib-1" }),
        refData: vi.fn().mockResolvedValue(REF),
        listImages: vi.fn().mockResolvedValue([]),
        listVideos: vi.fn().mockResolvedValue([]),
      },
      appAssetLibraryImages: {
        create: reserve,
        update: vi.fn().mockResolvedValue({}),
        get: vi.fn().mockResolvedValue({ attributes: { state: "PREPARE_FOR_SUBMISSION" } }),
      },
      appAssetLibraryVideos: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      appAssetLibraryPlacements: {
        listForTarget: vi.fn().mockResolvedValue(existingPlacements),
        create: vi.fn().mockImplementation(async () => ({ id: `pl-${++p}` })),
        delete: vi.fn().mockResolvedValue(undefined),
        order: vi.fn().mockResolvedValue(undefined),
      },
      appStoreVersions: {
        getLocalizations: vi.fn().mockResolvedValue([
          { id: "loc-en", attributes: { locale: "en-US" } },
          { id: "loc-de", attributes: { locale: "de-DE" } },
        ]),
      },
    };
    return client as typeof client & AppStoreConnectClient;
  }

  it("uploads once, places screenshots by size and the header as a creative asset, and orders", async () => {
    for (const locale of ["en-US", "de-DE"]) {
      mkdirSync(join(dir, locale, "screenshots"), { recursive: true });
      mkdirSync(join(dir, locale, "header"), { recursive: true });
    }
    writeFileSync(join(dir, "en-US/screenshots/01-home.png"), png(1320, 2868));
    writeFileSync(join(dir, "en-US/screenshots/02-feed.png"), png(1320, 2868));
    writeFileSync(join(dir, "en-US/screenshots/03-ipad.png"), png(2064, 2752));
    writeFileSync(join(dir, "en-US/screenshots/bad.png"), png(10, 10));
    writeFileSync(join(dir, "en-US/header/hero.png"), png(3840, 1646));
    writeFileSync(join(dir, "de-DE/header/hero.png"), png(3840, 1646));

    const client = mockClient();
    const result = await uploadAssetLibrary({ client, appId: "app-1", versionId: "v-1", assetsPath: dir });

    expect(result.uploaded).toBe(5);
    expect(result.placed).toBe(5);
    expect(result.warnings.some((w) => w.includes("bad.png") && w.includes("10×10"))).toBe(true);

    const categories = client.appAssetLibraryImages.create.mock.calls.map((c) => [c[0].fileName, c[0].category]);
    expect(categories).toContainEqual(["01-home.png", "APP_SCREENSHOTS_AND_PREVIEWS"]);
    expect(categories).toContainEqual(["hero.png", "CREATIVE_ASSETS"]);
    expect(client.appAssetLibraryImages.update).toHaveBeenCalledWith("asset-1", { uploaded: true });
    expect(fetchMock).toHaveBeenCalledTimes(5);

    const placements = client.appAssetLibraryPlacements.create.mock.calls.map((c) => [
      c[0].target.id,
      c[0].placementType,
      c[0].placementGroup,
    ]);
    expect(placements).toContainEqual(["loc-en", "APP_SCREENSHOT", "IPHONE_69"]);
    expect(placements).toContainEqual(["loc-en", "APP_SCREENSHOT", "IPAD_13"]);
    expect(placements).not.toContainEqual(["loc-en", "APP_SCREENSHOT", "IPAD_129"]);
    expect(placements).toContainEqual(["loc-en", "PRODUCT_PAGE_HEADER_ASSET", "ANY_HEADER"]);
    expect(placements).toContainEqual(["loc-de", "PRODUCT_PAGE_HEADER_ASSET", "ANY_HEADER"]);

    // Two iPhone screenshots → one ordering request, in filename order
    expect(client.appAssetLibraryPlacements.order).toHaveBeenCalledTimes(1);
    expect(client.appAssetLibraryPlacements.order.mock.calls[0][0]).toMatchObject({
      placementGroup: "IPHONE_69",
      target: { kind: "appStoreVersionLocalization", id: "loc-en" },
    });
  });

  it("removes existing placements in a slot with overwrite, and enforces Apple's group limit", async () => {
    mkdirSync(join(dir, "en-US/screenshots"), { recursive: true });
    for (const name of ["1.png", "2.png", "3.png"]) writeFileSync(join(dir, "en-US/screenshots", name), png(1320, 2868));
    const client = mockClient([{ id: "old-1" }]);

    const result = await uploadAssetLibrary({ client, appId: "app-1", versionId: "v-1", assetsPath: dir, overwrite: true });

    expect(client.appAssetLibraryPlacements.delete).toHaveBeenCalledWith("old-1");
    expect(result.removed).toBe(1);
    expect(result.placed).toBe(2);
    expect(result.warnings.some((w) => w.includes("Apple allows 2"))).toBe(true);
  });

  it("warns, retries a failed file once, then skips it and goes on (fastlane f07ea36d7)", async () => {
    mkdirSync(join(dir, "en-US/header"), { recursive: true });
    mkdirSync(join(dir, "en-US/screenshots"), { recursive: true });
    writeFileSync(join(dir, "en-US/header/hero.png"), png(3840, 1646));
    writeFileSync(join(dir, "en-US/screenshots/01.png"), png(1320, 2868));
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("hero.png") ? { ok: false, status: 403 } : { ok: true, status: 200 }
    );
    const client = mockClient();

    const result = await uploadAssetLibrary({ client, appId: "app-1", versionId: "v-1", assetsPath: dir });

    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes("hero.png"))).toHaveLength(2);
    expect(result.warnings.some((w) => w.includes("hero.png") && w.includes("HTTP 403") && w.includes("retrying"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("hero.png") && w.includes("skipped"))).toBe(true);
    expect(result.failed).toEqual(["en-US/header/hero.png"]);
    // the other slot still went up
    expect(result.placed).toBe(1);
  });

  it("succeeds when the retry of a failed file works", async () => {
    mkdirSync(join(dir, "en-US/header"), { recursive: true });
    writeFileSync(join(dir, "en-US/header/hero.png"), png(3840, 1646));
    const client = mockClient();
    client.appAssetLibraryPlacements.create
      .mockRejectedValueOnce(new Error("HTTP 500"))
      .mockResolvedValueOnce({ id: "pl-ok" });

    const result = await uploadAssetLibrary({ client, appId: "app-1", versionId: "v-1", assetsPath: dir });

    expect(result.placed).toBe(1);
    expect(result.failed).toEqual([]);
    expect(result.warnings.some((w) => w.includes("retrying"))).toBe(true);
  });

  it("skips only screenshots that have a _framed copy (fastlane ad12792f9)", async () => {
    mkdirSync(join(dir, "en-US/screenshots"), { recursive: true });
    writeFileSync(join(dir, "en-US/screenshots/iPhone-01.png"), png(1320, 2868));
    writeFileSync(join(dir, "en-US/screenshots/iPhone-01_FRAMED.png"), png(1320, 2868));
    writeFileSync(join(dir, "en-US/screenshots/iPad-01.png"), png(2064, 2752));
    const client = mockClient();

    await uploadAssetLibrary({ client, appId: "app-1", versionId: "v-1", assetsPath: dir });

    const names = client.appAssetLibraryImages.create.mock.calls.map((c) => c[0].fileName);
    expect(names.sort()).toEqual(["iPad-01.png", "iPhone-01_FRAMED.png"]);
  });

  it("places on a custom product page's newest editable version, adding missing locales (fastlane 0c07bb5dc)", async () => {
    mkdirSync(join(dir, "fr-FR/header"), { recursive: true });
    writeFileSync(join(dir, "fr-FR/header/hero.png"), png(3840, 1646));
    const client = mockClient();
    const http = {
      get: vi.fn().mockResolvedValue({
        data: { id: "cpp-1", attributes: { name: "Tarot" }, relationships: { app: { data: { type: "apps", id: "app-1" } } } },
      }),
      all: vi.fn().mockImplementation(async (path: string) => {
        if (path.endsWith("/appCustomProductPageVersions")) {
          return [
            { id: "cv-1", attributes: { version: "1", state: "APPROVED" } },
            { id: "cv-2", attributes: { version: "2", state: "PREPARE_FOR_SUBMISSION" } },
            { id: "cv-3", attributes: { version: "3", state: "READY_FOR_REVIEW" } },
          ];
        }
        return http.post.mock.calls.length
          ? [{ id: "cl-fr", attributes: { locale: "fr-FR" } }]
          : [{ id: "cl-en", attributes: { locale: "en-US" } }];
      }),
      post: vi.fn().mockResolvedValue({ data: { id: "cl-fr" } }),
    };
    (client as unknown as { http: typeof http }).http = http;

    const result = await uploadAssetLibrary({
      client,
      appId: "app-1",
      versionId: "",
      assetsPath: dir,
      customProductPageId: "cpp-1",
    });

    expect(client.appAssetLibraries.refData).toHaveBeenCalledWith({ features: ["CUSTOM_PRODUCT_PAGES"] });
    expect(client.appStoreVersions.getLocalizations).not.toHaveBeenCalled();
    expect(result.customProductPageVersionId).toBe("cv-2");
    expect(http.all).toHaveBeenCalledWith("/v1/appCustomProductPageVersions/cv-2/appCustomProductPageLocalizations", { limit: 200 });
    expect(http.post.mock.calls[0][0]).toBe("/v1/appCustomProductPageLocalizations");
    expect(http.post.mock.calls[0][1].data.attributes).toEqual({ locale: "fr-FR" });
    expect(client.appAssetLibraryPlacements.create.mock.calls[0][0].target).toEqual({
      kind: "appCustomProductPageLocalization",
      id: "cl-fr",
    });
  });

  it("refuses a custom product page of another app, or with no editable version", async () => {
    const client = mockClient();
    const http = {
      get: vi.fn().mockResolvedValue({
        data: { id: "cpp-1", attributes: { name: "Tarot" }, relationships: { app: { data: { type: "apps", id: "other" } } } },
      }),
      all: vi.fn().mockResolvedValue([{ id: "cv-1", attributes: { version: "1", state: "APPROVED" } }]),
      post: vi.fn(),
    };
    (client as unknown as { http: typeof http }).http = http;
    const run = () =>
      uploadAssetLibrary({ client, appId: "app-1", versionId: "", assetsPath: dir, customProductPageId: "cpp-1" });

    await expect(run()).rejects.toThrow(/does not belong to app app-1/);
    http.get.mockResolvedValue({
      data: { id: "cpp-1", attributes: { name: "Tarot" }, relationships: { app: { data: { type: "apps", id: "app-1" } } } },
    });
    await expect(run()).rejects.toThrow(/no version in PREPARE_FOR_SUBMISSION or REJECTED/);
  });

  it("reuses an asset already in the library instead of uploading again", async () => {
    mkdirSync(join(dir, "en-US/header"), { recursive: true });
    writeFileSync(join(dir, "en-US/header/hero.png"), png(3840, 1646));
    const client = mockClient();
    client.appAssetLibraries.listImages.mockResolvedValue([
      { id: "existing", attributes: { category: "CREATIVE_ASSETS", state: "APPROVED" } },
    ]);

    const result = await uploadAssetLibrary({ client, appId: "app-1", versionId: "v-1", assetsPath: dir });

    expect(client.appAssetLibraryImages.create).not.toHaveBeenCalled();
    expect(result.reused).toBe(1);
    expect(client.appAssetLibraryPlacements.create.mock.calls[0][0].imageId).toBe("existing");
  });
});

describe("skipFramedOriginals", () => {
  it("skips an original only when its own framed copy exists, by name, any case and extension", () => {
    expect(
      skipFramedOriginals([
        "iPhone 17 Pro Max-01{1320x2868}.png",
        "iPhone 17 Pro Max-01{1320x2868}_framed.png",
        "iPad Pro 13-inch (M5)-01{2064x2752}.png",
        "Watch-01.PNG",
        "a.jpg",
        "A_Framed.png",
      ])
    ).toEqual({
      kept: ["iPhone 17 Pro Max-01{1320x2868}_framed.png", "iPad Pro 13-inch (M5)-01{2064x2752}.png", "Watch-01.PNG", "A_Framed.png"],
      skipped: ["iPhone 17 Pro Max-01{1320x2868}.png", "a.jpg"],
    });
  });

  it("keeps everything without framed files", () => {
    expect(skipFramedOriginals(["a.png", "b.png"]).skipped).toEqual([]);
  });
});

describe("asset library resources", () => {
  it("creates a placement with the image and target relationships Apple documents", async () => {
    const http = createMockHttp();
    http.post.mockResolvedValue({ data: { id: "pl" } });
    await new AppAssetLibraryPlacementsResource(http).create({
      placementType: "APP_SCREENSHOT",
      placementGroup: "IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE",
      imageId: "img-1",
      target: { kind: "appStoreVersionLocalization", id: "loc-1" },
    });
    expect(http.post).toHaveBeenCalledWith("/v1/appAssetLibraryPlacements", {
      data: {
        type: "appAssetLibraryPlacements",
        attributes: { placementType: "APP_SCREENSHOT", placementGroup: "IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE" },
        relationships: {
          image: { data: { type: "appAssetLibraryImages", id: "img-1" } },
          appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: "loc-1" } },
        },
      },
    });
  });

  it("refuses a placement with both or neither media", async () => {
    const placements = new AppAssetLibraryPlacementsResource(createMockHttp());
    const target = { kind: "appStoreVersionLocalization" as const, id: "l" };
    await expect(placements.create({ placementType: "APP_PREVIEW", placementGroup: "G", target })).rejects.toThrow();
    await expect(
      placements.create({ placementType: "APP_PREVIEW", placementGroup: "G", imageId: "a", videoId: "b", target })
    ).rejects.toThrow();
  });

  it("sends ordering requests and refuses them for in-app events", async () => {
    const http = createMockHttp();
    http.post.mockResolvedValue({});
    const placements = new AppAssetLibraryPlacementsResource(http);
    await placements.order({
      placementGroup: "G",
      placementIds: ["a", "b"],
      target: { kind: "appCustomProductPageLocalization", id: "cpp" },
    });
    expect(http.post.mock.calls[0][1].data.relationships).toEqual({
      orderedPlacements: {
        data: [
          { type: "appAssetLibraryPlacements", id: "a" },
          { type: "appAssetLibraryPlacements", id: "b" },
        ],
      },
      appCustomProductPageLocalization: { data: { type: "appCustomProductPageLocalizations", id: "cpp" } },
    });
    await expect(
      placements.order({ placementGroup: "G", placementIds: ["a"], target: { kind: "appEventLocalization", id: "e" } })
    ).rejects.toThrow();
  });

  it("merges ref data pages", async () => {
    const http = createMockHttp();
    http.all.mockResolvedValue([
      { attributes: { imageSpecs: [{ specId: "a" }] } },
      { attributes: { imageSpecs: [{ specId: "b" }], features: [{ featureId: "APP_STORE_VERSIONS" }] } },
    ]);
    const ref = await new AppAssetLibrariesResource(http).refData({ features: ["APP_STORE_VERSIONS"] });
    expect(http.all).toHaveBeenCalledWith("/v1/appAssetLibraryRefData", { filter: { features: ["APP_STORE_VERSIONS"] } });
    expect(ref.imageSpecs?.map((s) => s.specId)).toEqual(["a", "b"]);
    expect(ref.features).toHaveLength(1);
  });

  it("adds asset library images to a review submission", async () => {
    const http = createMockHttp();
    http.post.mockResolvedValue({ data: { id: "item" } });
    await new ReviewSubmissionItemsResource(http).create({ reviewSubmissionId: "rs", appAssetLibraryImageId: "img" });
    expect(http.post.mock.calls[0][1].data.relationships).toEqual({
      reviewSubmission: { data: { type: "reviewSubmissions", id: "rs" } },
      appAssetLibraryImage: { data: { type: "appAssetLibraryImages", id: "img" } },
    });
  });
});
