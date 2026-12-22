import { describe, it, expect, beforeEach } from "vitest";
import { CertificatesResource } from "../../src/resources/certificates.js";
import { createMockHttp } from "../helpers/mock-client.js";
import type { Certificate } from "../../src/types/certificate.js";

function makeCert(overrides: Partial<Certificate> = {}): Certificate {
  return {
    id: "CERT_001",
    type: "certificates",
    attributes: {
      certificateContent: "base64content==",
      displayName: "iOS Distribution",
      expirationDate: "2027-01-01T00:00:00.000+00:00",
      name: "iOS Distribution",
      platform: "IOS",
      serialNumber: "ABCDEF123456",
      certificateType: "IOS_DISTRIBUTION",
      requesterEmail: "dev@example.com",
      requesterFirstName: "John",
      requesterLastName: "Doe",
    },
    ...overrides,
  };
}

describe("CertificatesResource", () => {
  let http: ReturnType<typeof createMockHttp>;
  let certs: CertificatesResource;

  beforeEach(() => {
    http = createMockHttp();
    certs = new CertificatesResource(http);
  });

  describe("list", () => {
    it("calls http.all with correct path and default limit", async () => {
      const cert = makeCert();
      http.all.mockResolvedValue([cert]);

      const result = await certs.list();

      expect(http.all).toHaveBeenCalledWith("/v1/certificates", {
        filter: undefined,
        limit: 200,
        sort: undefined,
      });
      expect(result).toEqual([cert]);
    });

    it("passes filter params", async () => {
      http.all.mockResolvedValue([]);

      await certs.list({
        filter: { certificateType: "IOS_DISTRIBUTION", serialNumber: "ABC" },
      });

      expect(http.all).toHaveBeenCalledWith("/v1/certificates", {
        filter: { certificateType: "IOS_DISTRIBUTION", serialNumber: "ABC" },
        limit: 200,
        sort: undefined,
      });
    });

    it("passes array certificate type filter", async () => {
      http.all.mockResolvedValue([]);

      await certs.list({
        filter: { certificateType: ["IOS_DISTRIBUTION", "IOS_DEVELOPMENT"] },
      });

      expect(http.all).toHaveBeenCalledWith("/v1/certificates", {
        filter: { certificateType: ["IOS_DISTRIBUTION", "IOS_DEVELOPMENT"] },
        limit: 200,
        sort: undefined,
      });
    });

    it("passes fields as joined string", async () => {
      http.all.mockResolvedValue([]);

      await certs.list({
        fields: ["name", "certificateType"],
      });

      expect(http.all).toHaveBeenCalledWith("/v1/certificates", {
        filter: undefined,
        fields: { certificates: "name,certificateType" },
        limit: 200,
        sort: undefined,
      });
    });

    it("passes custom limit and sort", async () => {
      http.all.mockResolvedValue([]);

      await certs.list({ limit: 10, sort: "-name" });

      expect(http.all).toHaveBeenCalledWith("/v1/certificates", {
        filter: undefined,
        limit: 10,
        sort: "-name",
      });
    });

    it("returns empty array when no certificates exist", async () => {
      http.all.mockResolvedValue([]);

      const result = await certs.list();

      expect(result).toEqual([]);
    });
  });

  describe("get", () => {
    it("calls http.get with correct path and unwraps data", async () => {
      const cert = makeCert({ id: "CERT_123" });
      http.get.mockResolvedValue({ data: cert });

      const result = await certs.get("CERT_123");

      expect(http.get).toHaveBeenCalledWith("/v1/certificates/CERT_123");
      expect(result).toEqual(cert);
    });
  });

  describe("create", () => {
    it("sends correct JSON:API envelope and unwraps response", async () => {
      const cert = makeCert();
      http.post.mockResolvedValue({ data: cert });

      const result = await certs.create({
        certificateType: "IOS_DISTRIBUTION",
        csrContent: "-----BEGIN CERTIFICATE REQUEST-----\nMIIC...\n-----END CERTIFICATE REQUEST-----",
      });

      expect(http.post).toHaveBeenCalledWith("/v1/certificates", {
        data: {
          type: "certificates",
          attributes: {
            certificateType: "IOS_DISTRIBUTION",
            csrContent: "-----BEGIN CERTIFICATE REQUEST-----\nMIIC...\n-----END CERTIFICATE REQUEST-----",
          },
        },
      // Sent once: a 5xx may follow a certificate Apple already made.
      }, { retry: false });
      expect(result).toEqual(cert);
    });

    it("links a pass type ID certificate", async () => {
      http.post.mockResolvedValue({ data: makeCert() });

      await certs.create({ certificateType: "PASS_TYPE_ID", csrContent: "CSR", passTypeId: "PT1" });

      expect(http.post.mock.calls[0][1].data.relationships).toEqual({
        passTypeId: { data: { type: "passTypeIds", id: "PT1" } },
      });
    });

    it("links an Apple Pay certificate to its merchant ID", async () => {
      http.post.mockResolvedValue({ data: makeCert() });

      await certs.create({ certificateType: "APPLE_PAY", csrContent: "CSR", merchantId: "M1" });

      expect(http.post.mock.calls[0][1].data.relationships).toEqual({
        merchantId: { data: { type: "merchantIds", id: "M1" } },
      });
    });
  });

  describe("revoke", () => {
    it("calls http.delete with correct path", async () => {
      http.delete.mockResolvedValue(undefined);

      await certs.revoke("CERT_123");

      expect(http.delete).toHaveBeenCalledWith("/v1/certificates/CERT_123");
    });
  });

  describe("paginate", () => {
    it("delegates to http.paginate with correct params", async () => {
      const cert1 = makeCert({ id: "C1" });
      const cert2 = makeCert({ id: "C2" });

      async function* mockGenerator() {
        yield cert1;
        yield cert2;
      }
      http.paginate.mockReturnValue(mockGenerator());

      const results: Certificate[] = [];
      for await (const cert of certs.paginate()) {
        results.push(cert);
      }

      expect(http.paginate).toHaveBeenCalledWith("/v1/certificates", {
        filter: undefined,
        limit: 200,
      });
      expect(results).toEqual([cert1, cert2]);
    });

    it("passes filter and custom limit", async () => {
      async function* emptyGen() {}
      http.paginate.mockReturnValue(emptyGen());

      const results: Certificate[] = [];
      for await (const cert of certs.paginate({
        filter: { certificateType: "IOS_DEVELOPMENT" },
        limit: 50,
      })) {
        results.push(cert);
      }

      expect(http.paginate).toHaveBeenCalledWith("/v1/certificates", {
        filter: { certificateType: "IOS_DEVELOPMENT" },
        limit: 50,
      });
      expect(results).toEqual([]);
    });
  });
});
