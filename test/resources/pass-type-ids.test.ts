import { describe, it, expect, beforeEach } from "vitest";
import { PassTypeIdsResource } from "../../src/resources/pass-type-ids.js";
import { MerchantIdsResource } from "../../src/resources/merchant-ids.js";
import { createMockHttp } from "../helpers/mock-client.js";

const cases = [
  { name: "PassTypeIdsResource", path: "/v1/passTypeIds", type: "passTypeIds", make: (h: any) => new PassTypeIdsResource(h), id: "pass.com.example.mypass" },
  { name: "MerchantIdsResource", path: "/v1/merchantIds", type: "merchantIds", make: (h: any) => new MerchantIdsResource(h), id: "merchant.com.example" },
] as const;

for (const c of cases) {
  describe(c.name, () => {
    let http: ReturnType<typeof createMockHttp>;
    let resource: PassTypeIdsResource | MerchantIdsResource;

    const item = (id: string, identifier: string) => ({ id, type: c.type, attributes: { identifier, name: identifier } });

    beforeEach(() => {
      http = createMockHttp();
      resource = c.make(http);
    });

    it("lists with filters", async () => {
      http.all.mockResolvedValue([item("1", c.id)]);
      const result = await resource.list({ filter: { identifier: c.id } });
      expect(http.all).toHaveBeenCalledWith(c.path, {
        filter: { identifier: c.id },
        limit: 200,
        sort: undefined,
      });
      expect(result).toHaveLength(1);
    });

    it("gets one by id", async () => {
      http.get.mockResolvedValue({ data: item("1", c.id) });
      const result = await resource.get("1");
      expect(http.get).toHaveBeenCalledWith(`${c.path}/1`);
      expect(result.id).toBe("1");
    });

    it("find compares the identifier exactly (the filter also matches longer ones, ignoring case)", async () => {
      http.all.mockResolvedValue([
        item("1", `${c.id}.extra`),
        item("2", c.id.toUpperCase()),
        item("3", c.id),
      ]);
      expect((await resource.find(c.id))?.id).toBe("3");

      http.all.mockResolvedValue([item("1", `${c.id}.extra`)]);
      expect(await resource.find(c.id)).toBeNull();
    });

    it("lists the certificates linked to it", async () => {
      http.all.mockResolvedValue([]);
      await resource.getCertificates("ABC", { filter: { certificateType: ["PASS_TYPE_ID"] } });
      expect(http.all).toHaveBeenCalledWith(`${c.path}/ABC/certificates`, {
        filter: { certificateType: ["PASS_TYPE_ID"] },
        limit: 200,
      });
    });
  });
}
