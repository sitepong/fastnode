import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// git actions call promisify(execFile); make that the mock itself.
const execMock = vi.fn();
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: (...a: unknown[]) => execMock(...a),
}));
vi.mock("node:util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:util")>()),
  promisify: (fn: unknown) => fn,
}));

import { getAction } from "../../src/actions/index.js";
import { CI_ENV_VARS } from "../../src/actions/built-in/utilities.js";
import { buildAgeRatingAttributes } from "../../src/actions/built-in/distribution.js";
import "../../src/actions/built-in/git.js";
import "../../src/actions/built-in/notifications.js";
import { LaneContext } from "../../src/lane/context.js";

const ctx = () => new LaneContext("ios", "test");
const CI_BRANCH_VARS = [
  "GIT_BRANCH", "BRANCH_NAME", "TRAVIS_BRANCH", "BITRISE_GIT_BRANCH", "CI_BUILD_REF_NAME",
  "CI_COMMIT_REF_NAME", "WERCKER_GIT_BRANCH", "BUILDKITE_BRANCH", "APPCENTER_BRANCH",
  "CIRCLE_BRANCH", "GITHUB_HEAD_REF", "GITHUB_REF_NAME",
];

function withEnv(names: readonly string[]) {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => { for (const n of names) { saved[n] = process.env[n]; delete process.env[n]; } });
  afterEach(() => { for (const n of names) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; } });
}

describe("push_to_git_remote (fastlane 2dfd440ab)", () => {
  withEnv(CI_BRANCH_VARS);
  const push = (params: Record<string, unknown> = {}) => getAction("push_to_git_remote")!.run(params, ctx());
  const head = (name: string) => execMock.mockImplementation(async (_cmd: string, args: string[]) =>
    args?.[0] === "rev-parse" ? { stdout: `${name}\n`, stderr: "" } : { stdout: "", stderr: "" });
  const pushArgs = () => execMock.mock.calls.find((c) => (c[1] as string[] | undefined)?.[0] === "push")![1];

  beforeEach(() => execMock.mockReset());

  it("pushes the current branch to the same name", async () => {
    head("feature/x");
    await push();
    expect(pushArgs()).toEqual(["push", "origin", "feature/x:feature/x"]);
  });

  it("on a detached HEAD pushes HEAD to the branch CI names", async () => {
    head("HEAD");
    process.env.GITHUB_REF_NAME = "main";
    await push();
    expect(pushArgs()).toEqual(["push", "origin", "HEAD:main"]);
  });

  it("strips a leading <remote>/ from CI's branch name", async () => {
    head("HEAD");
    process.env.GIT_BRANCH = "origin/release";
    await push();
    expect(pushArgs()).toEqual(["push", "origin", "HEAD:release"]);
  });

  it("on a detached HEAD with no CI branch fails clearly and pushes nothing", async () => {
    head("HEAD");
    await expect(push()).rejects.toThrow(/HEAD is detached .* pass remote_branch/);
    expect(execMock.mock.calls.some((c) => (c[1] as string[] | undefined)?.[0] === "push")).toBe(false);
  });

  it("on a detached HEAD with remote_branch pushes HEAD there", async () => {
    head("HEAD");
    await push({ remote_branch: "deploy" });
    expect(pushArgs()).toEqual(["push", "origin", "HEAD:deploy"]);
  });

  it("honours local_branch, remote and flags", async () => {
    head("HEAD");
    await push({ local_branch: "dev", remote_branch: "main", remote: "upstream", force: true, tags: true });
    expect(pushArgs()).toEqual(["push", "upstream", "dev:main", "--tags", "-f"]);
  });
});

describe("is_ci (fastlane a5818f305)", () => {
  withEnv(CI_ENV_VARS);
  const isCi = () => getAction("is_ci")!.run({}, ctx());

  it("is false with no CI variables", async () => {
    expect(await isCi()).toBe(false);
  });
  it.each(["false", "0", "FALSE", "off", "No"])("CI=%s is not CI", async (v) => {
    process.env.CI = v;
    expect(await isCi()).toBe(false);
  });
  it.each(["true", "1", "yes"])("CI=%s is CI", async (v) => {
    process.env.CI = v;
    expect(await isCi()).toBe(true);
  });
  it("detects other services, and ignores them when set to false", async () => {
    process.env.CIRCLECI = "true";
    expect(await isCi()).toBe(true);
    process.env.CIRCLECI = "false";
    expect(await isCi()).toBe(false);
  });
});

describe("slack thread_ts (fastlane 5e344a758)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const send = async (params: Record<string, unknown>) => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await getAction("slack")!.run({ slack_url: "https://hooks.example.test/x", message: "hi", ...params }, ctx());
    return JSON.parse(String((fetchMock.mock.calls[0] as any)[1].body));
  };

  it("sends thread_ts as a string", async () => {
    expect((await send({ thread_ts: 1700000000.123 })).thread_ts).toBe("1700000000.123");
    expect((await send({ thread_ts: "1700000000.000100" })).thread_ts).toBe("1700000000.000100");
  });
  it("leaves it out when absent or empty", async () => {
    expect(await send({})).not.toHaveProperty("thread_ts");
    expect(await send({ thread_ts: "" })).not.toHaveProperty("thread_ts");
  });
});

describe("update_app_age_rating (fastlane 3f73c2197)", () => {
  it("maps legacy ITC keys and 0/1/2 values to App Store Connect attributes", () => {
    const { attributes } = buildAgeRatingAttributes({
      CARTOON_FANTASY_VIOLENCE: 1,
      "MZGenre.HORROR": 2,
      UNRESTRICTED_WEB_ACCESS: 0,
      ALCOHOL_TOBACCO_DRUGS: 0,
      socialMedia: true,
      violenceRealistic: "NONE",
    });
    expect(attributes).toEqual({
      violenceCartoonOrFantasy: "INFREQUENT_OR_MILD",
      horrorOrFearThemes: "FREQUENT_OR_INTENSE",
      unrestrictedWebAccess: false,
      alcoholTobaccoOrDrugUseOrReferences: "NONE",
      socialMedia: true,
      violenceRealistic: "NONE",
    });
  });

  it("splits deprecated gamblingAndContests into gambling and contests", () => {
    const { attributes, messages } = buildAgeRatingAttributes({ GAMBLING_CONTESTS: 0 });
    expect(attributes).toEqual({ gambling: false, contests: "NONE" });
    expect(messages[0]).toMatch(/deprecated/);
  });

  it("updates only the editable app info's age rating declaration", async () => {
    const client = {
      apps: { findByBundleId: vi.fn(async () => ({ id: "app1" })) },
      appInfos: {
        listForApp: vi.fn(async () => [
          { id: "live", attributes: { state: "READY_FOR_DISTRIBUTION" } },
          { id: "edit", attributes: { state: "PREPARE_FOR_SUBMISSION" } },
        ]),
        get: vi.fn(async (id: string) => ({ id, relationships: { ageRatingDeclaration: { data: { type: "ageRatingDeclarations", id: `ard-${id}` } } } })),
      },
      ageRatingDeclarations: { update: vi.fn(async () => ({})) },
    };
    await import("../../src/actions/built-in/distribution.js");
    const ok = await getAction("update_app_age_rating")!.run(
      { client, app_identifier: "com.example", age_rating_config: { HORROR: 1, lootBox: true } },
      ctx(),
    );
    expect(ok).toBe(true);
    expect(client.appInfos.get).toHaveBeenCalledWith("edit", { include: "ageRatingDeclaration" });
    expect(client.ageRatingDeclarations.update).toHaveBeenCalledWith("ard-edit", { horrorOrFearThemes: "INFREQUENT_OR_MILD", lootBox: true });
  });

  it("fails when no app info is editable", async () => {
    const client = {
      apps: { findByBundleId: vi.fn(async () => ({ id: "app1" })) },
      appInfos: { listForApp: vi.fn(async () => [{ id: "live", attributes: { state: "READY_FOR_DISTRIBUTION" } }]) },
    };
    await expect(getAction("update_app_age_rating")!.run(
      { client, app_identifier: "com.example", age_rating_config: {} }, ctx(),
    )).rejects.toThrow(/editable state/);
  });
});
