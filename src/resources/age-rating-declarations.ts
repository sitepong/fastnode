import type { RequestClient } from "../client/request.js";
import type { JsonApiResource, JsonApiResponse } from "../client/types.js";

/** Frequency answers (spaceship AgeRatingDeclaration::Rating). */
export type AgeRatingFrequency =
  | "NONE"
  | "INFREQUENT"
  | "INFREQUENT_OR_MILD"
  | "FREQUENT"
  | "FREQUENT_OR_INTENSE";

/**
 * Mirrors fastlane spaceship's AgeRatingDeclaration model (fee990660,
 * cab05a5a3): frequency ratings, boolean questions, overrides and URL.
 */
export interface AgeRatingDeclarationAttributes {
  // Frequency ratings
  alcoholTobaccoOrDrugUseOrReferences?: AgeRatingFrequency | string | null;
  contests?: AgeRatingFrequency | string | null;
  gamblingSimulated?: AgeRatingFrequency | string | null;
  gunsOrOtherWeapons?: AgeRatingFrequency | string | null;
  horrorOrFearThemes?: AgeRatingFrequency | string | null;
  matureOrSuggestiveThemes?: AgeRatingFrequency | string | null;
  medicalOrTreatmentInformation?: AgeRatingFrequency | string | null;
  profanityOrCrudeHumor?: AgeRatingFrequency | string | null;
  sexualContentGraphicAndNudity?: AgeRatingFrequency | string | null;
  sexualContentOrNudity?: AgeRatingFrequency | string | null;
  violenceCartoonOrFantasy?: AgeRatingFrequency | string | null;
  violenceRealistic?: AgeRatingFrequency | string | null;
  violenceRealisticProlongedGraphicOrSadistic?: AgeRatingFrequency | string | null;

  // Yes/no questions
  advertising?: boolean | null;
  ageAssurance?: boolean | null;
  datingAndRelationships?: boolean | null;
  /** A boolean in Apple's current schema (it was a frequency rating before ASC API 1.3). */
  gambling?: boolean | null;
  healthOrWellnessTopics?: boolean | null;
  lootBox?: boolean | null;
  messagingAndChat?: boolean | null;
  parentalControls?: boolean | null;
  sharedLocation?: boolean | null;
  socialMedia?: boolean | null;
  socialMediaAgeRestricted?: boolean | null;
  unrestrictedWebAccess?: boolean | null;
  userGeneratedContent?: boolean | null;

  // Overrides
  ageRatingOverrideV2?: string | null;
  koreaAgeRatingOverride?: string | null;
  kidsAgeBand?: string | null;
  developerAgeRatingInfoUrl?: string | null;

  /** Deprecated as of App Store Connect API 1.3. */
  gamblingAndContests?: boolean | null;
  /** Deprecated: replaced by ageRatingOverrideV2. */
  seventeenPlus?: boolean | null;
}

export type AgeRatingDeclaration = JsonApiResource<
  "ageRatingDeclarations",
  AgeRatingDeclarationAttributes
>;

export class AgeRatingDeclarationsResource {
  constructor(private http: RequestClient) {}

  async get(id: string): Promise<AgeRatingDeclaration> {
    const response = await this.http.get<JsonApiResponse<AgeRatingDeclaration>>(
      `/v1/ageRatingDeclarations/${id}`
    );
    return response.data;
  }

  async update(
    id: string,
    attributes: Partial<AgeRatingDeclarationAttributes>
  ): Promise<AgeRatingDeclaration> {
    const response = await this.http.patch<
      JsonApiResponse<AgeRatingDeclaration>
    >(`/v1/ageRatingDeclarations/${id}`, {
      data: { type: "ageRatingDeclarations", id, attributes },
    });
    return response.data;
  }
}
