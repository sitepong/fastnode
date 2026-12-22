// ── Certificate Types ──────────────────────────────────────────────────────

export type CertificateType =
  | "DEVELOPMENT"
  | "DISTRIBUTION"
  | "IOS_DEVELOPMENT"
  | "IOS_DISTRIBUTION"
  | "MAC_APP_DISTRIBUTION"
  | "MAC_INSTALLER_DISTRIBUTION"
  | "MAC_APP_DEVELOPMENT"
  | "DEVELOPER_ID_KEXT"
  | "DEVELOPER_ID_APPLICATION"
  | "DEVELOPER_ID_APPLICATION_G2"
  | "DEVELOPER_ID_INSTALLER"
  // Linked to a pass type ID / merchant ID (fastlane e8f88a605).
  | "PASS_TYPE_ID"
  | "PASS_TYPE_ID_WITH_NFC"
  | "APPLE_PAY"
  | "APPLE_PAY_MERCHANT_IDENTITY";

// ── Profile Types ──────────────────────────────────────────────────────────

export type ProfileType =
  | "IOS_APP_DEVELOPMENT"
  | "IOS_APP_STORE"
  | "IOS_APP_ADHOC"
  | "IOS_APP_INHOUSE"
  | "MAC_APP_DEVELOPMENT"
  | "MAC_APP_STORE"
  | "MAC_APP_DIRECT"
  | "MAC_APP_INHOUSE"
  | "MAC_CATALYST_APP_DEVELOPMENT"
  | "MAC_CATALYST_APP_STORE"
  | "MAC_CATALYST_APP_DIRECT"
  | "MAC_CATALYST_APP_INHOUSE"
  | "TVOS_APP_DEVELOPMENT"
  | "TVOS_APP_STORE"
  | "TVOS_APP_ADHOC"
  | "TVOS_APP_INHOUSE";

export type ProfileState = "ACTIVE" | "INVALID";

// ── Platform ───────────────────────────────────────────────────────────────

export type Platform = "IOS" | "MAC_OS" | "TVOS" | "XROS";

export type BundleIdPlatform = "IOS" | "MAC_OS" | "UNIVERSAL";

// ── Device ─────────────────────────────────────────────────────────────────

export type DeviceClass =
  | "APPLE_WATCH"
  | "IPAD"
  | "IPHONE"
  | "IPOD"
  | "APPLE_TV"
  | "MAC"
  | "APPLE_SILICON_MAC"
  | "INTEL_MAC"
  | "APPLE_VISION_PRO";

export type DeviceStatus = "ENABLED" | "DISABLED";

// ── Capabilities ───────────────────────────────────────────────────────────

export type CapabilityType =
  | "ICLOUD"
  | "IN_APP_PURCHASE"
  | "GAME_CENTER"
  | "PUSH_NOTIFICATIONS"
  | "WALLET"
  | "INTER_APP_AUDIO"
  | "MAPS"
  | "ASSOCIATED_DOMAINS"
  | "PERSONAL_VPN"
  | "APP_GROUPS"
  | "HEALTHKIT"
  | "HOMEKIT"
  | "WIRELESS_ACCESSORY_CONFIGURATION"
  | "APPLE_PAY"
  | "DATA_PROTECTION"
  | "SIRIKIT"
  | "NETWORK_EXTENSIONS"
  | "MULTIPATH"
  | "HOT_SPOT"
  | "NFC_TAG_READING"
  | "CLASSKIT"
  | "AUTOFILL_CREDENTIAL_PROVIDER"
  | "ACCESS_WIFI_INFORMATION"
  | "NETWORK_CUSTOM_PROTOCOL"
  | "COREMEDIA_HLS_LOW_LATENCY"
  | "SYSTEM_EXTENSION_INSTALL"
  | "USER_MANAGEMENT"
  | "APPLE_ID_AUTH"
  | "MARZIPAN"
  | "DRIVERKIT_PUBLIC"
  | "USERNOTIFICATIONS_COMMUNICATION"
  | "GROUP_ACTIVITIES"
  | "HEALTHKIT_RECALIBRATE_ESTIMATES"
  | "CARPLAY_PLAYABLE_CONTENT"
  // Additional capabilities from Fastlane's BundleIdCapability::Type
  | "APP_ATTEST"
  | "EXTENDED_VIRTUAL_ADDRESSING"
  | "FAMILY_CONTROLS"
  | "FILEPROVIDER_TESTINGMODE"
  | "FONT_INSTALLATION"
  | "HLS_INTERSTITIAL_PREVIEW"
  | "MDM_MANAGED_ASSOCIATED_DOMAINS"
  | "MUSIC_KIT"
  | "SHAZAM_KIT"
  | "USERNOTIFICATIONS_TIMESENSITIVE"
  | "CARPLAY_MESSAGING"
  | "CARPLAY_NAVIGATION"
  | "CARPLAY_VOIP"
  | "CRITICAL_ALERTS"
  | "HOTSPOT_HELPER_MANAGED"
  // The Developer Portal renamed the DriverKit capabilities and refuses the
  // old IDs (fastlane c2d441687, #30702): DRIVERKIT is DRIVERKIT_PUBLIC above.
  | "DRIVERKIT_ENDPOINT_SECURITY_PUB"
  | "DRIVERKIT_FAMILY_HIDDEVICE_PUB"
  | "DRIVERKIT_FAMILY_NETWORKING_PUB"
  | "DRIVERKIT_FAMILY_SERIAL_PUB"
  | "DRIVERKIT_FAMILY_HIDEVENTSERVICE_PUB"
  | "DRIVERKIT_TRANSPORT_HID_PUB"
  | "IPAD_CAMERA_MULTITASKING"
  | "SFUNIVERSALLINK_API"
  | "VP9_DECODER"
  | "DECLARED_AGE_RANGE";

/**
 * The 28 values of the App Store Connect API's own `CapabilityType` enum
 * (spec 4.6.1). An API key can enable only these; every other capability
 * above needs an Apple ID (portal) session. fastlane b1bcabf79.
 */
export const ASC_API_CAPABILITY_TYPES: readonly CapabilityType[] = [
  "ICLOUD",
  "IN_APP_PURCHASE",
  "GAME_CENTER",
  "PUSH_NOTIFICATIONS",
  "WALLET",
  "INTER_APP_AUDIO",
  "MAPS",
  "ASSOCIATED_DOMAINS",
  "PERSONAL_VPN",
  "APP_GROUPS",
  "HEALTHKIT",
  "HOMEKIT",
  "WIRELESS_ACCESSORY_CONFIGURATION",
  "APPLE_PAY",
  "DATA_PROTECTION",
  "SIRIKIT",
  "NETWORK_EXTENSIONS",
  "MULTIPATH",
  "HOT_SPOT",
  "NFC_TAG_READING",
  "CLASSKIT",
  "AUTOFILL_CREDENTIAL_PROVIDER",
  "ACCESS_WIFI_INFORMATION",
  "NETWORK_CUSTOM_PROTOCOL",
  "COREMEDIA_HLS_LOW_LATENCY",
  "SYSTEM_EXTENSION_INSTALL",
  "USER_MANAGEMENT",
  "APPLE_ID_AUTH",
];

/** Settings keys for capabilities that require extra configuration. */
export type CapabilitySettingsKey =
  | "ICLOUD_VERSION"
  | "DATA_PROTECTION_PERMISSION_LEVEL"
  | "APPLE_ID_AUTH_APP_CONSENT"
  | "GAME_CENTER_SETTING";

/** Option key values for capability settings. Mirrors BundleIdCapability::Options. */
export type CapabilityOptionKey =
  | "XCODE_5"
  | "XCODE_6"
  | "COMPLETE_PROTECTION"
  | "PROTECTED_UNLESS_OPEN"
  | "PROTECTED_UNTIL_FIRST_USER_AUTH"
  | "PRIMARY_APP_CONSENT"
  | "GAME_CENTER_MAC"
  | "GAME_CENTER_IOS";

// ── App ────────────────────────────────────────────────────────────────────

export type ContentRightsDeclaration =
  | "DOES_NOT_USE_THIRD_PARTY_CONTENT"
  | "USES_THIRD_PARTY_CONTENT";

// ── Build ──────────────────────────────────────────────────────────────────

export type BuildProcessingState =
  | "PROCESSING"
  | "FAILED"
  | "INVALID"
  | "VALID";

export type BetaReviewState =
  | "WAITING_FOR_REVIEW"
  | "IN_REVIEW"
  | "REJECTED"
  | "APPROVED";

// ── Export Method ──────────────────────────────────────────────────────────

export type ExportMethod =
  | "app-store-connect"
  | "release-testing"
  | "debugging"
  | "app-store"
  | "ad-hoc"
  | "development"
  | "enterprise"
  | "validation"
  | "package"
  | "developer-id"
  | "mac-application";

// ── App Store Version ──────────────────────────────────────────────────────

export type AppStoreVersionState =
  | "ACCEPTED"
  | "DEVELOPER_REJECTED"
  | "DEVELOPER_REMOVED_FROM_SALE"
  | "IN_REVIEW"
  | "INVALID_BINARY"
  | "METADATA_REJECTED"
  | "PENDING_APPLE_RELEASE"
  | "PENDING_CONTRACT"
  | "PENDING_DEVELOPER_RELEASE"
  | "PREPARE_FOR_SUBMISSION"
  | "PREORDER_READY_FOR_SALE"
  | "PROCESSING_FOR_APP_STORE"
  | "READY_FOR_REVIEW"
  | "READY_FOR_SALE"
  | "REJECTED"
  | "REMOVED_FROM_SALE"
  | "WAITING_FOR_EXPORT_COMPLIANCE"
  | "WAITING_FOR_REVIEW"
  | "REPLACED_WITH_NEW_VERSION"
  | "NOT_APPLICABLE";

export type ReleaseType = "MANUAL" | "AFTER_APPROVAL" | "SCHEDULED";

// ── App Asset Library (ASC API 4.5.1) ──────────────────────────────────────

export type AppAssetLibraryAssetCategory = "APP_SCREENSHOTS_AND_PREVIEWS" | "CREATIVE_ASSETS";

export type AppAssetLibraryMediaType = "IMAGE" | "VIDEO";

export type AppAssetLibraryPlacementType =
  | "APP_SCREENSHOT"
  | "IMESSAGE_APP_SCREENSHOT"
  | "APP_PREVIEW"
  | "PRODUCT_PAGE_HEADER_ASSET"
  | "APP_STORE_SEARCH_RESULTS_ASSET"
  | "SEARCH_RESULTS_ADS_ASSET"
  | "TODAY_TAB_ADS_ASSET"
  | "EVENT_CARD_ASSET"
  | "EVENT_DETAILS_PAGE_ASSET"
  | "RETENTION_MESSAGE_ASSET";

export type AppAssetLibraryAssetState =
  | "AWAITING_UPLOAD"
  | "UPLOAD_COMPLETE"
  | "FAILED"
  | "COMPLETE"
  | "PREPARE_FOR_SUBMISSION"
  | "READY_FOR_REVIEW"
  | "WAITING_FOR_REVIEW"
  | "IN_REVIEW"
  | "ACCEPTED"
  | "APPROVED"
  | "REJECTED"
  | "ARCHIVED";

export type AppAssetLibraryPlacementState =
  | "ASSET_PROCESSING"
  | "FAILED"
  | "PARENT_PREPARE_FOR_SUBMISSION"
  | "PARENT_READY_FOR_REVIEW"
  | "PARENT_WAITING_FOR_REVIEW"
  | "PARENT_IN_REVIEW"
  | "PARENT_APPROVED";

export type AppAssetLibraryFeature =
  | "APP_STORE_VERSIONS"
  | "CUSTOM_PRODUCT_PAGES"
  | "PRODUCT_PAGE_OPTIMIZATIONS"
  | "IN_APP_EVENTS"
  | "IN_APP_PURCHASES"
  | "SUBSCRIPTIONS"
  | "RETENTION_MESSAGING"
  | "GAME_CENTER"
  | "APP_CLIPS"
  | "APPLE_ADS";

export type AppAssetLibraryPlacementPlatform =
  | "IPHONE_APP_STORE"
  | "IPAD_APP_STORE"
  | "WATCH_APP_STORE"
  | "IMESSAGE_APP_STORE"
  | "VISION_PRO_APP_STORE"
  | "MAC_APP_STORE"
  | "TV_APP_STORE"
  | "ANY";
