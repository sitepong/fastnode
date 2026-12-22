import type { RequestClient } from "../client/request.js";
import type { JsonApiListResponse, JsonApiResponse, ListParams } from "../client/types.js";
import type {
  Build,
  BetaBuildLocalization,
  BuildBetaDetail,
  PreReleaseVersion,
} from "../types/build.js";

export class BuildsResource {
  constructor(private http: RequestClient) {}

  async list(params?: {
    filter?: {
      app?: string;
      version?: string;
      processingState?: string;
      "preReleaseVersion.version"?: string;
      expired?: string;
      id?: string | string[];
    };
    include?: string;
    fields?: { builds?: string[] };
    limit?: number;
    sort?: string;
    /** Stop after this many builds instead of walking every page (`limit` is the page size). */
    maxItems?: number;
  }): Promise<Build[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      include: params?.include,
      limit: params?.limit ?? 200,
      sort: params?.sort,
    };
    if (params?.fields) {
      listParams.fields = {};
      for (const [key, value] of Object.entries(params.fields)) {
        if (value) listParams.fields[key] = value.join(",");
      }
    }
    if (params?.maxItems !== undefined) {
      return this.http.all<Build>("/v1/builds", listParams, { maxItems: params.maxItems });
    }
    return this.http.all<Build>("/v1/builds", listParams);
  }

  async get(id: string, params?: { include?: string }): Promise<Build> {
    const queryParams: Record<string, string | undefined> = {};
    if (params?.include) queryParams["include"] = params.include;
    const response = await this.http.get<JsonApiResponse<Build>>(
      `/v1/builds/${id}`,
      queryParams
    );
    return response.data;
  }

  async getBetaDetail(buildId: string): Promise<BuildBetaDetail> {
    const response = await this.http.get<JsonApiResponse<BuildBetaDetail>>(
      `/v1/builds/${buildId}/buildBetaDetail`
    );
    return response.data;
  }

  async getLocalizations(buildId: string): Promise<BetaBuildLocalization[]> {
    return this.http.all<BetaBuildLocalization>(
      `/v1/builds/${buildId}/betaBuildLocalizations`
    );
  }

  async createLocalization(params: {
    buildId: string;
    locale: string;
    whatsNew: string;
  }): Promise<BetaBuildLocalization> {
    const response = await this.http.post<
      JsonApiResponse<BetaBuildLocalization>
    >("/v1/betaBuildLocalizations", {
      data: {
        type: "betaBuildLocalizations",
        attributes: {
          locale: params.locale,
          whatsNew: params.whatsNew,
        },
        relationships: {
          build: {
            data: { type: "builds", id: params.buildId },
          },
        },
      },
    });
    return response.data;
  }

  async updateLocalization(
    localizationId: string,
    params: { whatsNew: string }
  ): Promise<BetaBuildLocalization> {
    const response = await this.http.patch<
      JsonApiResponse<BetaBuildLocalization>
    >(`/v1/betaBuildLocalizations/${localizationId}`, {
      data: {
        type: "betaBuildLocalizations",
        id: localizationId,
        attributes: {
          whatsNew: params.whatsNew,
        },
      },
    });
    return response.data;
  }

  async getPreReleaseVersion(buildId: string): Promise<PreReleaseVersion | null> {
    try {
      const response = await this.http.get<JsonApiResponse<PreReleaseVersion>>(
        `/v1/builds/${buildId}/preReleaseVersion`
      );
      return response.data;
    } catch {
      return null;
    }
  }

  async submitForBetaReview(buildId: string): Promise<void> {
    await this.http.post("/v1/betaAppReviewSubmissions", {
      data: {
        type: "betaAppReviewSubmissions",
        relationships: {
          build: {
            data: { type: "builds", id: buildId },
          },
        },
      },
    });
  }

  async expireBuild(buildId: string): Promise<void> {
    await this.http.patch(`/v1/builds/${buildId}`, {
      data: {
        type: "builds",
        id: buildId,
        attributes: {
          expired: true,
        },
      },
    });
  }
}
