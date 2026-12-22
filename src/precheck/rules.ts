export interface RuleResult {
  passed: boolean;
  message: string;
}

/**
 * Rule metadata attached as properties of each rule function. Mirrors
 * Fastlane precheck's `Rule` class attributes (rule.rb, line ~5+).
 *
 * `supportedFields` lists metadata field names this rule applies to. A
 * `null` value means the rule applies to every field (Fastlane's default
 * `supported_fields_symbol_set` return of `nil`).
 */
export interface RuleMetadata {
  key: string;
  envName: string;
  friendlyName: string;
  description: string;
  supportedFields: readonly string[] | null;
}

export type Rule = ((text: string) => RuleResult) & { metadata: RuleMetadata };

function defineRule(
  metadata: RuleMetadata,
  fn: (text: string) => RuleResult
): Rule {
  const rule = fn as Rule;
  rule.metadata = metadata;
  return rule;
}

function createWordMatchRule(
  metadata: RuleMetadata,
  words: string[]
): Rule {
  const lower = words.map((w) => w.toLowerCase());
  return defineRule(metadata, (text: string): RuleResult => {
    const textLower = text.toLowerCase();
    for (const word of lower) {
      if (textLower.includes(word)) {
        return {
          passed: false,
          message: `${metadata.friendlyName}: found "${word}"`,
        };
      }
    }
    return { passed: true, message: "" };
  });
}

export const negativeAppleSentiment = createWordMatchRule(
  {
    key: "negative_apple_sentiment",
    envName: "RULE_NEGATIVE_APPLE_SENTIMENT",
    friendlyName: "No negative sentiment about Apple",
    description: "using text that could be negative sentiment about Apple",
    supportedFields: null,
  },
  ["suck", "bug", "broken", "crash", "hate", "terrible", "horrible", "worst", "awful"]
);

export const placeholderText = createWordMatchRule(
  {
    key: "placeholder_words",
    envName: "RULE_PLACEHOLDER_WORDS",
    friendlyName: "No placeholder words",
    description: "using placeholder text",
    supportedFields: null,
  },
  [
    "lorem ipsum",
    "placeholder",
    "todo",
    "tbd",
    "coming soon",
    "insert",
    "your text here",
  ]
);

export const otherPlatforms = createWordMatchRule(
  {
    key: "other_platforms",
    envName: "RULE_OTHER_PLATFORMS",
    friendlyName: "No references to other platforms",
    description: "mentioning other platforms",
    supportedFields: null,
  },
  ["android", "google play", "samsung", "windows phone", "blackberry", "kindle"]
);

export const futureFunctionality = createWordMatchRule(
  {
    key: "future_functionality",
    envName: "RULE_FUTURE_FUNCTIONALITY",
    friendlyName: "No references to future functionality",
    description: "referencing future functionality",
    supportedFields: null,
  },
  [
    "will be available",
    "coming soon",
    "in a future update",
    "planned for",
    "we plan to",
    "will include",
    "will support",
  ]
);

export const testWords = createWordMatchRule(
  {
    key: "test_words",
    envName: "RULE_TEST_WORDS",
    friendlyName: "No references to test or demo",
    description: "using test or demo words",
    supportedFields: null,
  },
  ["test", "demo", "beta version", "debug"]
);

export const curseWords: Rule = defineRule(
  {
    key: "curse_words",
    envName: "RULE_CURSE_WORDS",
    friendlyName: "No curse words",
    description: "using curse words",
    supportedFields: null,
  },
  (text: string): RuleResult => {
    // Simplified curse word detection
    const cursePatterns = [
      /\bf+u+c+k+/i,
      /\bs+h+i+t+/i,
      /\ba+s+s+h+o+l+e+/i,
      /\bb+i+t+c+h+/i,
      /\bd+a+m+n+/i,
      /\bh+e+l+l+\b/i,
      /\bc+r+a+p+/i,
      /\bd+i+c+k+/i,
      /\bp+i+s+s+/i,
      /\bnsfw\b/i,
    ];
    for (const pattern of cursePatterns) {
      if (pattern.test(text)) {
        return {
          passed: false,
          message: "Curse words: inappropriate language detected",
        };
      }
    }
    return { passed: true, message: "" };
  }
);

export const unreachableUrls: Rule = defineRule(
  {
    key: "unreachable_urls",
    envName: "RULE_UNREACHABLE_URLS",
    friendlyName: "No unreachable URLs",
    description: "using URLs that cannot be reached",
    supportedFields: ["supportUrl", "marketingUrl", "privacyUrl"],
  },
  (text: string): RuleResult => {
    // This is meant to check URLs — skip if not a URL
    if (!text.startsWith("http://") && !text.startsWith("https://")) {
      return { passed: true, message: "" };
    }
    // URL reachability check would be async — this is a sync placeholder
    return { passed: true, message: "" };
  }
);

export const copyrightDate: Rule = defineRule(
  {
    key: "copyright_date",
    envName: "RULE_COPYRIGHT_DATE",
    friendlyName: "No incorrect or missing copyright date",
    description: "using a copyright year in the future, or missing a copyright year",
    supportedFields: ["copyright"],
  },
  (text: string): RuleResult => {
    // Any past year is fine: the copyright is preceded by the year the rights
    // were obtained. Only a missing or future year fails (fastlane e7031b50a).
    const match = text.match(/\b(?:19|20)\d{2}\b/);
    if (!match) {
      return { passed: false, message: "Copyright date: missing copyright year" };
    }
    const year = parseInt(match[0], 10);
    const currentYear = new Date().getFullYear();
    if (year > currentYear) {
      return { passed: false, message: `Copyright date: copyright year is in the future: ${year}` };
    }
    return { passed: true, message: "" };
  }
);

export const noPriceInTitle: Rule = defineRule(
  {
    key: "no_price_in_title",
    envName: "RULE_NO_PRICE_IN_TITLE",
    friendlyName: "No price in title",
    description: "mentioning price in the app title",
    supportedFields: ["name", "subtitle"],
  },
  (text: string): RuleResult => {
    if (/\$\d+|\d+\.\d{2}|free|€\d+|£\d+/i.test(text)) {
      return { passed: false, message: "No price in title: price reference found" };
    }
    return { passed: true, message: "" };
  }
);

/**
 * `freeStuffIap`: flag IAP descriptions that mention "free", matching
 * Fastlane's `FreeStuffIAPRule` (free_stuff_iap_rule.rb).
 */
export const freeStuffIap = createWordMatchRule(
  {
    key: "free_stuff_in_iap",
    envName: "RULE_FREE_STUFF_IN_IAP",
    friendlyName: "No words indicating your IAP is free",
    description: "using text indicating that your IAP is free",
    supportedFields: ["in_app_purchase"],
  },
  ["free"]
);

export function customText(words: string[]): Rule {
  return createWordMatchRule(
    {
      key: "custom_text",
      envName: "RULE_CUSTOM_TEXT",
      friendlyName: "No custom text",
      description: "using custom disallowed text",
      supportedFields: null,
    },
    words
  );
}

export const ALL_RULES: Record<string, Rule> = {
  negativeAppleSentiment,
  placeholderText,
  otherPlatforms,
  futureFunctionality,
  testWords,
  curseWords,
  unreachableUrls,
  copyrightDate,
  noPriceInTitle,
  freeStuffIap,
};
