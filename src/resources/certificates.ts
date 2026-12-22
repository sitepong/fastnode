import type { RequestClient } from "../client/request.js";
import type { JsonApiListResponse, JsonApiResponse, ListParams } from "../client/types.js";
import type { Certificate } from "../types/certificate.js";
import type { CertificateType } from "../types/enums.js";

export class CertificatesResource {
  constructor(private http: RequestClient) {}

  async list(params?: {
    filter?: {
      certificateType?: CertificateType | CertificateType[];
      serialNumber?: string;
      displayName?: string;
      id?: string | string[];
    };
    fields?: string[];
    limit?: number;
    sort?: string;
  }): Promise<Certificate[]> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      limit: params?.limit ?? 200,
      sort: params?.sort,
    };
    if (params?.fields) {
      listParams.fields = { certificates: params.fields.join(",") };
    }
    return this.http.all<Certificate>("/v1/certificates", listParams);
  }

  async get(id: string): Promise<Certificate> {
    const response = await this.http.get<JsonApiResponse<Certificate>>(
      `/v1/certificates/${id}`
    );
    return response.data;
  }

  /**
   * Create a certificate from a CSR. `passTypeId` / `merchantId` are the
   * resource ids (not the `pass.…` / `merchant.…` identifiers) that a
   * PASS_TYPE_ID(_WITH_NFC) or APPLE_PAY(_MERCHANT_IDENTITY) certificate is
   * linked to (fastlane e8f88a605).
   *
   * Sent once: Apple can answer a 5xx after it has made the certificate, and
   * a resend would make a second one (fastlane 6ca648a66).
   */
  async create(params: {
    certificateType: CertificateType;
    csrContent: string;
    passTypeId?: string;
    merchantId?: string;
  }): Promise<Certificate> {
    const data: Record<string, unknown> = {
      type: "certificates",
      attributes: {
        certificateType: params.certificateType,
        csrContent: params.csrContent,
      },
    };
    const relationships: Record<string, unknown> = {};
    if (params.passTypeId) {
      relationships.passTypeId = { data: { type: "passTypeIds", id: params.passTypeId } };
    }
    if (params.merchantId) {
      relationships.merchantId = { data: { type: "merchantIds", id: params.merchantId } };
    }
    if (Object.keys(relationships).length > 0) data.relationships = relationships;

    const response = await this.http.post<JsonApiResponse<Certificate>>(
      "/v1/certificates",
      { data },
      { retry: false }
    );
    return response.data;
  }

  async revoke(id: string): Promise<void> {
    await this.http.delete(`/v1/certificates/${id}`);
  }

  async *paginate(params?: {
    filter?: {
      certificateType?: CertificateType | CertificateType[];
    };
    limit?: number;
  }): AsyncGenerator<Certificate> {
    const listParams: ListParams = {
      filter: params?.filter as Record<string, string | string[]>,
      limit: params?.limit ?? 200,
    };
    yield* this.http.paginate<Certificate>("/v1/certificates", listParams);
  }
}
