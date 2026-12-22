import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import type { BundleId, App } from "../../src/types/index.js";

import {
  registerBundleId,
  addCapability,
  removeCapability,
  listCapabilities,
  enableServices,
  createApp,
  SERVICE_NAME_TO_CAPABILITY,
} from "../../src/produce/index.js";

function makeBundleId(
  id: string,
  identifier: string,
  platform: "IOS" | "MAC_OS" | "UNIVERSAL" = "IOS"
): BundleId {
  return {
    id,
    type: "bundleIds",
    attributes: {
      identifier,
      name: "Test App",
      seedId: "SEED123",
      platform,
    },
  };
}

function makeApp(id: string, bundleId: string): App {
  return {
    id,
    type: "apps",
    attributes: {
      name: "Test App",
      bundleId,
      sku: "com.test.app.123",
      primaryLocale: "en-US",
      removed: false,
      isAAG: false,
      availableInNewTerritories: true,
      contentRightsDeclaration: null,
    },
  };
}

function createMockClient() {
  return {
    certificates: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      revoke: vi.fn(),
    },
    profiles: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    bundleIds: {
      find: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      get: vi.fn(),
    },
    devices: { list: vi.fn().mockResolvedValue([]) },
    apps: {
      findByBundleId: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue(makeApp("app-1", "com.test.app")),
    },
    capabilities: {
      enable: vi.fn().mockResolvedValue(undefined),
      disable: vi.fn().mockResolvedValue(undefined),
      listForBundleId: vi.fn().mockResolvedValue([]),
    },
    http: {
      post: vi.fn().mockResolvedValue({
        data: makeApp("app-1", "com.test.app"),
      }),
    },
  } as unknown as AppStoreConnectClient;
}

describe("produce module", () => {
  let client: AppStoreConnectClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = createMockClient();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // SERVICE_NAME_TO_CAPABILITY mapping
  // ──────────────────────────────────────────────────────────────────────────
  describe("SERVICE_NAME_TO_CAPABILITY", () => {
    it("contains all expected service mappings", () => {
      // Core mappings (Fastlane-compatible names)
      expect(SERVICE_NAME_TO_CAPABILITY.app_group).toBe("APP_GROUPS");
      expect(SERVICE_NAME_TO_CAPABILITY.apple_pay).toBe("APPLE_PAY");
      expect(SERVICE_NAME_TO_CAPABILITY.associated_domains).toBe(
        "ASSOCIATED_DOMAINS"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.auto_fill_credential).toBe(
        "AUTOFILL_CREDENTIAL_PROVIDER"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.data_protection).toBe(
        "DATA_PROTECTION"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.game_center).toBe("GAME_CENTER");
      expect(SERVICE_NAME_TO_CAPABILITY.health_kit).toBe("HEALTHKIT");
      expect(SERVICE_NAME_TO_CAPABILITY.home_kit).toBe("HOMEKIT");
      expect(SERVICE_NAME_TO_CAPABILITY.hotspot).toBe("HOT_SPOT");
      expect(SERVICE_NAME_TO_CAPABILITY.icloud).toBe("ICLOUD");
      expect(SERVICE_NAME_TO_CAPABILITY.in_app_purchase).toBe(
        "IN_APP_PURCHASE"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.inter_app_audio).toBe(
        "INTER_APP_AUDIO"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.maps).toBe("MAPS");
      expect(SERVICE_NAME_TO_CAPABILITY.multipath).toBe("MULTIPATH");
      expect(SERVICE_NAME_TO_CAPABILITY.network_extension).toBe(
        "NETWORK_EXTENSIONS"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.nfc_tag_reading).toBe(
        "NFC_TAG_READING"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.personal_vpn).toBe("PERSONAL_VPN");
      expect(SERVICE_NAME_TO_CAPABILITY.push_notification).toBe(
        "PUSH_NOTIFICATIONS"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.siri_kit).toBe("SIRIKIT");
      expect(SERVICE_NAME_TO_CAPABILITY.wallet).toBe("WALLET");
      expect(SERVICE_NAME_TO_CAPABILITY.wireless_accessory).toBe(
        "WIRELESS_ACCESSORY_CONFIGURATION"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.access_wifi).toBe(
        "ACCESS_WIFI_INFORMATION"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.class_kit).toBe("CLASSKIT");
      expect(SERVICE_NAME_TO_CAPABILITY.sign_in_with_apple).toBe(
        "APPLE_ID_AUTH"
      );

      // Newly ported mappings (per fastlane produce/lib/produce/service.rb)
      expect(SERVICE_NAME_TO_CAPABILITY.music_kit).toBe("MUSIC_KIT");
      expect(SERVICE_NAME_TO_CAPABILITY.shazam_kit).toBe("SHAZAM_KIT");
      expect(SERVICE_NAME_TO_CAPABILITY.critical_alerts).toBe(
        "CRITICAL_ALERTS"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.family_controls).toBe(
        "FAMILY_CONTROLS"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.declared_age_range).toBe(
        "DECLARED_AGE_RANGE"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.driver_kit).toBe("DRIVERKIT_PUBLIC");
      expect(SERVICE_NAME_TO_CAPABILITY.car_play_audio_app).toBe(
        "CARPLAY_PLAYABLE_CONTENT"
      );
      expect(SERVICE_NAME_TO_CAPABILITY.car_play_messaging_app).toBe(
        "CARPLAY_MESSAGING"
      );
    });

    it("has all 58 Fastlane-documented service mappings", () => {
      expect(Object.keys(SERVICE_NAME_TO_CAPABILITY)).toHaveLength(58);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // registerBundleId
  // ──────────────────────────────────────────────────────────────────────────
  describe("registerBundleId", () => {
    it("returns existing bundle ID when already registered (idempotent)", async () => {
      const existing = makeBundleId("bid-1", "com.test.app");
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        existing
      );

      const result = await registerBundleId({
        client,
        identifier: "com.test.app",
        name: "Test App",
      });

      expect(result.id).toBe("bid-1");
      expect(client.bundleIds.create).not.toHaveBeenCalled();
    });

    it("creates new bundle ID when not found", async () => {
      const newBundleId = makeBundleId("bid-new", "com.test.app");
      (client.bundleIds.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        newBundleId
      );

      const result = await registerBundleId({
        client,
        identifier: "com.test.app",
        name: "Test App",
      });

      expect(result.id).toBe("bid-new");
      expect(client.bundleIds.create).toHaveBeenCalledWith({
        identifier: "com.test.app",
        name: "Test App",
        platform: "IOS",
      });
    });

    it("uses custom platform when provided", async () => {
      const newBundleId = makeBundleId("bid-new", "com.test.app", "MAC_OS");
      (client.bundleIds.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        newBundleId
      );

      await registerBundleId({
        client,
        identifier: "com.test.app",
        name: "Test App",
        platform: "MAC_OS",
      });

      expect(client.bundleIds.create).toHaveBeenCalledWith({
        identifier: "com.test.app",
        name: "Test App",
        platform: "MAC_OS",
      });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // addCapability
  // ──────────────────────────────────────────────────────────────────────────
  describe("addCapability", () => {
    it("delegates to client.capabilities.enable", async () => {
      await addCapability({
        client,
        bundleIdId: "bid-1",
        capabilityType: "PUSH_NOTIFICATIONS",
      });

      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "PUSH_NOTIFICATIONS",
        settings: undefined,
      });
    });

    it("passes settings when provided", async () => {
      const settings = [
        {
          key: "DATA_PROTECTION_PERMISSION_LEVEL",
          options: [{ key: "COMPLETE_PROTECTION" }],
        },
      ];

      await addCapability({
        client,
        bundleIdId: "bid-1",
        capabilityType: "DATA_PROTECTION",
        settings,
      });

      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "DATA_PROTECTION",
        settings,
      });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // removeCapability
  // ──────────────────────────────────────────────────────────────────────────
  describe("removeCapability", () => {
    it("delegates to client.capabilities.disable", async () => {
      await removeCapability({
        client,
        capabilityId: "cap-123",
      });

      expect(client.capabilities.disable).toHaveBeenCalledWith("cap-123");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // listCapabilities
  // ──────────────────────────────────────────────────────────────────────────
  describe("listCapabilities", () => {
    it("delegates to client.capabilities.listForBundleId", async () => {
      await listCapabilities({
        client,
        bundleIdId: "bid-1",
      });

      expect(client.capabilities.listForBundleId).toHaveBeenCalledWith("bid-1");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // enableServices
  // ──────────────────────────────────────────────────────────────────────────
  describe("enableServices", () => {
    it("enables multiple services via the capability map", async () => {
      await enableServices({
        client,
        bundleIdId: "bid-1",
        services: ["push_notification", "icloud", "game_center"],
      });

      expect(client.capabilities.enable).toHaveBeenCalledTimes(3);
      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "PUSH_NOTIFICATIONS",
        settings: undefined,
      });
      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "ICLOUD",
        settings: undefined,
      });
      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "GAME_CENTER",
        settings: undefined,
      });
    });

    it("refuses unknown service names before changing anything", async () => {
      await expect(
        enableServices({
          client,
          bundleIdId: "bid-1",
          services: ["push_notification", "unknown_service", "game_center"],
        })
      ).rejects.toThrow("Unknown service(s): 'unknown_service'");

      expect(client.capabilities.enable).not.toHaveBeenCalled();
    });

    it("refuses capabilities outside the API's CapabilityType before changing anything (fastlane b1bcabf79)", async () => {
      await expect(
        enableServices({
          client,
          bundleIdId: "bid-1",
          services: ["push_notification", "app_attest", "driver_kit", "icloud"],
        })
      ).rejects.toThrow(
        "Cannot modify 'app_attest', 'driver_kit' via the App Store Connect API key"
      );
      expect(client.capabilities.enable).not.toHaveBeenCalled();
    });

    it("validates setting values before enabling anything", async () => {
      await expect(
        enableServices({
          client,
          bundleIdId: "bid-1",
          services: { push_notification: true, data_protection: "bogus" },
        })
      ).rejects.toThrow("Unknown value for data_protection");
      expect(client.capabilities.enable).not.toHaveBeenCalled();
    });

    it("skips services set to false without validating them", async () => {
      await enableServices({
        client,
        bundleIdId: "bid-1",
        services: { push_notification: true, app_attest: false },
      });
      expect(client.capabilities.enable).toHaveBeenCalledTimes(1);
    });

    it("handles empty services array", async () => {
      await enableServices({
        client,
        bundleIdId: "bid-1",
        services: [],
      });

      expect(client.capabilities.enable).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // createApp
  // ──────────────────────────────────────────────────────────────────────────
  describe("createApp", () => {
    it("refuses capabilities the API can't set before registering anything", async () => {
      await expect(
        createApp({
          client,
          bundleIdentifier: "com.test.app",
          appName: "Test App",
          enableServices: ["PUSH_NOTIFICATIONS", "DRIVERKIT_PUBLIC", "FAMILY_CONTROLS"],
        })
      ).rejects.toThrow("Cannot modify 'DRIVERKIT_PUBLIC', 'FAMILY_CONTROLS'");

      expect(client.apps.findByBundleId).not.toHaveBeenCalled();
      expect(client.bundleIds.create).not.toHaveBeenCalled();
      expect(client.capabilities.enable).not.toHaveBeenCalled();
      expect(client.apps.create).not.toHaveBeenCalled();
    });

    it("returns existing app when it already exists", async () => {
      const existingApp = makeApp("app-existing", "com.test.app");
      (
        client.apps.findByBundleId as ReturnType<typeof vi.fn>
      ).mockResolvedValue(existingApp);

      const result = await createApp({
        client,
        bundleIdentifier: "com.test.app",
        appName: "Test App",
      });

      expect(result.id).toBe("app-existing");
      expect(client.bundleIds.find).not.toHaveBeenCalled();
      expect(client.http.post).not.toHaveBeenCalled();
    });

    it("creates app with full flow: register bundle, enable services, create app", async () => {
      const bundleId = makeBundleId("bid-1", "com.test.app");
      (client.bundleIds.find as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(null) // first call from registerBundleId
        .mockResolvedValue(null);
      (client.bundleIds.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        bundleId
      );

      const result = await createApp({
        client,
        bundleIdentifier: "com.test.app",
        appName: "Test App",
        enableServices: ["PUSH_NOTIFICATIONS", "GAME_CENTER"],
      });

      // Registered bundle ID
      expect(client.bundleIds.create).toHaveBeenCalledWith({
        identifier: "com.test.app",
        name: "Test App",
        platform: "IOS",
      });

      // Enabled services
      expect(client.capabilities.enable).toHaveBeenCalledTimes(2);
      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "PUSH_NOTIFICATIONS",
        settings: undefined,
      });
      expect(client.capabilities.enable).toHaveBeenCalledWith({
        bundleIdId: "bid-1",
        capabilityType: "GAME_CENTER",
        settings: undefined,
      });

      // Created app
      expect(client.apps.create).toHaveBeenCalledWith(
        expect.objectContaining({
          bundleIdentifier: "com.test.app",
          bundleIdId: "bid-1",
          appName: "Test App",
        })
      );

      expect(result.id).toBe("app-1");
    });

    it("uses custom sku and primaryLocale when provided", async () => {
      const bundleId = makeBundleId("bid-1", "com.test.app");
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        bundleId
      );

      await createApp({
        client,
        bundleIdentifier: "com.test.app",
        appName: "Test App",
        sku: "CUSTOM_SKU",
        primaryLocale: "ja",
      });

      expect(client.apps.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sku: "CUSTOM_SKU",
          primaryLocale: "ja",
        })
      );
    });

    it("uses custom platform when provided", async () => {
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
        null
      );
      const bundleId = makeBundleId("bid-1", "com.test.app", "MAC_OS");
      (client.bundleIds.create as ReturnType<typeof vi.fn>).mockResolvedValue(
        bundleId
      );

      await createApp({
        client,
        bundleIdentifier: "com.test.app",
        appName: "Test App",
        platform: "MAC_OS",
      });

      expect(client.bundleIds.create).toHaveBeenCalledWith({
        identifier: "com.test.app",
        name: "Test App",
        platform: "MAC_OS",
      });
    });

    it("skips enableServices when not provided", async () => {
      const bundleId = makeBundleId("bid-1", "com.test.app");
      (client.bundleIds.find as ReturnType<typeof vi.fn>).mockResolvedValue(
        bundleId
      );

      await createApp({
        client,
        bundleIdentifier: "com.test.app",
        appName: "Test App",
      });

      expect(client.capabilities.enable).not.toHaveBeenCalled();
    });
  });

  describe("DriverKit capability IDs (fastlane c2d441687)", () => {
    it("maps every DriverKit service to the renamed portal ID", () => {
      expect({
        driver_kit: SERVICE_NAME_TO_CAPABILITY.driver_kit,
        driver_kit_endpoint_security: SERVICE_NAME_TO_CAPABILITY.driver_kit_endpoint_security,
        driver_kit_family_hid_device: SERVICE_NAME_TO_CAPABILITY.driver_kit_family_hid_device,
        driver_kit_family_networking: SERVICE_NAME_TO_CAPABILITY.driver_kit_family_networking,
        driver_kit_family_serial: SERVICE_NAME_TO_CAPABILITY.driver_kit_family_serial,
        driver_kit_hid_event_service: SERVICE_NAME_TO_CAPABILITY.driver_kit_hid_event_service,
        driver_kit_transport_hid: SERVICE_NAME_TO_CAPABILITY.driver_kit_transport_hid,
      }).toEqual({
        driver_kit: "DRIVERKIT_PUBLIC",
        driver_kit_endpoint_security: "DRIVERKIT_ENDPOINT_SECURITY_PUB",
        driver_kit_family_hid_device: "DRIVERKIT_FAMILY_HIDDEVICE_PUB",
        driver_kit_family_networking: "DRIVERKIT_FAMILY_NETWORKING_PUB",
        driver_kit_family_serial: "DRIVERKIT_FAMILY_SERIAL_PUB",
        driver_kit_hid_event_service: "DRIVERKIT_FAMILY_HIDEVENTSERVICE_PUB",
        driver_kit_transport_hid: "DRIVERKIT_TRANSPORT_HID_PUB",
      });
    });
  });

  describe("ASC_API_CAPABILITY_TYPES", () => {
    it("has the API's 28 types, and agrees with fastlane's list of services an API key can't set", async () => {
      const { ASC_API_CAPABILITY_TYPES } = await import("../../src/types/enums.js");
      expect(ASC_API_CAPABILITY_TYPES).toHaveLength(28);
      // fastlane's PORTAL_UNSUPPORTED_SERVICES (b1bcabf79), where fastnode maps them.
      const portalOnly = [
        "app_attest", "car_play_audio_app", "car_play_messaging_app", "car_play_navigation_app",
        "car_play_voip_calling_app", "communication_notifications", "critical_alerts", "declared_age_range",
        "driver_kit", "driver_kit_endpoint_security", "driver_kit_family_hid_device", "driver_kit_family_networking",
        "driver_kit_family_serial", "driver_kit_hid_event_service", "driver_kit_transport_hid",
        "extended_virtual_address_space", "family_controls", "file_provider_testing_mode", "fonts", "group_activities",
        "health_kit_estimate_recalibration", "hls_interstitial_preview", "hotspot_helper", "managed_associated_domains",
        "multitasking_camera_access", "music_kit", "sf_universal_link_api", "shazam_kit", "time_sensitive_notifications",
        "vp9_decoder",
      ];
      for (const [service, type] of Object.entries(SERVICE_NAME_TO_CAPABILITY)) {
        expect(ASC_API_CAPABILITY_TYPES.includes(type), service).toBe(!portalOnly.includes(service));
      }
    });
  });
});
