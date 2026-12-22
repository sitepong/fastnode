import type { RequestClient } from "../client/request.js";
import type { JsonApiRelationship, JsonApiResponse, ListParams } from "../client/types.js";

export interface ReviewSubmission {
  id: string;
  type: "reviewSubmissions";
  attributes: {
    state: string;
    submittedDate: string | null;
    platform: string;
  };
  relationships?: Record<string, JsonApiRelationship>;
}

export type ReviewSubmissionState =
  | "READY_FOR_REVIEW"
  | "WAITING_FOR_REVIEW"
  | "IN_REVIEW"
  | "UNRESOLVED_ISSUES"
  | "CANCELING"
  | "COMPLETING"
  | "COMPLETE";

/** States spaceship's get_in_progress_review_submissions filters on. */
export const IN_PROGRESS_REVIEW_SUBMISSION_STATES: ReviewSubmissionState[] = [
  "WAITING_FOR_REVIEW",
  "IN_REVIEW",
  "UNRESOLVED_ISSUES",
];

export interface AppStoreVersionSubmission {
  id: string;
  type: "appStoreVersionSubmissions";
}

export class ReviewSubmissionsResource {
  constructor(private http: RequestClient) {}

  /** GET /v1/reviewSubmissions?filter[app]=… with optional state and platform filters. */
  async listForApp(
    appId: string,
    params?: { states?: ReviewSubmissionState[]; platform?: string; include?: string; limit?: number }
  ): Promise<ReviewSubmission[]> {
    const filter: Record<string, string | string[]> = { app: appId };
    if (params?.states?.length) filter.state = params.states;
    if (params?.platform) filter.platform = params.platform;
    const listParams: ListParams = { filter, include: params?.include, limit: params?.limit ?? 200 };
    return this.http.all<ReviewSubmission>("/v1/reviewSubmissions", listParams);
  }

  /**
   * @deprecated appStoreVersionSubmissions is deprecated by Apple. Use a
   * review submission: createReviewSubmission → reviewSubmissionItems.create
   * → confirmReviewSubmission (deliver's submitForReview does this).
   */
  async submitVersion(versionId: string): Promise<AppStoreVersionSubmission> {
    const response = await this.http.post<
      JsonApiResponse<AppStoreVersionSubmission>
    >("/v1/appStoreVersionSubmissions", {
      data: {
        type: "appStoreVersionSubmissions",
        relationships: {
          appStoreVersion: {
            data: { type: "appStoreVersions", id: versionId },
          },
        },
      },
    });
    return response.data;
  }

  async createReviewSubmission(params: {
    appId: string;
    platform: string;
  }): Promise<ReviewSubmission> {
    const response = await this.http.post<
      JsonApiResponse<ReviewSubmission>
    >("/v1/reviewSubmissions", {
      data: {
        type: "reviewSubmissions",
        attributes: {
          platform: params.platform,
        },
        relationships: {
          app: {
            data: { type: "apps", id: params.appId },
          },
        },
      },
    });
    return response.data;
  }

  async confirmReviewSubmission(submissionId: string): Promise<ReviewSubmission> {
    const response = await this.http.patch<
      JsonApiResponse<ReviewSubmission>
    >(`/v1/reviewSubmissions/${submissionId}`, {
      data: {
        type: "reviewSubmissions",
        id: submissionId,
        attributes: {
          submitted: true,
        },
      },
    });
    return response.data;
  }
}
