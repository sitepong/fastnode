import type { RequestClient } from "../client/request.js";
import type { JsonApiResource, JsonApiResponse, ListParams } from "../client/types.js";
import type { Certificate } from "../types/certificate.js";
import type { CertificateType } from "../types/enums.js";

/** A registered MerchantId (e.g. `merchant.com.example`), as `/v1/merchantIds` returns it. */
export type MerchantId = JsonApiResource<"merchantIds", {
  identifier: string;
  name: string;
}>;

/**
 * `/v1/merchantIds` and its certificates. Port of fastlane's
 * `Spaceship::ConnectAPI::MerchantId` (e8f88a605).
 */
export class MerchantIdsResource {
  constructor(private http: RequestClient) {}

  async list(params?: {
    filter?: { identifier?: string; name?: string; id?: string | string[] };
    limit?: number;
    sort?: string;
  }): Promise<MerchantId[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      limit: params?.limit ?? 200,
      sort: params?.sort,
    };
    return this.http.all<MerchantId>("/v1/merchantIds", listParams);
  }

  async get(id: string): Promise<MerchantId> {
    const response = await this.http.get<JsonApiResponse<MerchantId>>(`/v1/merchantIds/${id}`);
    return response.data;
  }

  /**
   * Find one by its exact identifier. `filter[identifier]` also matches
   * longer identifiers and ignores case, so the result is compared exactly.
   */
  async find(identifier: string): Promise<MerchantId | null> {
    const results = await this.list({ filter: { identifier } });
    return results.find((r) => r.attributes.identifier === identifier) ?? null;
  }

  /** The certificates linked to this MerchantId (`/v1/merchantIds/{id}/certificates`). */
  async getCertificates(
    id: string,
    params?: { filter?: { certificateType?: CertificateType | CertificateType[] }; limit?: number }
  ): Promise<Certificate[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      limit: params?.limit ?? 200,
    };
    return this.http.all<Certificate>(`/v1/merchantIds/${id}/certificates`, listParams);
  }
}
