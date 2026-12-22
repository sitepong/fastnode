import { describe, it, expect, beforeEach } from "vitest";
import { ProfilesResource } from "../../src/resources/profiles.js";
import { createMockHttp } from "../helpers/mock-client.js";
import type { Profile } from "../../src/types/profile.js";
import type { Certificate } from "../../src/types/certificate.js";
import type { Device } from "../../src/types/device.js";
import type { BundleId } from "../../src/types/bundle-id.js";

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "PROF_001",
    type: "profiles",
    attributes: {
      name: "iOS Distribution Profile",
      platform: "IOS",
      profileContent: "base64content==",
      uuid: "12345678-1234-1234-1234-123456789012",
      createdDate: "2025-01-01T00:00:00.000+00:00",
      profileState: "ACTIVE",
      profileType: "IOS_APP_STORE",
      expirationDate: "2026-01-01T00:00:00.000+00:00",
    },
    ...overrides,
  };
}

describe("ProfilesResource", () => {
  let http: ReturnType<typeof createMockHttp>;
  let profiles: ProfilesResource;

  beforeEach(() => {
    http = createMockHttp();
    profiles = new ProfilesResource(http);
  });

  describe("list", () => {
    it("calls http.all with correct path and default limit", async () => {
      const profile = makeProfile();
      http.all.mockResolvedValue([profile]);

      const result = await profiles.list();

      expect(http.all).toHaveBeenCalledWith("/v1/profiles", {
        filter: undefined,
        include: undefined,
        limit: 200,
        sort: undefined,
      });
      expect(result).toEqual([profile]);
    });

    it("passes filter, include, sort params", async () => {
      http.all.mockResolvedValue([]);

      await profiles.list({
        filter: { profileType: "IOS_APP_STORE", name: "MyProfile" },
        include: "certificates,devices",
        sort: "name",
      });

      expect(http.all).toHaveBeenCalledWith("/v1/profiles", {
        filter: { profileType: "IOS_APP_STORE", name: "MyProfile" },
        include: "certificates,devices",
        limit: 200,
        sort: "name",
      });
    });

    it("passes fields as joined strings per resource type", async () => {
      http.all.mockResolvedValue([]);

      await profiles.list({
        fields: {
          profiles: ["name", "profileType"],
          certificates: ["name"],
        },
      });

      expect(http.all).toHaveBeenCalledWith("/v1/profiles", {
        filter: undefined,
        include: undefined,
        fields: { profiles: "name,profileType", certificates: "name" },
        limit: 200,
        sort: undefined,
      });
    });

    it("passes custom limit", async () => {
      http.all.mockResolvedValue([]);

      await profiles.list({ limit: 10 });

      expect(http.all).toHaveBeenCalledWith("/v1/profiles", {
        filter: undefined,
        include: undefined,
        limit: 10,
        sort: undefined,
      });
    });

    it("returns empty array when no profiles exist", async () => {
      http.all.mockResolvedValue([]);
      const result = await profiles.list();
      expect(result).toEqual([]);
    });
  });

  describe("get", () => {
    it("calls http.get and unwraps data", async () => {
      const profile = makeProfile({ id: "PROF_123" });
      http.get.mockResolvedValue({ data: profile });

      const result = await profiles.get("PROF_123");

      expect(http.get).toHaveBeenCalledWith("/v1/profiles/PROF_123", {});
      expect(result).toEqual(profile);
    });

    it("passes include param", async () => {
      const profile = makeProfile({ id: "PROF_123" });
      http.get.mockResolvedValue({ data: profile });

      await profiles.get("PROF_123", { include: "certificates" });

      expect(http.get).toHaveBeenCalledWith("/v1/profiles/PROF_123", {
        include: "certificates",
      });
    });
  });

  describe("create", () => {
    it("sends correct JSON:API envelope with relationships", async () => {
      const profile = makeProfile();
      http.post.mockResolvedValue({ data: profile });

      const result = await profiles.create({
        name: "My Profile",
        profileType: "IOS_APP_STORE",
        bundleIdId: "BUNDLE_001",
        certificateIds: ["CERT_001", "CERT_002"],
      });

      expect(http.post).toHaveBeenCalledWith("/v1/profiles", {
        data: {
          type: "profiles",
          attributes: {
            name: "My Profile",
            profileType: "IOS_APP_STORE",
          },
          relationships: {
            bundleId: {
              data: { type: "bundleIds", id: "BUNDLE_001" },
            },
            certificates: {
              data: [
                { type: "certificates", id: "CERT_001" },
                { type: "certificates", id: "CERT_002" },
              ],
            },
          },
        },
      // Sent once: a 5xx may follow a profile Apple already made.
      }, { retry: false });
      expect(result).toEqual(profile);
    });

    it("includes device relationships when deviceIds are provided", async () => {
      const profile = makeProfile();
      http.post.mockResolvedValue({ data: profile });

      await profiles.create({
        name: "Dev Profile",
        profileType: "IOS_APP_DEVELOPMENT",
        bundleIdId: "BUNDLE_001",
        certificateIds: ["CERT_001"],
        deviceIds: ["DEV_001", "DEV_002"],
      });

      const body = http.post.mock.calls[0][1];
      expect(body.data.relationships.devices).toEqual({
        data: [
          { type: "devices", id: "DEV_001" },
          { type: "devices", id: "DEV_002" },
        ],
      });
    });

    it("omits devices relationship when deviceIds is empty", async () => {
      const profile = makeProfile();
      http.post.mockResolvedValue({ data: profile });

      await profiles.create({
        name: "Store Profile",
        profileType: "IOS_APP_STORE",
        bundleIdId: "BUNDLE_001",
        certificateIds: ["CERT_001"],
        deviceIds: [],
      });

      const body = http.post.mock.calls[0][1];
      expect(body.data.relationships.devices).toBeUndefined();
    });

    it("omits devices relationship when deviceIds is not provided", async () => {
      const profile = makeProfile();
      http.post.mockResolvedValue({ data: profile });

      await profiles.create({
        name: "Store Profile",
        profileType: "IOS_APP_STORE",
        bundleIdId: "BUNDLE_001",
        certificateIds: ["CERT_001"],
      });

      const body = http.post.mock.calls[0][1];
      expect(body.data.relationships.devices).toBeUndefined();
    });
  });

  describe("delete", () => {
    it("calls http.delete with correct path", async () => {
      http.delete.mockResolvedValue(undefined);

      await profiles.delete("PROF_123");

      expect(http.delete).toHaveBeenCalledWith("/v1/profiles/PROF_123");
    });
  });

  describe("getCertificates", () => {
    it("calls http.all for profile certificates", async () => {
      const cert: Certificate = {
        id: "CERT_001",
        type: "certificates",
        attributes: {
          certificateContent: "base64==",
          displayName: "iOS Dist",
          expirationDate: "2027-01-01T00:00:00.000+00:00",
          name: "iOS Dist",
          platform: "IOS",
          serialNumber: "ABC123",
          certificateType: "IOS_DISTRIBUTION",
          requesterEmail: null,
          requesterFirstName: null,
          requesterLastName: null,
        },
      };
      http.all.mockResolvedValue([cert]);

      const result = await profiles.getCertificates("PROF_123");

      expect(http.all).toHaveBeenCalledWith("/v1/profiles/PROF_123/certificates");
      expect(result).toEqual([cert]);
    });

    it("returns empty array when profile has no certificates", async () => {
      http.all.mockResolvedValue([]);
      const result = await profiles.getCertificates("PROF_123");
      expect(result).toEqual([]);
    });
  });

  describe("getDevices", () => {
    it("calls http.all for profile devices", async () => {
      const device: Device = {
        id: "DEV_001",
        type: "devices",
        attributes: {
          deviceClass: "IPHONE",
          model: "iPhone 15 Pro",
          name: "Test iPhone",
          platform: "IOS",
          status: "ENABLED",
          udid: "00001111-000A1234A12345AA",
          addedDate: "2025-01-01T00:00:00.000+00:00",
        },
      };
      http.all.mockResolvedValue([device]);

      const result = await profiles.getDevices("PROF_123");

      expect(http.all).toHaveBeenCalledWith("/v1/profiles/PROF_123/devices");
      expect(result).toEqual([device]);
    });
  });

  describe("getBundleId", () => {
    it("calls http.get and unwraps bundleId data", async () => {
      const bundleId: BundleId = {
        id: "BUNDLE_001",
        type: "bundleIds",
        attributes: {
          identifier: "com.example.app",
          name: "Example App",
          seedId: "TEAM123",
          platform: "IOS",
        },
      };
      http.get.mockResolvedValue({ data: bundleId });

      const result = await profiles.getBundleId("PROF_123");

      expect(http.get).toHaveBeenCalledWith("/v1/profiles/PROF_123/bundleId");
      expect(result).toEqual(bundleId);
    });
  });
});
