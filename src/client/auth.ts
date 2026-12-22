import { SignJWT, importPKCS8 } from "jose";

export interface TokenConfig {
  keyId: string;
  /** Issuer ID. When absent, the key is treated as an individual key (sub='user'). */
  issuerId?: string;
  privateKey: string;
  enterprise?: boolean;
  duration?: number;
}

const MAX_TOKEN_DURATION = 1200;
const DEFAULT_TOKEN_DURATION = 500;

export class TokenManager {
  private config: TokenConfig;
  private currentToken: string | null = null;
  private expiresAt = 0;

  constructor(config: TokenConfig) {
    // fastlane af5d8bd79: a stray space or newline (a pasted CI secret) in the
    // key or issuer id makes a JWT Apple rejects. A blank issuer is an
    // individual key.
    const issuerId = config.issuerId?.trim();
    this.config = { ...config, keyId: config.keyId.trim(), issuerId: issuerId || undefined };
  }

  async getToken(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (this.currentToken && now < this.expiresAt - 30) {
      return this.currentToken;
    }
    return this.refresh();
  }

  async refresh(): Promise<string> {
    const duration = Math.min(
      this.config.duration ?? DEFAULT_TOKEN_DURATION,
      MAX_TOKEN_DURATION
    );
    const audience = this.config.enterprise
      ? "apple-developer-enterprise-v1"
      : "appstoreconnect-v1";

    const key = await importPKCS8(this.config.privateKey, "ES256");
    const now = Math.floor(Date.now() / 1000);

    // Mirror Fastlane's Spaceship::ConnectAPI::Token#refresh! behavior:
    // when issuerId is provided → set `iss`; otherwise treat as individual key
    // and set `sub: 'user'`.
    // https://developer.apple.com/documentation/appstoreconnectapi/generating_tokens_for_api_requests#4313913
    let jwt = new SignJWT(this.config.issuerId ? {} : { sub: "user" })
      .setProtectedHeader({
        alg: "ES256",
        kid: this.config.keyId,
        typ: "JWT",
      })
      .setIssuedAt(now - 60)
      .setExpirationTime(now + duration)
      .setAudience(audience);

    if (this.config.issuerId) {
      jwt = jwt.setIssuer(this.config.issuerId);
    }

    this.currentToken = await jwt.sign(key);

    this.expiresAt = now + duration;
    return this.currentToken;
  }

  invalidate(): void {
    this.currentToken = null;
    this.expiresAt = 0;
  }
}
