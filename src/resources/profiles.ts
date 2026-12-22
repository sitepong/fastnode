import type { RequestClient } from "../client/request.js";
import type { JsonApiResponse, ListParams } from "../client/types.js";
import type { Profile } from "../types/profile.js";
import type { Certificate } from "../types/certificate.js";
import type { Device } from "../types/device.js";
import type { BundleId } from "../types/bundle-id.js";
import type { ProfileType, ProfileState } from "../types/enums.js";

export class ProfilesResource {
  constructor(private http: RequestClient) {}

  async list(params?: {
    filter?: {
      profileType?: ProfileType | ProfileType[];
      profileState?: ProfileState;
      name?: string;
      id?: string | string[];
    };
    include?: string;
    fields?: { profiles?: string[]; certificates?: string[]; devices?: string[]; bundleIds?: string[] };
    limit?: number;
    sort?: string;
  }): Promise<Profile[]> {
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
    return this.http.all<Profile>("/v1/profiles", listParams);
  }

  async get(id: string, params?: { include?: string }): Promise<Profile> {
    const queryParams: Record<string, string | undefined> = {};
    if (params?.include) queryParams["include"] = params.include;
    const response = await this.http.get<JsonApiResponse<Profile>>(
      `/v1/profiles/${id}`,
      queryParams
    );
    return response.data;
  }

  async create(params: {
    name: string;
    profileType: ProfileType;
    bundleIdId: string;
    certificateIds: string[];
    deviceIds?: string[];
  }): Promise<Profile> {
    const relationships: Record<string, unknown> = {
      bundleId: {
        data: { type: "bundleIds", id: params.bundleIdId },
      },
      certificates: {
        data: params.certificateIds.map((id) => ({
          type: "certificates",
          id,
        })),
      },
    };

    if (params.deviceIds && params.deviceIds.length > 0) {
      relationships.devices = {
        data: params.deviceIds.map((id) => ({
          type: "devices",
          id,
        })),
      };
    }

    const response = await this.http.post<JsonApiResponse<Profile>>(
      "/v1/profiles",
      {
        data: {
          type: "profiles",
          attributes: {
            name: params.name,
            profileType: params.profileType,
          },
          relationships,
        },
      },
      // Sent once: a 5xx can follow a profile Apple already made, and a
      // resend then fails on the duplicate name (fastlane 6ca648a66).
      { retry: false }
    );
    return response.data;
  }

  async delete(id: string): Promise<void> {
    await this.http.delete(`/v1/profiles/${id}`);
  }

  async getCertificates(profileId: string): Promise<Certificate[]> {
    return this.http.all<Certificate>(
      `/v1/profiles/${profileId}/certificates`
    );
  }

  async getDevices(profileId: string): Promise<Device[]> {
    return this.http.all<Device>(`/v1/profiles/${profileId}/devices`);
  }

  async getBundleId(profileId: string): Promise<BundleId> {
    const response = await this.http.get<JsonApiResponse<BundleId>>(
      `/v1/profiles/${profileId}/bundleId`
    );
    return response.data;
  }
}
