import { describe, it, expect, beforeEach } from "vitest";
import {
  ReviewSubmissionsResource,
  IN_PROGRESS_REVIEW_SUBMISSION_STATES,
} from "../../src/resources/review-submissions.js";
import { AgeRatingDeclarationsResource } from "../../src/resources/age-rating-declarations.js";
import { createMockHttp } from "../helpers/mock-client.js";

describe("ReviewSubmissionsResource.listForApp", () => {
  let http: ReturnType<typeof createMockHttp>;
  beforeEach(() => {
    http = createMockHttp();
    http.all.mockResolvedValue([]);
  });

  it("filters by app, state and platform like spaceship", async () => {
    await new ReviewSubmissionsResource(http).listForApp("app-1", {
      states: IN_PROGRESS_REVIEW_SUBMISSION_STATES,
      platform: "IOS",
    });
    expect(http.all).toHaveBeenCalledWith("/v1/reviewSubmissions", {
      filter: { app: "app-1", state: ["WAITING_FOR_REVIEW", "IN_REVIEW", "UNRESOLVED_ISSUES"], platform: "IOS" },
      include: undefined,
      limit: 200,
    });
  });
});

describe("AgeRatingDeclarationsResource (fastlane fee990660, cab05a5a3)", () => {
  it("sends Apple's current boolean questions", async () => {
    const http = createMockHttp();
    http.patch.mockResolvedValue({ data: { id: "ar-1" } });
    const attrs = {
      socialMedia: true,
      socialMediaAgeRestricted: false,
      lootBox: false,
      messagingAndChat: true,
      parentalControls: false,
      sharedLocation: false,
      datingAndRelationships: false,
      advertising: true,
      ageAssurance: false,
      healthOrWellnessTopics: false,
      userGeneratedContent: true,
      gambling: false,
      ageRatingOverrideV2: "NONE",
    };
    await new AgeRatingDeclarationsResource(http).update("ar-1", attrs);
    expect(http.patch).toHaveBeenCalledWith("/v1/ageRatingDeclarations/ar-1", {
      data: { type: "ageRatingDeclarations", id: "ar-1", attributes: attrs },
    });
  });
});
