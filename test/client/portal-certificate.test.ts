import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PortalClient } from "../../src/client/portal";
import type { AppleSession } from "../../src/client/apple-session";

// Every request is answered by this mock. Nothing here talks to Apple.
const fetchMock = vi.fn<[string, RequestInit], Promise<Response>>();

const TEAM_ID = "ABCDE12345";
const CSR = "-----BEGIN CERTIFICATE REQUEST-----\nMIIB\n-----END CERTIFICATE REQUEST-----";

const LIST_TEAMS_URL =
  "https://developer.apple.com/services-account/QH65B2/account/listTeams.action";
const OLD_CREATE_URL =
  "https://developer.apple.com/services-account/QH65B2/account/ios/certificate/submitCertificateRequest.action";
const V1_CREATE_URL = "https://developer.apple.com/services-account/v1/certificates";

const session: AppleSession = {
  cookies: { myacinfo: "cookie-a", itctx: "cookie-b" },
  sessionId: "",
  scnt: "",
  serviceKey: "",
  userEmail: "",
  pendingAgreements: [],
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

const teamsReply = () =>
  json({ resultCode: 0, teams: [] }, 200, { csrf: "csrf-token", csrf_ts: "csrf-time" });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PortalClient.createCertificate", () => {
  const developerId = {
    type: PortalClient.CERT_TYPES.DEVELOPER_ID_APPLICATION,
    csrContent: CSR,
  };

  it("creates a Developer ID Application certificate through the v1 endpoint", async () => {
    fetchMock.mockResolvedValueOnce(teamsReply()).mockResolvedValueOnce(
      json(
        {
          data: {
            type: "certificates",
            id: "CERT123",
            attributes: {
              certificateType: "DEVELOPER_ID_APPLICATION_G2",
              certificateContent: "Y2VydA==",
            },
          },
        },
        201
      )
    );

    const cert = await new PortalClient(session, TEAM_ID).createCertificate(developerId);

    // The CSRF tokens were missing, so they are fetched first.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(LIST_TEAMS_URL);

    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(V1_CREATE_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Cookie: "myacinfo=cookie-a; itctx=cookie-b",
      Accept: "application/vnd.api+json, application/json",
      "Content-Type": "application/vnd.api+json",
      "X-Requested-With": "XMLHttpRequest",
      csrf: "csrf-token",
      csrf_ts: "csrf-time",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      data: {
        type: "certificates",
        attributes: {
          certificateType: "DEVELOPER_ID_APPLICATION_G2",
          teamId: TEAM_ID,
          csrContent: CSR,
        },
      },
    });

    // The same field names that callers read from the old endpoint's certRequest.
    expect(cert).toMatchObject({ certificateId: "CERT123", certificateContent: "Y2VydA==" });
  });

  it("does not fetch the CSRF tokens again after init()", async () => {
    fetchMock
      .mockResolvedValueOnce(teamsReply())
      .mockResolvedValueOnce(json({ data: { type: "certificates", id: "CERT123" } }, 201));

    const portal = new PortalClient(session, TEAM_ID);
    await portal.init();
    const cert = await portal.createCertificate(developerId);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([LIST_TEAMS_URL, V1_CREATE_URL]);
    expect(cert.certificateId).toBe("CERT123");
  });

  it("throws Apple's own text when the v1 endpoint refuses", async () => {
    fetchMock.mockResolvedValueOnce(teamsReply()).mockResolvedValueOnce(
      json(
        {
          errors: [
            {
              status: "409",
              code: "ENTITY_ERROR",
              title: "There is a problem with the request entity",
              detail: "You already have a current certificate or a pending certificate request.",
            },
          ],
        },
        409
      )
    );

    await expect(
      new PortalClient(session, TEAM_ID).createCertificate(developerId)
    ).rejects.toThrow("You already have a current certificate or a pending certificate request.");
  });

  it("throws Apple's own text when a refusal has the old resultCode shape", async () => {
    const userString =
      "The selected team does not have a program membership that is eligible for this feature.";
    fetchMock
      .mockResolvedValueOnce(teamsReply())
      .mockResolvedValueOnce(json({ resultCode: 4100, userString }, 403));

    await expect(
      new PortalClient(session, TEAM_ID).createCertificate(developerId)
    ).rejects.toThrow(userString);
  });

  it("reports the status when a failed v1 reply is not JSON", async () => {
    fetchMock
      .mockResolvedValueOnce(teamsReply())
      .mockResolvedValueOnce(new Response("<html>Sign in</html>", { status: 401 }));

    await expect(
      new PortalClient(session, TEAM_ID).createCertificate(developerId)
    ).rejects.toThrow("Portal request failed (401): <html>Sign in</html>");
  });

  it.each([
    ["IOS_DISTRIBUTION", "R58UK2EWSO"],
    ["DEVELOPER_ID_KEXT", "DIVN2GW3XT"],
    ["DEVELOPER_ID_INSTALLER", "OYVN2GW35E"],
  ] as const)("still sends %s to the old form endpoint", async (name, code) => {
    const certRequest = { certificateId: "OLD123" };
    fetchMock.mockResolvedValueOnce(json({ resultCode: 0, certRequest }));

    const cert = await new PortalClient(session, TEAM_ID).createCertificate({
      type: PortalClient.CERT_TYPES[name],
      csrContent: CSR,
      appIdId: "APP123",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(OLD_CREATE_URL);
    expect(init.headers).toEqual({
      Cookie: "myacinfo=cookie-a; itctx=cookie-b",
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    });
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      teamId: TEAM_ID,
      type: code,
      csrContent: CSR,
      appIdId: "APP123",
    });
    expect(cert).toEqual(certRequest);
  });
});
