import type { AppStoreConnectClient } from "../client/index.js";
import type { BundleId, App, BundleIdPlatform, CapabilityType } from "../types/index.js";
import type { CapabilitySettingInput } from "../types/capability.js";
import type { PortalClient } from "../client/portal.js";
import { ASC_API_CAPABILITY_TYPES } from "../types/enums.js";

export interface ProduceOptions {
  client: AppStoreConnectClient;
  bundleIdentifier: string;
  appName: string;
  platform?: BundleIdPlatform;
  sku?: string;
  primaryLocale?: string;
  companyName?: string;
  enableServices?: CapabilityType[];
  appGroups?: Array<{ name: string; identifier: string }>;
  portalClient?: PortalClient;
}

/**
 * Map from Fastlane's `produce` service name → App Store Connect
 * `capabilityType`. Ported 1:1 from `produce/lib/produce/service.rb`'s
 * `valid_services_for` list and `update` method, covering every service
 * that Fastlane supports.
 */
export const SERVICE_NAME_TO_CAPABILITY: Record<string, CapabilityType> = {
  access_wifi: "ACCESS_WIFI_INFORMATION",
  app_attest: "APP_ATTEST",
  // Fastlane uses singular `app_group` — see service.rb line 59 & 105.
  app_group: "APP_GROUPS",
  apple_pay: "APPLE_PAY",
  associated_domains: "ASSOCIATED_DOMAINS",
  auto_fill_credential: "AUTOFILL_CREDENTIAL_PROVIDER",
  car_play_audio_app: "CARPLAY_PLAYABLE_CONTENT",
  car_play_messaging_app: "CARPLAY_MESSAGING",
  car_play_navigation_app: "CARPLAY_NAVIGATION",
  car_play_voip_calling_app: "CARPLAY_VOIP",
  class_kit: "CLASSKIT",
  declared_age_range: "DECLARED_AGE_RANGE",
  icloud: "ICLOUD",
  critical_alerts: "CRITICAL_ALERTS",
  custom_network_protocol: "NETWORK_CUSTOM_PROTOCOL",
  data_protection: "DATA_PROTECTION",
  extended_virtual_address_space: "EXTENDED_VIRTUAL_ADDRESSING",
  file_provider_testing_mode: "FILEPROVIDER_TESTINGMODE",
  family_controls: "FAMILY_CONTROLS",
  fonts: "FONT_INSTALLATION",
  game_center: "GAME_CENTER",
  health_kit: "HEALTHKIT",
  hls_interstitial_preview: "HLS_INTERSTITIAL_PREVIEW",
  home_kit: "HOMEKIT",
  hotspot: "HOT_SPOT",
  hotspot_helper: "HOTSPOT_HELPER_MANAGED",
  in_app_purchase: "IN_APP_PURCHASE",
  inter_app_audio: "INTER_APP_AUDIO",
  low_latency_hls: "COREMEDIA_HLS_LOW_LATENCY",
  managed_associated_domains: "MDM_MANAGED_ASSOCIATED_DOMAINS",
  maps: "MAPS",
  multipath: "MULTIPATH",
  network_extension: "NETWORK_EXTENSIONS",
  nfc_tag_reading: "NFC_TAG_READING",
  personal_vpn: "PERSONAL_VPN",
  push_notification: "PUSH_NOTIFICATIONS",
  sign_in_with_apple: "APPLE_ID_AUTH",
  siri_kit: "SIRIKIT",
  system_extension: "SYSTEM_EXTENSION_INSTALL",
  user_management: "USER_MANAGEMENT",
  wallet: "WALLET",
  wireless_accessory: "WIRELESS_ACCESSORY_CONFIGURATION",
  // DriverKit IDs as the Developer Portal renamed them (fastlane c2d441687).
  driver_kit: "DRIVERKIT_PUBLIC",
  driver_kit_endpoint_security: "DRIVERKIT_ENDPOINT_SECURITY_PUB",
  driver_kit_family_hid_device: "DRIVERKIT_FAMILY_HIDDEVICE_PUB",
  driver_kit_family_networking: "DRIVERKIT_FAMILY_NETWORKING_PUB",
  driver_kit_family_serial: "DRIVERKIT_FAMILY_SERIAL_PUB",
  driver_kit_hid_event_service: "DRIVERKIT_FAMILY_HIDEVENTSERVICE_PUB",
  driver_kit_transport_hid: "DRIVERKIT_TRANSPORT_HID_PUB",
  multitasking_camera_access: "IPAD_CAMERA_MULTITASKING",
  sf_universal_link_api: "SFUNIVERSALLINK_API",
  vp9_decoder: "VP9_DECODER",
  music_kit: "MUSIC_KIT",
  shazam_kit: "SHAZAM_KIT",
  communication_notifications: "USERNOTIFICATIONS_COMMUNICATION",
  group_activities: "GROUP_ACTIVITIES",
  health_kit_estimate_recalibration: "HEALTHKIT_RECALIBRATE_ESTIMATES",
  time_sensitive_notifications: "USERNOTIFICATIONS_TIMESENSITIVE",
};

/**
 * Build the `settings` payload for a capability whose service value is
 * more than a plain boolean. Mirrors Fastlane's
 * `Produce::Service#build_settings_for` applied per-service.
 *
 * Returns `undefined` when the service doesn't carry settings or the
 * value is just `true`/`false`.
 */
export function buildCapabilitySettings(
  serviceName: string,
  value: string | boolean
): CapabilitySettingInput[] | undefined {
  if (value === true || value === false) return undefined;

  const wrap = (
    key: string,
    optionKey: string
  ): CapabilitySettingInput[] => [{ key, options: [{ key: optionKey }] }];

  switch (serviceName) {
    case "data_protection":
      switch (value) {
        case "complete":
          return wrap("DATA_PROTECTION_PERMISSION_LEVEL", "COMPLETE_PROTECTION");
        case "unlessopen":
          return wrap("DATA_PROTECTION_PERMISSION_LEVEL", "PROTECTED_UNLESS_OPEN");
        case "untilfirstauth":
          return wrap(
            "DATA_PROTECTION_PERMISSION_LEVEL",
            "PROTECTED_UNTIL_FIRST_USER_AUTH"
          );
        default:
          throw new Error(
            `Unknown value for data_protection: '${value}'. Valid values: 'complete', 'unlessopen', 'untilfirstauth'`
          );
      }
    case "icloud":
      switch (value) {
        case "xcode6_compatible":
          return wrap("ICLOUD_VERSION", "XCODE_6");
        case "xcode5_compatible":
          return wrap("ICLOUD_VERSION", "XCODE_5");
        default:
          throw new Error(
            `Unknown value for icloud: '${value}'. Valid values: 'xcode6_compatible', 'xcode5_compatible'`
          );
      }
    case "game_center":
      switch (value) {
        case "mac":
          return wrap("GAME_CENTER_SETTING", "GAME_CENTER_MAC");
        case "ios":
          return wrap("GAME_CENTER_SETTING", "GAME_CENTER_IOS");
        default:
          throw new Error(
            `Unknown value for game_center: '${value}'. Valid values: 'ios', 'mac'`
          );
      }
    case "sign_in_with_apple":
      return wrap("APPLE_ID_AUTH_APP_CONSENT", "PRIMARY_APP_CONSENT");
    default:
      return undefined;
  }
}

/**
 * Throw, before anything is changed, when a capability is not one the App
 * Store Connect API accepts. Apple refuses the others for an API key, which
 * used to fail half-way: after the bundle ID was registered and earlier
 * capabilities were enabled. fastlane b1bcabf79.
 */
export function assertApiCapabilities(capabilities: Array<{ name: string; type?: CapabilityType }>): void {
  const unknown = capabilities.filter((c) => !c.type).map((c) => c.name);
  const unsupported = capabilities
    .filter((c) => c.type && !ASC_API_CAPABILITY_TYPES.includes(c.type))
    .map((c) => c.name);
  const problems: string[] = [];
  if (unknown.length > 0) {
    problems.push(`Unknown service(s): '${unknown.join("', '")}'.`);
  }
  if (unsupported.length > 0) {
    problems.push(
      `Cannot modify '${unsupported.join("', '")}' via the App Store Connect API key — these capabilities are not in the App Store Connect API (spec 4.6.1) and require a username/password login session.`
    );
  }
  if (problems.length > 0) {
    throw new Error(`${problems.join(" ")} Nothing was changed.`);
  }
}

export async function registerBundleId(options: {
  client: AppStoreConnectClient;
  identifier: string;
  name: string;
  platform?: BundleIdPlatform;
}): Promise<BundleId> {
  // Check if already exists (idempotent)
  const existing = await options.client.bundleIds.find(options.identifier);
  if (existing) return existing;

  return options.client.bundleIds.create({
    identifier: options.identifier,
    name: options.name,
    platform: options.platform ?? "IOS",
  });
}

export async function addCapability(options: {
  client: AppStoreConnectClient;
  bundleIdId: string;
  capabilityType: CapabilityType;
  settings?: CapabilitySettingInput[];
}): Promise<void> {
  await options.client.capabilities.enable({
    bundleIdId: options.bundleIdId,
    capabilityType: options.capabilityType,
    settings: options.settings,
  });
}

export async function removeCapability(options: {
  client: AppStoreConnectClient;
  capabilityId: string;
}): Promise<void> {
  await options.client.capabilities.disable(options.capabilityId);
}

export async function listCapabilities(options: {
  client: AppStoreConnectClient;
  bundleIdId: string;
}) {
  return options.client.capabilities.listForBundleId(options.bundleIdId);
}

export async function enableServices(options: {
  client: AppStoreConnectClient;
  bundleIdId: string;
  /**
   * Service names (Fastlane style, e.g. `data_protection`, `icloud`).
   * Pass either a plain list of names or a record of name → value, where
   * the value either is `true` or one of the per-service variants handled
   * by `buildCapabilitySettings`.
   */
  services: string[] | Record<string, string | boolean>;
}): Promise<void> {
  const entries: Array<[string, string | boolean]> = Array.isArray(
    options.services
  )
    ? options.services.map((s) => [s, true])
    : Object.entries(options.services);

  const toEnable = entries.filter(([, value]) => value !== false);
  // Validate every request (names, API support, setting values) first, so a
  // bad one fails before any capability is changed.
  assertApiCapabilities(
    toEnable.map(([service]) => ({ name: service, type: SERVICE_NAME_TO_CAPABILITY[service] }))
  );
  const planned = toEnable.map(([service, value]) => ({
    capType: SERVICE_NAME_TO_CAPABILITY[service],
    settings: buildCapabilitySettings(service, value),
  }));

  for (const { capType, settings } of planned) {
    await addCapability({
      client: options.client,
      bundleIdId: options.bundleIdId,
      capabilityType: capType,
      settings,
    });
  }
}

export async function associateAppGroups(options: {
  portalClient: PortalClient;
  bundleIdId: string;
  appGroups: Array<{ name: string; identifier: string }>;
}): Promise<void> {
  if (!options.appGroups?.length) return;

  // Enable the App Groups capability on the App ID once, then associate all
  // requested groups in a single declarative call. Apple's internal group
  // handle comes back under `applicationGroup` (Spaceship's app_group_id) —
  // NOT the human `group.com.…` identifier, which association rejects.
  await options.portalClient.enableAppGroups(options.bundleIdId).catch(() => {});

  const existing = await options.portalClient.listAppGroups();
  const appGroupIds: string[] = [];
  for (const group of options.appGroups) {
    let record = existing.find((ag: any) => ag.identifier === group.identifier);
    if (!record) {
      record = await options.portalClient.createAppGroup({
        name: group.name,
        identifier: group.identifier,
      });
    }
    const id =
      record?.applicationGroup ?? record?.applicationGroupId ?? record?.appGroupId ?? record?.id;
    if (id) appGroupIds.push(id);
  }

  if (appGroupIds.length) {
    await options.portalClient.assignAppGroups({
      appIdId: options.bundleIdId,
      appGroupIds,
    });
  }
}

export async function createApp(options: ProduceOptions): Promise<App> {
  // Refuse capabilities the API can't set before registering anything.
  if (options.enableServices?.length) {
    assertApiCapabilities(options.enableServices.map((type) => ({ name: type, type })));
  }

  // Check if app already exists
  const existing = await options.client.apps.findByBundleId(options.bundleIdentifier);
  if (existing) return existing;

  // Register bundle ID
  const bundleId = await registerBundleId({
    client: options.client,
    identifier: options.bundleIdentifier,
    name: options.appName,
    platform: options.platform,
  });

  // Enable services
  if (options.enableServices) {
    for (const service of options.enableServices) {
      await addCapability({
        client: options.client,
        bundleIdId: bundleId.id,
        capabilityType: service,
      });
    }
  }

  // Create/associate app groups (requires PortalClient with Apple ID session)
  if (options.appGroups?.length && options.portalClient) {
    await associateAppGroups({
      portalClient: options.portalClient,
      bundleIdId: bundleId.id,
      appGroups: options.appGroups,
    });
  }

  // Create app on App Store Connect
  return options.client.apps.create({
    bundleIdentifier: options.bundleIdentifier,
    bundleIdId: bundleId.id,
    appName: options.appName,
    sku: options.sku ?? `${options.bundleIdentifier}.${Date.now()}`,
    primaryLocale: options.primaryLocale,
  });
}
