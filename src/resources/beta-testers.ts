import type { RequestClient } from "../client/request.js";
import type { JsonApiResource, JsonApiResponse, ListParams } from "../client/types.js";

export interface BetaTesterAttributes {
  firstName?: string | null;
  lastName?: string | null;
  email: string;
  inviteType?: "EMAIL" | "PUBLIC_LINK" | null;
  state?: string | null;
}

export type BetaTester = JsonApiResource<"betaTesters", BetaTesterAttributes>;

export class BetaTestersResource {
  constructor(private http: RequestClient) {}

  async list(params?: {
    filter?: {
      email?: string;
      firstName?: string;
      lastName?: string;
      inviteType?: string;
      apps?: string | string[];
      betaGroups?: string | string[];
    };
    include?: string;
    limit?: number;
    sort?: string;
  }): Promise<BetaTester[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      include: params?.include,
      limit: params?.limit ?? 200,
      sort: params?.sort,
    };
    return this.http.all<BetaTester>("/v1/betaTesters", listParams);
  }

  async get(id: string): Promise<BetaTester> {
    const response = await this.http.get<JsonApiResponse<BetaTester>>(
      `/v1/betaTesters/${id}`
    );
    return response.data;
  }

  async create(params: {
    email: string;
    firstName?: string;
    lastName?: string;
    betaGroupIds?: string[];
    appIds?: string[];
  }): Promise<BetaTester> {
    const attributes: BetaTesterAttributes = {
      email: params.email,
      firstName: params.firstName,
      lastName: params.lastName,
    };
    const relationships: Record<string, { data: Array<{ type: string; id: string }> }> = {};
    // Apple rejects creating a tester in more than one group, although its docs
    // show an array (FB25913220): create in the first, add the rest after.
    const [firstGroup, ...otherGroups] = params.betaGroupIds ?? [];
    if (firstGroup) {
      relationships.betaGroups = { data: [{ type: "betaGroups", id: firstGroup }] };
    }
    if (params.appIds?.length) {
      relationships.apps = {
        data: params.appIds.map((id) => ({ type: "apps", id })),
      };
    }
    const response = await this.http.post<JsonApiResponse<BetaTester>>(
      "/v1/betaTesters",
      {
        data: {
          type: "betaTesters",
          attributes,
          ...(Object.keys(relationships).length ? { relationships } : {}),
        },
      }
    );
    if (otherGroups.length) await this.addToBetaGroups(response.data.id, otherGroups);
    return response.data;
  }

  /**
   * Add a tester to beta groups in one request
   * (POST /v1/betaTesters/{id}/relationships/betaGroups). Apple rejects the
   * whole request if it names a group the tester is already in.
   */
  async addToBetaGroups(testerId: string, betaGroupIds: string[]): Promise<void> {
    if (!betaGroupIds.length) return;
    await this.http.post(`/v1/betaTesters/${testerId}/relationships/betaGroups`, {
      data: betaGroupIds.map((id) => ({ type: "betaGroups", id })),
    });
  }

  async delete(id: string): Promise<void> {
    await this.http.delete(`/v1/betaTesters/${id}`);
  }

  async findByEmail(email: string): Promise<BetaTester | null> {
    const results = await this.list({ filter: { email }, limit: 1 });
    return results[0] ?? null;
  }
}
