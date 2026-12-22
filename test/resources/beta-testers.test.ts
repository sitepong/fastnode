import { describe, it, expect, beforeEach } from "vitest";
import { BetaTestersResource } from "../../src/resources/beta-testers.js";
import { createMockHttp } from "../helpers/mock-client.js";

describe("BetaTestersResource (fastlane 510da5c2a)", () => {
  let http: ReturnType<typeof createMockHttp>;
  let testers: BetaTestersResource;

  beforeEach(() => {
    http = createMockHttp();
    testers = new BetaTestersResource(http);
    http.post.mockResolvedValue({ data: { id: "t-1", type: "betaTesters", attributes: { email: "a@b.c" } } });
  });

  it("creates a tester in the first group, then adds the others in one request", async () => {
    await testers.create({ email: "a@b.c", betaGroupIds: ["g1", "g2", "g3"] });

    expect(http.post).toHaveBeenCalledTimes(2);
    const [path, body] = http.post.mock.calls[0];
    expect(path).toBe("/v1/betaTesters");
    expect(body.data.relationships.betaGroups.data).toEqual([{ type: "betaGroups", id: "g1" }]);
    expect(http.post.mock.calls[1]).toEqual([
      "/v1/betaTesters/t-1/relationships/betaGroups",
      { data: [{ type: "betaGroups", id: "g2" }, { type: "betaGroups", id: "g3" }] },
    ]);
  });

  it("makes one request for a single group", async () => {
    await testers.create({ email: "a@b.c", betaGroupIds: ["g1"] });
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it("addToBetaGroups does nothing for an empty list", async () => {
    await testers.addToBetaGroups("t-1", []);
    expect(http.post).not.toHaveBeenCalled();
  });
});

import { BuildsResource } from "../../src/resources/builds.js";

describe("BuildsResource.list maxItems", () => {
  it("passes the cap to the paginator only when given", async () => {
    const http = createMockHttp();
    http.all.mockResolvedValue([]);
    const builds = new BuildsResource(http);
    await builds.list({ filter: { app: "a" }, maxItems: 1 });
    expect(http.all.mock.calls[0][2]).toEqual({ maxItems: 1 });
    await builds.list({ filter: { app: "a" } });
    expect(http.all.mock.calls[1]).toHaveLength(2);
  });
});
