import type { RequestClient } from "../client/request.js";
import type { JsonApiResource, JsonApiResponse, ListParams } from "../client/types.js";
import type { Certificate } from "../types/certificate.js";
import type { CertificateType } from "../types/enums.js";

/** A registered PassTypeId (e.g. `pass.com.example.mypass`), as `/v1/passTypeIds` returns it. */
export type PassTypeId = JsonApiResource<"passTypeIds", {
  identifier: string;
  name: string;
}>;

/**
 * `/v1/passTypeIds` and its certificates. Port of fastlane's
 * `Spaceship::ConnectAPI::PassTypeId` (e8f88a605).
 */
export class PassTypeIdsResource {
  constructor(private http: RequestClient) {}

  async list(params?: {
    filter?: { identifier?: string; name?: string; id?: string | string[] };
    limit?: number;
    sort?: string;
  }): Promise<PassTypeId[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      limit: params?.limit ?? 200,
      sort: params?.sort,
    };
    return this.http.all<PassTypeId>("/v1/passTypeIds", listParams);
  }

  async get(id: string): Promise<PassTypeId> {
    const response = await this.http.get<JsonApiResponse<PassTypeId>>(`/v1/passTypeIds/${id}`);
    return response.data;
  }

  /**
   * Find one by its exact identifier. `filter[identifier]` also matches
   * longer identifiers and ignores case, so the result is compared exactly.
   */
  async find(identifier: string): Promise<PassTypeId | null> {
    const results = await this.list({ filter: { identifier } });
    return results.find((r) => r.attributes.identifier === identifier) ?? null;
  }

  /** The certificates linked to this PassTypeId (`/v1/passTypeIds/{id}/certificates`). */
  async getCertificates(
    id: string,
    params?: { filter?: { certificateType?: CertificateType | CertificateType[] }; limit?: number }
  ): Promise<Certificate[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      limit: params?.limit ?? 200,
    };
    return this.http.all<Certificate>(`/v1/passTypeIds/${id}/certificates`, listParams);
  }
}
