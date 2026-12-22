import { describe, it, expect, vi, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import { beginLogin, describeServiceErrors } from "../../src/client/apple-session.js";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** Routes Apple's sign-in endpoints; `complete` and `challenge` are the parts under test. */
function stubApple(opts: { complete: Response; challenge?: Response }) {
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://appstoreconnect.apple.com/logout" && init?.method === "HEAD") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://idmsa.apple.com/appleauth/signout?widgetKey=WIDGET" },
      });
    }
    if (url.startsWith("https://appstoreconnect.apple.com/olympus/v1/app/config")) return json({ authServiceKey: "WIDGET" });
    if (url.startsWith("https://idmsa.apple.com/appleauth/auth/signin?widgetKey=")) return new Response("", { status: 200 });
    if (url === "https://idmsa.apple.com/appleauth/auth/signin/init") {
      return json({
        iteration: 1000,
        salt: randomBytes(16).toString("base64"),
        b: randomBytes(256).toString("base64"),
        c: "challenge-c",
        protocol: "s2k",
      });
    }
    if (url.startsWith("https://idmsa.apple.com/appleauth/auth/signin/complete")) return opts.complete;
    if (url === "https://idmsa.apple.com/appleauth/auth") return opts.challenge ?? json({});
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("describeServiceErrors", () => {
  it("formats each error as `message (code)`", () => {
    expect(
      describeServiceErrors({
        serviceErrors: [
          { code: "-20209", message: "This Apple ID has been locked for security reasons." },
          { code: "-1", message: "Second." },
        ],
      })
    ).toBe("This Apple ID has been locked for security reasons. (-20209) Second. (-1)");
    expect(describeServiceErrors({})).toBeNull();
    expect(describeServiceErrors("text")).toBeNull();
  });
});

describe("beginLogin — refused sign-in (fastlane d62bd38bd)", () => {
  it("shows Apple's serviceErrors on a 403 from signin/complete, e.g. a locked Apple ID", async () => {
    const fetchMock = stubApple({
      complete: json(
        { serviceErrors: [{ code: "-20209", message: "This Apple ID has been locked for security reasons." }] },
        403
      ),
    });

    await expect(beginLogin({ email: "dev@example.com", password: "pw" })).rejects.toThrow(
      "Apple provided the following error info: This Apple ID has been locked for security reasons. (-20209)"
    );
    // The refused sign-in is sent once.
    const completes = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/signin/complete"));
    expect(completes).toHaveLength(1);
  });

  it("keeps the wrong-password message when Apple gives no serviceErrors", async () => {
    stubApple({ complete: json({}, 403) });
    await expect(beginLogin({ email: "dev@example.com", password: "pw" })).rejects.toThrow(
      "Invalid username and password combination. Used 'dev@example.com' as the username."
    );
  });
});

describe("beginLogin — two-factor challenge (fastlane f67340e15)", () => {
  it("throws Apple's reason when it offers no phone or device, with a hint for noTrustedDevices", async () => {
    stubApple({
      complete: json({ authType: "hsa2" }, 409),
      challenge: json({
        noTrustedDevices: true,
        serviceErrors: [{ code: "-28248", message: "Verification codes can't be sent to this phone number at this time." }],
      }),
    });

    const err = await beginLogin({ email: "dev@example.com", password: "pw" }).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "Apple could not start two-factor authentication: Verification codes can't be sent to this phone number at this time. (-28248) This Apple ID has no trusted devices: signing in to it on an Apple device adds one."
    );
  });

  it("throws without the hint when the Apple ID has trusted devices", async () => {
    stubApple({
      complete: json({}, 409),
      challenge: json({ serviceErrors: [{ code: "-1", message: "Try again later." }] }),
    });
    await expect(beginLogin({ email: "dev@example.com", password: "pw" })).rejects.toThrow(
      /^Apple could not start two-factor authentication: Try again later\. \(-1\)$/
    );
  });

  it("still returns the challenge when there are trusted phones", async () => {
    stubApple({
      complete: json({}, 409),
      challenge: json({
        trustedPhoneNumbers: [{ id: 1, numberWithDialCode: "+1 (•••) •••-••12" }],
        securityCode: { length: 6 },
      }),
    });
    const result = await beginLogin({ email: "dev@example.com", password: "pw" });
    expect(result.kind).toBe("needs_2fa");
    if (result.kind === "needs_2fa") expect(result.challenge.trustedPhoneNumbers).toHaveLength(1);
  });
});
