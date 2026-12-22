/**
 * Apple ID Session Authentication
 * 1:1 port of Fastlane Spaceship client.rb + two_step_or_factor_client.rb
 *
 * Two flows:
 *
 *   loginWithAppleId({ email, password, onPrompt })
 *     - blocking, CLI-style. onPrompt is awaited to collect 2FA codes.
 *
 *   beginLogin({ email, password }) → { kind: "logged_in" | "needs_2fa", ... }
 *     submitTwoFactorCode({ pending, code, source, ... }) → AppleSession
 *     requestSmsCode({ pending, phoneId, mode })
 *     - HTTP-resumable. Used by the App Release wizard, where the 2FA
 *       challenge is rendered in a browser modal and the code arrives in
 *       a separate request.
 */

import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { SRPClient, applePbkdf2 } from "./srp.js";

const AUTH_BASE = "https://idmsa.apple.com/appleauth/auth";

/**
 * Apple's answer as JSON, or a readable error when it is not.
 *
 * Apple's sign-in endpoints sometimes answer with an HTML page rather than
 * JSON: a "Service Unavailable" or "Access Denied" page when it is refusing or
 * rate-limiting a server, a maintenance page, a redirect to a captcha. Parsed
 * blindly, the failure surfaced as `Unexpected token '<', "<html> <he"... is
 * not valid JSON`, which told the person at the dashboard nothing. This reads
 * the body as text first and, when it is not JSON, says what Apple actually
 * sent: the status, the page title, and what to do.
 */
export async function appleJson<T = any>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    const title = /<title>([^<]{1,120})<\/title>/i.exec(text)?.[1]?.trim();
    const looksHtml = /^\s*<(!doctype|html)/i.test(text) || contentType === "text/html";
    const page = looksHtml ? "an HTML page" : contentType ? `a ${contentType} response` : "a non-JSON response";
    throw new Error(
      `Apple answered the ${what} with ${page} (HTTP ${res.status}${title ? `, "${title}"` : ""}) instead of JSON. ` +
      "Apple is refusing or rate-limiting sign-ins from this server right now; wait a few minutes and try again. " +
      "If it keeps happening, sign in once at appleid.apple.com to clear any hold on the account.",
    );
  }
}

const OLYMPUS_SESSION = "https://appstoreconnect.apple.com/olympus/v1/session";
const WIDGET_KEY_URL = "https://appstoreconnect.apple.com/olympus/v1/app/config?hostname=itunesconnect.apple.com";

export interface AppleSessionConfig {
  email: string;
  password: string;
  onLog?: (msg: string) => void;
  onPrompt?: (msg: string) => Promise<string>;
}

export interface ContractMessage {
  id: string;
  group: string;
  subject: string;
  message: string;
}

export interface AppleSession {
  cookies: Record<string, string>;
  sessionId: string;
  scnt: string;
  serviceKey: string;
  userEmail: string;
  teamId?: string;
  pendingAgreements: ContractMessage[];
}

/**
 * State held between beginLogin() and submitTwoFactorCode() — captures
 * everything needed to resume an in-progress 2FA flow across HTTP requests.
 * Stored server-side keyed by an opaque session id; never sent to the
 * browser (the browser only sees the opaque id).
 */
export interface PendingLogin {
  cookies: Record<string, string>;
  sessionId: string;
  scnt: string;
  serviceKey: string;
  userEmail: string;
}

/**
 * Description of the 2FA challenge presented to the user.
 *
 * Modern 2FA accounts (the default for everyone) have `kind: "device"` —
 * Apple pushes the 6-digit code to all the user's trusted Apple devices
 * (iPhone, Mac, etc.) and the user types it into our wizard. The legacy
 * `trustedDevices` field is empty in this case; that field only ever
 * populates for old "two-step verification" accounts which are
 * essentially extinct.
 *
 * `kind: "phone_only"` is reserved for accounts that have no real Apple
 * devices (Apple's `noTrustedDevices === true` flag) — those accounts
 * must use SMS to a trusted phone number.
 *
 * Either way, the user can opt to receive the code via SMS instead by
 * picking from `trustedPhoneNumbers` and calling requestSmsCode().
 */
export interface TwoFactorChallenge {
  kind: "device" | "phone_only";
  codeLength: number;
  trustedPhoneNumbers: { id: number; numberWithDialCode: string; pushMode?: string }[];
}

export type BeginLoginResult =
  | { kind: "logged_in"; session: AppleSession }
  | { kind: "needs_2fa"; pending: PendingLogin; challenge: TwoFactorChallenge };

/** Thrown when an Apple Developer Program agreement needs to be accepted */
export class ProgramLicenseAgreementError extends Error {
  constructor(message: string, public agreements: ContractMessage[]) {
    super(message);
    this.name = "ProgramLicenseAgreementError";
  }
}

/**
 * Check a portal API response for agreement/license errors.
 * Throws ProgramLicenseAgreementError if detected.
 * Call this after any portal API call. Mirrors Spaceship::Client#handle_itc_response.
 */
export function checkPortalResponse(body: any, session?: AppleSession): void {
  if (!body || typeof body !== "object") return;

  // Result code 4100 = membership not eligible (often due to pending agreement)
  if (body.resultCode === 4100) {
    const userMsg = body.userString ?? "The selected team does not have an eligible program membership.";
    const agreements = session?.pendingAgreements ?? [];
    if (agreements.length > 0) {
      throw new ProgramLicenseAgreementError(
        `${userMsg}\n\n⚠ Pending agreement: ${agreements[0].subject}\n` +
        `${agreements[0].message.replace(/<[^>]+>/g, "")}\n\n` +
        `Please accept the agreement at https://developer.apple.com/account before continuing.`,
        agreements
      );
    }
    throw new Error(userMsg);
  }

  // Explicit license agreement mention
  if ((body.userString ?? "").includes("Program License Agreement")) {
    throw new ProgramLicenseAgreementError(
      `${body.userString} Please manually log into your Apple Developer account to review and accept the updated agreement.`,
      session?.pendingAgreements ?? []
    );
  }

  // Generic error with result code
  if (body.resultCode && body.resultCode !== 0) {
    const msg = body.userString || body.resultString || `Portal API error (code ${body.resultCode})`;
    throw new Error(msg);
  }
}

// ── Main Login (mirrors Spaceship::Client#send_shared_login_request) ───────

/**
 * Step 1 of HTTP-resumable login: do the SIRP exchange and detect whether
 * 2FA is required. Returns either a fully-established session (no 2FA) or
 * a pending state + a description of the 2FA challenge.
 */
export async function beginLogin(config: {
  email: string;
  password: string;
  onLog?: (msg: string) => void;
}): Promise<BeginLoginResult> {
  const log = config.onLog ?? (() => {});

  log("Fetching Apple service key...");
  const serviceKey = await fetchServiceKey();

  const initRes = await fetch(`${AUTH_BASE}/signin?widgetKey=${serviceKey}`, {
    headers: { "User-Agent": "Spaceship 2.225.0" },
  });
  const initCookies = parseCookies(initRes.headers);

  const hcBits = initRes.headers.get("X-Apple-HC-Bits");
  const hcChallenge = initRes.headers.get("X-Apple-HC-Challenge");
  let hashcash: string | undefined;
  if (hcBits && hcChallenge) {
    log("Computing hashcash...");
    hashcash = computeHashcash(parseInt(hcBits, 10), hcChallenge);
  }

  const cookieStr = Object.entries(initCookies)
    .map(([k, v]) => k.startsWith("DES") ? `${k}="${v}"` : `${k}=${v}`)
    .join("; ");

  log("Starting SIRP Apple ID login...");
  const response = await doSirp(config.email, config.password, serviceKey, cookieStr, hashcash);

  const baseState = {
    cookies: { ...initCookies, ...response.cookies },
    sessionId: response.sessionId,
    scnt: response.scnt,
    serviceKey,
    userEmail: config.email,
  };

  if (response.status === 403) {
    // Apple says why it refused, e.g. a locked Apple ID (fastlane d62bd38bd, #14387).
    const info = describeServiceErrors(response.body);
    if (info) throw new Error(`Apple refused to sign in. Apple provided the following error info: ${info}`);
    throw new Error(`Invalid username and password combination. Used '${config.email}' as the username.`);
  }
  if (response.status === 412) {
    throw new Error("Need to acknowledge Apple's Apple ID and Privacy statement. Please manually log into https://appleid.apple.com.");
  }

  if (response.status === 200) {
    log("Login successful (no 2FA).");
    const session: AppleSession = { ...baseState, pendingAgreements: [] };
    await finalizeSession(session, log);
    return { kind: "logged_in", session };
  }

  if (response.status === 409) {
    log("2FA required, fetching challenge...");
    const challenge = await fetchTwoFactorChallenge(baseState);
    return { kind: "needs_2fa", pending: baseState, challenge };
  }

  throw new Error(`Unexpected login response (${response.status}): ${JSON.stringify(response.body).slice(0, 500)}`);
}

/** Fetch the 2FA challenge (trusted phones + whether the user has Apple devices). */
async function fetchTwoFactorChallenge(pending: PendingLogin): Promise<TwoFactorChallenge> {
  const r = await fetch(`${AUTH_BASE}`, { headers: buildAuthHeadersFromPending(pending) });
  const body = await appleJson(r, "two-factor challenge");
  throwTwoFactorServiceErrors(body);

  const trustedPhoneNumbers = (body.trustedPhoneNumbers ?? []).map((p: any) => ({
    id: p.id, numberWithDialCode: p.numberWithDialCode, pushMode: p.pushMode,
  }));
  // Apple sets `noTrustedDevices: true` when the user has no real Apple
  // devices to push the code to and must rely on SMS. Anything else means
  // we should default to "enter the code from your device".
  const phoneOnly = body.noTrustedDevices === true;
  const codeLength = body.securityCode?.length ?? 6;

  return {
    kind: phoneOnly ? "phone_only" : "device",
    codeLength,
    trustedPhoneNumbers,
  };
}

/** `message (code)` for each of Apple's `serviceErrors`, or null if none. */
export function describeServiceErrors(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const errors = (body as { serviceErrors?: unknown }).serviceErrors;
  const list = Array.isArray(errors) ? errors : errors ? [errors] : [];
  const parts = list
    .map((e: any) => [e?.message, e?.code !== undefined ? `(${e.code})` : undefined].filter(Boolean).join(" "))
    .filter((t: string) => t.length > 0);
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * When Apple answers the two-factor request without any way to verify — no
 * trusted phone numbers and no trusted devices, only `serviceErrors` (e.g.
 * -28248 when it cannot send the SMS code) — say what Apple said, plus a
 * hint when the Apple ID has no trusted devices (fastlane f67340e15, #29443).
 */
function throwTwoFactorServiceErrors(body: any): void {
  if (!body || typeof body !== "object") return;
  const hasPhones = Array.isArray(body.trustedPhoneNumbers) && body.trustedPhoneNumbers.length > 0;
  const hasDevices = Array.isArray(body.trustedDevices) && body.trustedDevices.length > 0;
  if (hasPhones || hasDevices) return;
  const info = describeServiceErrors(body);
  if (!info) return;
  let message = info;
  if (body.noTrustedDevices) {
    message += " This Apple ID has no trusted devices: signing in to it on an Apple device adds one.";
  }
  throw new Error(`Apple could not start two-factor authentication: ${message}`);
}

/**
 * Ask Apple to send an SMS / voice code to the chosen trusted phone.
 * Used by the wizard's "Send code via text instead" affordance.
 */
export async function requestSmsCode(input: {
  pending: PendingLogin;
  phoneId: number;
  mode?: "sms" | "voice";
}): Promise<void> {
  await fetch(`${AUTH_BASE}/verify/phone`, {
    method: "PUT",
    headers: { ...buildAuthHeadersFromPending(input.pending), "Content-Type": "application/json" },
    body: JSON.stringify({ phoneNumber: { id: input.phoneId }, mode: input.mode ?? "sms" }),
  });
}

/**
 * Step 2 of HTTP-resumable login: submit the 2FA code the user typed.
 * Returns a fully-established AppleSession on success.
 *
 *   source = "device" → 4-digit code from a trusted Apple device
 *   source = "phone"  → 6-digit code from SMS / push to trusted phone
 */
export async function submitTwoFactorCode(rawInput: {
  pending: PendingLogin;
  code: string;
  source: "device" | "phone";
  phoneId?: number;
  mode?: "sms" | "voice";
  onLog?: (msg: string) => void;
}): Promise<AppleSession> {
  // A code copied off a phone can carry a non-breaking space or a stray
  // newline; fastlane strips those too. Only the digits are the code.
  const input = { ...rawInput, code: rawInput.code.replace(/[\s\u00a0]+/g, "") };
  const log = input.onLog ?? (() => {});

  let path: string;
  let body: string;
  if (input.source === "device") {
    path = `${AUTH_BASE}/verify/trusteddevice/securitycode`;
    body = JSON.stringify({ securityCode: { code: input.code } });
  } else {
    if (input.phoneId == null) throw new Error("phoneId is required when source='phone'");
    path = `${AUTH_BASE}/verify/phone/securitycode`;
    body = JSON.stringify({
      securityCode: { code: input.code },
      phoneNumber: { id: input.phoneId },
      mode: input.mode ?? "sms",
    });
  }

  log("Submitting 2FA code...");
  const verifyRes = await fetch(path, {
    method: "POST",
    headers: { ...buildAuthHeadersFromPending(input.pending), "Content-Type": "application/json" },
    body,
  });
  if (!verifyRes.ok) {
    const err = await verifyRes.json().catch(() => ({})) as any;
    const msgs = (err?.service_errors ?? err?.serviceErrors ?? []).map((e: any) => e.message).filter(Boolean);
    throw new Error(msgs.join("; ") || `Verification failed (${verifyRes.status})`);
  }

  const session: AppleSession = {
    ...input.pending,
    cookies: { ...input.pending.cookies, ...parseCookies(verifyRes.headers) },
    pendingAgreements: [],
  };
  await trustSession(session);
  await finalizeSession(session, log);
  return session;
}

/** Fetch olympus session and pending agreements — the post-2FA finishing work. */
async function finalizeSession(session: AppleSession, log: (msg: string) => void): Promise<void> {
  await fetchOlympusSession(session);
  const agreements = await fetchContractMessages(session);
  if (agreements.length > 0) {
    for (const msg of agreements) {
      log(`⚠ ${msg.subject}: ${msg.message.replace(/<[^>]+>/g, "")}`);
    }
  }
  session.pendingAgreements = agreements;
  log(`Logged in as ${session.userEmail}`);
}

/**
 * Backward-compatible CLI-style login. Internally uses beginLogin +
 * submitTwoFactorCode but routes 2FA through the synchronous onPrompt
 * callback so existing scripts (test-login.ts, test-full-workflow.ts)
 * keep working.
 */
export async function loginWithAppleId(config: AppleSessionConfig): Promise<AppleSession> {
  const log = config.onLog ?? console.log;
  const promptFn = config.onPrompt ?? defaultPrompt;

  const result = await beginLogin({ email: config.email, password: config.password, onLog: log });
  if (result.kind === "logged_in") return result.session;

  const { pending, challenge } = result;
  const phones = challenge.trustedPhoneNumbers;

  if (challenge.kind === "device") {
    log("Two-factor Authentication (6 digit code) is enabled for this account");
    log("(Input 'sms' to escape this prompt and select a trusted phone number to send the code as a text message)");
    const input = await promptFn(`Please enter the ${challenge.codeLength} digit code: `);
    if (input.toLowerCase() === "sms") {
      log("Please select a trusted phone number:");
      for (let i = 0; i < phones.length; i++) log(`  ${i + 1}. ${phones[i].numberWithDialCode}`);
      const choice = await promptFn("Enter number: ");
      const phone = phones[Math.max(0, parseInt(choice, 10) - 1)] ?? phones[0];
      await requestSmsCode({ pending, phoneId: phone.id, mode: phone.pushMode as any });
      log(`Code sent to ${phone.numberWithDialCode}`);
      const code = await promptFn(`Please enter the ${challenge.codeLength} digit code: `);
      return submitTwoFactorCode({ pending, code, source: "phone", phoneId: phone.id, mode: phone.pushMode as any ?? "sms", onLog: log });
    }
    return submitTwoFactorCode({ pending, code: input, source: "device", onLog: log });
  }

  // phone_only — account has no trusted Apple devices, must use SMS
  log("Two-factor Authentication (6 digit code) is enabled for this account");
  if (phones.length === 1) {
    const phone = phones[0];
    log(`Code automatically sent to ${phone.numberWithDialCode}`);
    const code = await promptFn(`Please enter the ${challenge.codeLength} digit code: `);
    return submitTwoFactorCode({ pending, code, source: "phone", phoneId: phone.id, mode: phone.pushMode as any ?? "sms", onLog: log });
  }
  log("Please select a trusted phone number:");
  for (let i = 0; i < phones.length; i++) log(`  ${i + 1}. ${phones[i].numberWithDialCode}`);
  const choice = await promptFn("Enter number: ");
  const phone = phones[Math.max(0, parseInt(choice, 10) - 1)] ?? phones[0];
  await requestSmsCode({ pending, phoneId: phone.id, mode: phone.pushMode as any });
  log(`Code sent to ${phone.numberWithDialCode}`);
  const code = await promptFn(`Please enter the ${challenge.codeLength} digit code: `);
  return submitTwoFactorCode({ pending, code, source: "phone", phoneId: phone.id, mode: phone.pushMode as any ?? "sms", onLog: log });
}

function buildAuthHeadersFromPending(pending: PendingLogin): Record<string, string> {
  const h: Record<string, string> = { "X-Apple-Widget-Key": pending.serviceKey, Accept: "application/json" };
  if (pending.sessionId) h["X-Apple-Id-Session-Id"] = pending.sessionId;
  if (pending.scnt) h["scnt"] = pending.scnt;
  const c = Object.entries(pending.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  if (c) h["Cookie"] = c;
  return h;
}

// ── SIRP Auth (1:1 port of Spaceship::Client#do_sirp) ──────────────────────

async function doSirp(
  user: string, password: string, serviceKey: string, cookieStr: string, hashcash?: string
): Promise<{ status: number; body: any; cookies: Record<string, string>; sessionId: string; scnt: string }> {
  const client = new SRPClient(2048);
  const A = client.startAuthentication();
  const aBase64 = Buffer.from(A, "hex").toString("base64");

  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    "X-Apple-Widget-Key": serviceKey,
    Accept: "application/json, text/javascript",
  };
  if (cookieStr) baseHeaders["Cookie"] = cookieStr;

  // Step 1: signin/init
  const initRes = await fetch(`${AUTH_BASE}/signin/init`, {
    method: "POST",
    headers: baseHeaders,
    body: JSON.stringify({ a: aBase64, accountName: user, protocols: ["s2k", "s2k_fo"] }),
    redirect: "manual",
  });
  const initBody = await appleJson(initRes, "sign-in init");
  if (initBody.serviceErrors) throw new Error(`Apple auth error: ${JSON.stringify(initBody.serviceErrors)}`);

  const { iteration: iterations, salt: saltB64, b: bB64, c, protocol } = initBody;
  // The shape fastlane's spaceship checks since its January 2026 hardening:
  // a 200 with JSON that is not the challenge (a rate-limit notice, an empty
  // object) used to fail deeper down as a Buffer of "undefined".
  if (!iterations || !saltB64 || !bB64 || !c || !protocol) {
    throw new Error(`Apple's sign-in init answered without a challenge (HTTP ${initRes.status}): ${JSON.stringify(initBody).slice(0, 300)}`);
  }
  const salt = Buffer.from(saltB64, "base64");
  const b = Buffer.from(bB64, "base64");

  // Derive password (mirrors Spaceship::Client#pbkdf2)
  const encryptedPassword = applePbkdf2(password, salt, iterations, 32, protocol);

  // Process SRP challenge
  const m1 = client.processChallenge(user, encryptedPassword.toString("hex"), salt.toString("hex"), b.toString("hex"), true);
  if (m1 === false) throw new Error("Error processing SIRP challenge");
  const m2 = client.H_AMK;

  // Step 2: signin/complete
  const completeHeaders = { ...baseHeaders };
  if (hashcash) completeHeaders["X-Apple-HC"] = hashcash;

  const completeRes = await fetch(`${AUTH_BASE}/signin/complete?isRememberMeEnabled=false`, {
    method: "POST",
    headers: completeHeaders,
    body: JSON.stringify({
      accountName: user,
      c,
      m1: Buffer.from(m1, "hex").toString("base64"),
      m2: m2 ? Buffer.from(m2, "hex").toString("base64") : "",
      rememberMe: false,
    }),
    redirect: "manual",
  });

  let body: any;
  try { body = await completeRes.json(); } catch { body = ""; }

  return {
    status: completeRes.status,
    body,
    cookies: parseCookies(completeRes.headers),
    sessionId: completeRes.headers.get("x-apple-id-session-id") ?? "",
    scnt: completeRes.headers.get("scnt") ?? "",
  };
}

// ── Helpers ────────────────────────────────────────────────────────────────

async function trustSession(session: AppleSession): Promise<void> {
  const r = await fetch(`${AUTH_BASE}/2sv/trust`, { headers: buildAuthHeaders(session) });
  Object.assign(session.cookies, parseCookies(r.headers));
}

async function fetchOlympusSession(session: AppleSession): Promise<void> {
  const cookieStr = Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await fetch(OLYMPUS_SESSION, { headers: { Cookie: cookieStr, Accept: "application/json" } });
  if (res.ok) {
    const body = await appleJson(res, "session lookup");
    if (body?.user?.emailAddress) session.userEmail = body.user.emailAddress;
    if (body?.provider?.providerId) session.teamId = String(body.provider.providerId);
  }
}

// ── Contract Messages (mirrors fetch_program_license_agreement_messages) ────

async function fetchContractMessages(session: AppleSession): Promise<ContractMessage[]> {
  const cookieStr = Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  try {
    const res = await fetch("https://appstoreconnect.apple.com/olympus/v1/contractMessages", {
      headers: { Cookie: cookieStr, Accept: "application/json" },
    });
    if (!res.ok) return [];
    const body = await appleJson<any[]>(res, "agreements lookup");
    return (body ?? []).map((m: any) => ({
      id: m.id ?? "",
      group: m.group ?? "",
      subject: m.subject ?? "",
      message: m.message ?? "",
    }));
  } catch {
    return [];
  }
}

/** Where App Store Connect sends a signed-out browser: the widget key rides on that redirect. */
const LOGOUT_URL = "https://appstoreconnect.apple.com/logout";

/**
 * The widget key out of the sign-out redirect, or null.
 *
 * `https://idmsa.apple.com/appleauth/signout?widgetKey=<key>&asop=…` is the
 * Location a HEAD to /logout answers with, and the key on it is the same
 * X-Apple-Widget-Key the sign-in needs.
 */
export function serviceKeyFromLocation(location: string | null | undefined): string | null {
  if (!location) return null;
  try {
    const key = new URL(location).searchParams.get("widgetKey")?.trim();
    return key && /^[0-9a-f]{16,}$/i.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * The X-Apple-Widget-Key the sign-in needs.
 *
 * Read from the sign-out redirect first, the way fastlane's spaceship does
 * since September 2026 ("Read the App Store Connect API key from where Apple
 * keeps it now"): the olympus config endpoint this used to call answers 404
 * with an HTML page now, which surfaced at the dashboard as `Unexpected
 * token '<'`. The config endpoint is kept as the fallback, read safely.
 */
export async function fetchServiceKey(fetchImpl: typeof fetch = fetch): Promise<string> {
  const head = await fetchImpl(LOGOUT_URL, { method: "HEAD", redirect: "manual" });
  const fromRedirect = serviceKeyFromLocation(head.headers.get("location"));
  if (fromRedirect) return fromRedirect;

  const res = await fetchImpl(WIDGET_KEY_URL);
  const body = await appleJson(res, "service key request");
  if (!body?.authServiceKey) throw new Error("Could not fetch Apple service key: the sign-out redirect carried no widgetKey and the config endpoint had no authServiceKey.");
  return body.authServiceKey as string;
}

function buildAuthHeaders(session: AppleSession): Record<string, string> {
  const h: Record<string, string> = { "X-Apple-Widget-Key": session.serviceKey, Accept: "application/json" };
  if (session.sessionId) h["X-Apple-Id-Session-Id"] = session.sessionId;
  if (session.scnt) h["scnt"] = session.scnt;
  const c = Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  if (c) h["Cookie"] = c;
  return h;
}

function parseCookies(headers: Headers): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const raw of headers.getSetCookie?.() ?? []) {
    const m = raw.match(/^([^=]+)=([^;]*)/);
    if (m) cookies[m[1]] = m[2];
  }
  return cookies;
}

function computeHashcash(bits: number, challenge: string): string {
  const date = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  let counter = 0;
  while (true) {
    const stamp = `1:${bits}:${date}:${challenge}::${counter.toString(36)}:`;
    const hash = createHash("sha1").update(stamp).digest();
    let zeroBits = 0;
    for (const byte of hash) {
      if (byte === 0) { zeroBits += 8; } else { zeroBits += Math.clz32(byte) - 24; break; }
      if (zeroBits >= bits) break;
    }
    if (zeroBits >= bits) return stamp;
    counter++;
  }
}

async function defaultPrompt(message: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) => { rl.question(message, (a) => { rl.close(); r(a.trim()); }); });
}
