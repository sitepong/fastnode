import { readFile } from "node:fs/promises";
import { AppStoreConnectClient } from "../client/index.js";
import type { AppStoreConnectConfig } from "../client/types.js";

/**
 * fastlane's FastlaneCore::Env.truthy?: set, and not no/false/off/0 in any case
 * (fastlane a5818f305). An empty value is truthy, as in fastlane.
 */
export function envTruthy(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env[name];
  if (value === undefined) return false;
  return !["no", "false", "off", "0"].includes(value.trim().toLowerCase());
}

export async function resolveClientFromEnv(): Promise<AppStoreConnectClient> {
  const keyId = process.env.APP_STORE_CONNECT_API_KEY_KEY_ID?.trim();
  // Optional: an individual API key has no issuer (fastlane 9e09d5f59).
  const issuerId = process.env.APP_STORE_CONNECT_API_KEY_ISSUER_ID?.trim() || undefined;
  const keyPath = process.env.APP_STORE_CONNECT_API_KEY_KEY_FILEPATH;
  const keyContent = process.env.APP_STORE_CONNECT_API_KEY_KEY;

  if (!keyId) {
    throw new Error(
      "Missing App Store Connect API credentials. Set these environment variables:\n" +
      "  APP_STORE_CONNECT_API_KEY_KEY_ID\n" +
      "  APP_STORE_CONNECT_API_KEY_ISSUER_ID (leave unset for an individual key)\n" +
      "  APP_STORE_CONNECT_API_KEY_KEY_FILEPATH (or APP_STORE_CONNECT_API_KEY_KEY)"
    );
  }

  let privateKey: string;
  if (keyContent) {
    privateKey = keyContent;
  } else if (keyPath) {
    privateKey = await readFile(keyPath, "utf-8");
  } else {
    throw new Error(
      "Missing API private key. Set APP_STORE_CONNECT_API_KEY_KEY_FILEPATH or APP_STORE_CONNECT_API_KEY_KEY"
    );
  }

  const config: AppStoreConnectConfig = {
    keyId,
    issuerId,
    privateKey,
    // Like fastlane's SPACESHIP_CONNECT_API_IN_HOUSE: the usual truthy values
    // (true/1/yes/on in any case), but an empty value still means false.
    enterprise: process.env.APP_STORE_CONNECT_API_KEY_IN_HOUSE !== "" && envTruthy("APP_STORE_CONNECT_API_KEY_IN_HOUSE"),
  };

  return new AppStoreConnectClient(config);
}

export function getAppIdentifier(): string {
  const id = process.env.APP_IDENTIFIER ?? process.env.FASTLANE_APP_IDENTIFIER;
  if (!id) throw new Error("Missing APP_IDENTIFIER environment variable");
  return id;
}
