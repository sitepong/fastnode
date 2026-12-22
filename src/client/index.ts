import { TokenManager } from "./auth.js";
import { RequestClient } from "./request.js";
import type { AppStoreConnectConfig, ListParams, RequestOptions } from "./types.js";
import { CertificatesResource } from "../resources/certificates.js";
import { ProfilesResource } from "../resources/profiles.js";
import { PassTypeIdsResource } from "../resources/pass-type-ids.js";
import { MerchantIdsResource } from "../resources/merchant-ids.js";
import { BundleIdsResource } from "../resources/bundle-ids.js";
import { DevicesResource } from "../resources/devices.js";
import { AppsResource } from "../resources/apps.js";
import { BuildsResource } from "../resources/builds.js";
import { BetaGroupsResource } from "../resources/beta-groups.js";
import { CapabilitiesResource } from "../resources/capabilities.js";
import { AppStoreVersionsResource } from "../resources/app-store-versions.js";
import { AppScreenshotsResource } from "../resources/app-screenshots.js";
import { ReviewSubmissionsResource } from "../resources/review-submissions.js";
import { AppInfosResource } from "../resources/app-info.js";
import { AppInfoLocalizationsResource } from "../resources/app-info-localizations.js";
import { AppStoreReviewDetailsResource } from "../resources/app-store-review-details.js";
import { BetaTestersResource } from "../resources/beta-testers.js";
import { BetaAppReviewSubmissionsResource } from "../resources/beta-app-review-submissions.js";
import { BetaAppReviewDetailsResource } from "../resources/beta-app-review-details.js";
import { BetaInvitationsResource } from "../resources/beta-invitations.js";
import { BetaLicensesResource } from "../resources/beta-licenses.js";
import { AppPreviewsResource } from "../resources/app-previews.js";
import { AppPreviewSetsResource } from "../resources/app-preview-sets.js";
import { AppPricesResource } from "../resources/app-prices.js";
import { TerritoriesResource } from "../resources/territories.js";
import { AgeRatingDeclarationsResource } from "../resources/age-rating-declarations.js";
import { AppCategoriesResource } from "../resources/app-categories.js";
import { AppEncryptionDeclarationsResource } from "../resources/app-encryption-declarations.js";
import { IdfaDeclarationsResource } from "../resources/idfa-declarations.js";
import { PreReleaseVersionsResource } from "../resources/pre-release-versions.js";
import { ReviewSubmissionItemsResource } from "../resources/review-submission-items.js";
import { UsersResource } from "../resources/users.js";
import { UserInvitationsResource } from "../resources/user-invitations.js";
import { InAppPurchasesResource } from "../resources/in-app-purchases.js";
import { GameCenterDetailResource } from "../resources/game-center-detail.js";
import { XcodeMetricsResource } from "../resources/xcode-metrics.js";
import { AppAssetLibrariesResource } from "../resources/app-asset-libraries.js";
import {
  AppAssetLibraryImagesResource,
  AppAssetLibraryVideosResource,
} from "../resources/app-asset-library-assets.js";
import { AppAssetLibraryPlacementsResource } from "../resources/app-asset-library-placements.js";

export type { AppStoreConnectConfig, ListParams, RequestOptions };
export { TokenManager } from "./auth.js";
export type { TokenConfig } from "./auth.js";
export { RequestClient, AppStoreConnectError, RateLimitError } from "./request.js";
export type * from "./types.js";
export {
  loginWithAppleId,
  beginLogin,
  submitTwoFactorCode,
  requestSmsCode,
  checkPortalResponse,
  ProgramLicenseAgreementError,
} from "./apple-session.js";
export type {
  AppleSessionConfig,
  AppleSession,
  ContractMessage,
  PendingLogin,
  TwoFactorChallenge,
  BeginLoginResult,
} from "./apple-session.js";
export {
  signInWithAppleId,
  loadAppleSession,
  saveAppleSession,
  clearAppleSession,
  lastAppleId,
  sessionDir,
} from "./session-store.js";
export { PortalClient } from "./portal.js";
export { IrisClient, IrisAuthError } from "./iris.js";
export type { IrisApiKey, ApiKeyRole } from "./iris.js";

export class AppStoreConnectClient {
  readonly http: RequestClient;

  readonly certificates: CertificatesResource;
  readonly profiles: ProfilesResource;
  readonly passTypeIds: PassTypeIdsResource;
  readonly merchantIds: MerchantIdsResource;
  readonly bundleIds: BundleIdsResource;
  readonly devices: DevicesResource;
  readonly apps: AppsResource;
  readonly builds: BuildsResource;
  readonly betaGroups: BetaGroupsResource;
  readonly capabilities: CapabilitiesResource;
  readonly appStoreVersions: AppStoreVersionsResource;
  readonly appScreenshots: AppScreenshotsResource;
  readonly reviewSubmissions: ReviewSubmissionsResource;
  readonly appInfos: AppInfosResource;
  readonly appInfoLocalizations: AppInfoLocalizationsResource;
  readonly appStoreReviewDetails: AppStoreReviewDetailsResource;
  readonly betaTesters: BetaTestersResource;
  readonly betaAppReviewSubmissions: BetaAppReviewSubmissionsResource;
  readonly betaAppReviewDetails: BetaAppReviewDetailsResource;
  readonly betaInvitations: BetaInvitationsResource;
  readonly betaLicenses: BetaLicensesResource;
  readonly appPreviews: AppPreviewsResource;
  readonly appPreviewSets: AppPreviewSetsResource;
  readonly appPrices: AppPricesResource;
  readonly territories: TerritoriesResource;
  readonly ageRatingDeclarations: AgeRatingDeclarationsResource;
  readonly appCategories: AppCategoriesResource;
  readonly appEncryptionDeclarations: AppEncryptionDeclarationsResource;
  readonly idfaDeclarations: IdfaDeclarationsResource;
  readonly preReleaseVersions: PreReleaseVersionsResource;
  readonly reviewSubmissionItems: ReviewSubmissionItemsResource;
  readonly users: UsersResource;
  readonly userInvitations: UserInvitationsResource;
  readonly inAppPurchases: InAppPurchasesResource;
  readonly gameCenterDetail: GameCenterDetailResource;
  readonly xcodeMetrics: XcodeMetricsResource;
  readonly appAssetLibraries: AppAssetLibrariesResource;
  readonly appAssetLibraryImages: AppAssetLibraryImagesResource;
  readonly appAssetLibraryVideos: AppAssetLibraryVideosResource;
  readonly appAssetLibraryPlacements: AppAssetLibraryPlacementsResource;

  constructor(config: AppStoreConnectConfig) {
    const tokenManager = new TokenManager({
      keyId: config.keyId,
      issuerId: config.issuerId,
      privateKey: config.privateKey,
      enterprise: config.enterprise,
      duration: config.tokenDuration,
    });
    this.http = new RequestClient(tokenManager, config.enterprise);

    this.certificates = new CertificatesResource(this.http);
    this.profiles = new ProfilesResource(this.http);
    this.passTypeIds = new PassTypeIdsResource(this.http);
    this.merchantIds = new MerchantIdsResource(this.http);
    this.bundleIds = new BundleIdsResource(this.http);
    this.devices = new DevicesResource(this.http);
    this.apps = new AppsResource(this.http);
    this.builds = new BuildsResource(this.http);
    this.betaGroups = new BetaGroupsResource(this.http);
    this.capabilities = new CapabilitiesResource(this.http);
    this.appStoreVersions = new AppStoreVersionsResource(this.http);
    this.appScreenshots = new AppScreenshotsResource(this.http);
    this.reviewSubmissions = new ReviewSubmissionsResource(this.http);
    this.appInfos = new AppInfosResource(this.http);
    this.appInfoLocalizations = new AppInfoLocalizationsResource(this.http);
    this.appStoreReviewDetails = new AppStoreReviewDetailsResource(this.http);
    this.betaTesters = new BetaTestersResource(this.http);
    this.betaAppReviewSubmissions = new BetaAppReviewSubmissionsResource(this.http);
    this.betaAppReviewDetails = new BetaAppReviewDetailsResource(this.http);
    this.betaInvitations = new BetaInvitationsResource(this.http);
    this.betaLicenses = new BetaLicensesResource(this.http);
    this.appPreviews = new AppPreviewsResource(this.http);
    this.appPreviewSets = new AppPreviewSetsResource(this.http);
    this.appPrices = new AppPricesResource(this.http);
    this.territories = new TerritoriesResource(this.http);
    this.ageRatingDeclarations = new AgeRatingDeclarationsResource(this.http);
    this.appCategories = new AppCategoriesResource(this.http);
    this.appEncryptionDeclarations = new AppEncryptionDeclarationsResource(this.http);
    this.idfaDeclarations = new IdfaDeclarationsResource(this.http);
    this.preReleaseVersions = new PreReleaseVersionsResource(this.http);
    this.reviewSubmissionItems = new ReviewSubmissionItemsResource(this.http);
    this.users = new UsersResource(this.http);
    this.userInvitations = new UserInvitationsResource(this.http);
    this.inAppPurchases = new InAppPurchasesResource(this.http);
    this.gameCenterDetail = new GameCenterDetailResource(this.http);
    this.xcodeMetrics = new XcodeMetricsResource(this.http);
    this.appAssetLibraries = new AppAssetLibrariesResource(this.http);
    this.appAssetLibraryImages = new AppAssetLibraryImagesResource(this.http);
    this.appAssetLibraryVideos = new AppAssetLibraryVideosResource(this.http);
    this.appAssetLibraryPlacements = new AppAssetLibraryPlacementsResource(this.http);
  }

  async request<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.http.request<T>(path, options);
  }
}
