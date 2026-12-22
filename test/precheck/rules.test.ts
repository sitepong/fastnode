import { describe, it, expect } from "vitest";
import {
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
  customText,
  ALL_RULES,
} from "../../src/precheck/rules.js";

// ── negativeAppleSentiment ────────────────────────────────────────────────

describe("negativeAppleSentiment", () => {
  it("passes clean text", () => {
    const result = negativeAppleSentiment("This is a wonderful app experience.");
    expect(result.passed).toBe(true);
    expect(result.message).toBe("");
  });

  const negativeWords = [
    "suck", "bug", "broken", "crash", "hate",
    "terrible", "horrible", "worst", "awful",
  ];

  for (const word of negativeWords) {
    it(`fails when text contains "${word}"`, () => {
      const result = negativeAppleSentiment(`This app does ${word} sometimes.`);
      expect(result.passed).toBe(false);
      expect(result.message).toContain(word);
    });
  }

  it("is case insensitive", () => {
    const result = negativeAppleSentiment("This SUCKS");
    expect(result.passed).toBe(false);
  });
});

// ── placeholderText ───────────────────────────────────────────────────────

describe("placeholderText", () => {
  it("passes clean text", () => {
    const result = placeholderText("A real app description with useful info.");
    expect(result.passed).toBe(true);
  });

  const placeholders = [
    "lorem ipsum", "placeholder", "todo", "tbd",
    "coming soon", "insert", "your text here",
  ];

  for (const placeholder of placeholders) {
    it(`fails when text contains "${placeholder}"`, () => {
      const result = placeholderText(`This is ${placeholder} content`);
      expect(result.passed).toBe(false);
      expect(result.message).toContain(placeholder);
    });
  }
});

// ── otherPlatforms ────────────────────────────────────────────────────────

describe("otherPlatforms", () => {
  it("passes text with no competing platform mentions", () => {
    const result = otherPlatforms("Available on iPhone, iPad, and Mac.");
    expect(result.passed).toBe(true);
  });

  it('fails for "android"', () => {
    const result = otherPlatforms("Also available on Android");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("android");
  });

  it('fails for "google play"', () => {
    const result = otherPlatforms("Download from Google Play");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("google play");
  });

  it('fails for "samsung"', () => {
    const result = otherPlatforms("Works great on Samsung devices");
    expect(result.passed).toBe(false);
  });

  it('fails for "windows phone"', () => {
    const result = otherPlatforms("Previously on Windows Phone");
    expect(result.passed).toBe(false);
  });

  it('fails for "blackberry"', () => {
    const result = otherPlatforms("Ported from BlackBerry");
    expect(result.passed).toBe(false);
  });

  it('fails for "kindle"', () => {
    const result = otherPlatforms("Also on Kindle Fire");
    expect(result.passed).toBe(false);
  });
});

// ── futureFunctionality ───────────────────────────────────────────────────

describe("futureFunctionality", () => {
  it("passes text describing current features", () => {
    const result = futureFunctionality("This app supports offline mode and push notifications.");
    expect(result.passed).toBe(true);
  });

  it('fails for "will be available"', () => {
    const result = futureFunctionality("Dark mode will be available next month");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("will be available");
  });

  it('fails for "coming soon"', () => {
    const result = futureFunctionality("New features coming soon!");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("coming soon");
  });

  it('fails for "in a future update"', () => {
    const result = futureFunctionality("Widgets in a future update");
    expect(result.passed).toBe(false);
  });

  it('fails for "planned for"', () => {
    const result = futureFunctionality("Video calling planned for v2");
    expect(result.passed).toBe(false);
  });

  it('fails for "we plan to"', () => {
    const result = futureFunctionality("We plan to add more languages");
    expect(result.passed).toBe(false);
  });

  it('fails for "will include"', () => {
    const result = futureFunctionality("The next version will include themes");
    expect(result.passed).toBe(false);
  });

  it('fails for "will support"', () => {
    const result = futureFunctionality("We will support iPad soon");
    expect(result.passed).toBe(false);
  });
});

// ── testWords ─────────────────────────────────────────────────────────────

describe("testWords", () => {
  it("passes normal text", () => {
    const result = testWords("Production-ready application for professionals.");
    expect(result.passed).toBe(true);
  });

  it('fails for "test"', () => {
    const result = testWords("This is a test version");
    expect(result.passed).toBe(false);
  });

  it('fails for "demo"', () => {
    const result = testWords("Download the demo now");
    expect(result.passed).toBe(false);
  });

  it('fails for "beta version"', () => {
    const result = testWords("This is a beta version");
    expect(result.passed).toBe(false);
  });

  it('fails for "debug"', () => {
    const result = testWords("Debug mode enabled");
    expect(result.passed).toBe(false);
  });
});

// ── curseWords ────────────────────────────────────────────────────────────

describe("curseWords", () => {
  it("passes clean text", () => {
    const result = curseWords("This is a family-friendly application.");
    expect(result.passed).toBe(true);
    expect(result.message).toBe("");
  });

  it("detects fuck", () => {
    const result = curseWords("What the fuck is this?");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("inappropriate language");
  });

  it("detects shit", () => {
    expect(curseWords("This is shit").passed).toBe(false);
  });

  it("detects asshole", () => {
    expect(curseWords("Don't be an asshole").passed).toBe(false);
  });

  it("detects bitch", () => {
    expect(curseWords("Stop being a bitch").passed).toBe(false);
  });

  it("detects damn", () => {
    expect(curseWords("damn it").passed).toBe(false);
  });

  it("detects hell", () => {
    expect(curseWords("what the hell").passed).toBe(false);
  });

  it("detects crap", () => {
    expect(curseWords("this is crap").passed).toBe(false);
  });

  it("detects nsfw in any case and between punctuation (fastlane 538f129b2)", () => {
    expect(curseWords("NSFW description").passed).toBe(false);
    expect(curseWords("Report content to https://example.com/report/nsfw-content").passed).toBe(false);
    expect(curseWords("nsfwish").passed).toBe(true);
  });

  it("detects dick", () => {
    expect(curseWords("don't be a dick").passed).toBe(false);
  });

  it("detects piss", () => {
    expect(curseWords("pissed off").passed).toBe(false);
  });

  it("is case insensitive", () => {
    expect(curseWords("SHIT").passed).toBe(false);
  });
});

// ── unreachableUrls ───────────────────────────────────────────────────────

describe("unreachableUrls", () => {
  it("passes non-URL text", () => {
    const result = unreachableUrls("Just some text, not a URL.");
    expect(result.passed).toBe(true);
  });

  it("passes https URLs (sync placeholder)", () => {
    const result = unreachableUrls("https://example.com");
    expect(result.passed).toBe(true);
  });

  it("passes http:// URLs", () => {
    const result = unreachableUrls("http://example.com");
    expect(result.passed).toBe(true);
  });
});

// ── copyrightDate ─────────────────────────────────────────────────────────

describe("copyrightDate", () => {
  it("passes with current year", () => {
    const currentYear = new Date().getFullYear();
    const result = copyrightDate(`\u00A9 ${currentYear} Test Corp`);
    expect(result.passed).toBe(true);
  });

  it("passes with previous year", () => {
    const lastYear = new Date().getFullYear() - 1;
    const result = copyrightDate(`\u00A9 ${lastYear} Test Corp`);
    expect(result.passed).toBe(true);
  });

  it("passes with a past year (fastlane e7031b50a)", () => {
    expect(copyrightDate("\u00A9 2016 Test Corp").passed).toBe(true);
    expect(copyrightDate("2020 Test Corp").passed).toBe(true);
  });

  it("fails with a future year", () => {
    const next = new Date().getFullYear() + 1;
    const result = copyrightDate(`\u00A9 ${next} Test Corp`);
    expect(result.passed).toBe(false);
    expect(result.message).toContain(String(next));
    expect(result.message).toContain("future");
  });

  it("fails with no year in text", () => {
    const result = copyrightDate("Test Corp All Rights Reserved");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("missing");
  });

  it("does not read a year out of a longer number", () => {
    expect(copyrightDate("Corp 120161").passed).toBe(false);
  });

  it("has fastlane's wording", () => {
    expect(copyrightDate.metadata.friendlyName).toBe("No incorrect or missing copyright date");
    expect(copyrightDate.metadata.description).toBe("using a copyright year in the future, or missing a copyright year");
  });
});

// ── noPriceInTitle ────────────────────────────────────────────────────────

describe("noPriceInTitle", () => {
  it("passes text without price", () => {
    const result = noPriceInTitle("MyApp - Photo Editor");
    expect(result.passed).toBe(true);
  });

  it('fails for "$5.99"', () => {
    const result = noPriceInTitle("MyApp - Only $5.99!");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("price reference");
  });

  it('fails for "free"', () => {
    const result = noPriceInTitle("MyApp - Free Download");
    expect(result.passed).toBe(false);
  });

  it("fails for euro prices", () => {
    const result = noPriceInTitle("MyApp \u20AC9");
    expect(result.passed).toBe(false);
  });

  it("fails for pound prices", () => {
    const result = noPriceInTitle("MyApp \u00A35");
    expect(result.passed).toBe(false);
  });

  it("fails for decimal prices (x.xx)", () => {
    const result = noPriceInTitle("Only 0.99 per month");
    expect(result.passed).toBe(false);
  });

  it("is case insensitive for 'free'", () => {
    const result = noPriceInTitle("FREE DOWNLOAD");
    expect(result.passed).toBe(false);
  });
});

// ── customText ────────────────────────────────────────────────────────────

describe("customText", () => {
  it("creates a rule that fails on custom words", () => {
    const rule = customText(["competitor", "rival"]);
    const result = rule("Better than the competitor");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("competitor");
  });

  it("passes when custom words are absent", () => {
    const rule = customText(["competitor", "rival"]);
    const result = rule("The best app for productivity");
    expect(result.passed).toBe(true);
  });

  it("is case insensitive", () => {
    const rule = customText(["FORBIDDEN"]);
    const result = rule("This text has a forbidden word");
    expect(result.passed).toBe(false);
  });
});

// ── freeStuffIap ──────────────────────────────────────────────────────────

describe("freeStuffIap", () => {
  it("flags IAP descriptions mentioning 'free'", () => {
    const result = freeStuffIap("Unlock this premium feature for free");
    expect(result.passed).toBe(false);
    expect(result.message.toLowerCase()).toContain("free");
  });

  it("passes IAP descriptions without 'free'", () => {
    const result = freeStuffIap("Unlock this premium feature for $0.99");
    expect(result.passed).toBe(true);
  });

  it("is scoped to in_app_purchase via metadata.supportedFields", () => {
    expect(freeStuffIap.metadata.supportedFields).toEqual(["in_app_purchase"]);
    expect(freeStuffIap.metadata.key).toBe("free_stuff_in_iap");
  });
});

// ── Rule metadata ─────────────────────────────────────────────────────────

describe("rule metadata", () => {
  it("attaches metadata to every rule", () => {
    for (const rule of Object.values(ALL_RULES)) {
      expect(rule.metadata).toBeDefined();
      expect(rule.metadata.key).toBeTruthy();
      expect(rule.metadata.envName).toMatch(/^RULE_/);
      expect(rule.metadata.friendlyName).toBeTruthy();
    }
  });

  it("copyrightDate restricts to copyright field", () => {
    expect(copyrightDate.metadata.supportedFields).toEqual(["copyright"]);
  });

  it("noPriceInTitle restricts to title fields", () => {
    expect(noPriceInTitle.metadata.supportedFields).toEqual(["name", "subtitle"]);
  });

  it("negativeAppleSentiment applies to all fields (supportedFields=null)", () => {
    expect(negativeAppleSentiment.metadata.supportedFields).toBeNull();
  });
});

// ── ALL_RULES ─────────────────────────────────────────────────────────────

describe("ALL_RULES", () => {
  it("contains all expected rules", () => {
    expect(ALL_RULES).toHaveProperty("negativeAppleSentiment");
    expect(ALL_RULES).toHaveProperty("placeholderText");
    expect(ALL_RULES).toHaveProperty("otherPlatforms");
    expect(ALL_RULES).toHaveProperty("futureFunctionality");
    expect(ALL_RULES).toHaveProperty("testWords");
    expect(ALL_RULES).toHaveProperty("curseWords");
    expect(ALL_RULES).toHaveProperty("unreachableUrls");
    expect(ALL_RULES).toHaveProperty("copyrightDate");
    expect(ALL_RULES).toHaveProperty("noPriceInTitle");
    expect(ALL_RULES).toHaveProperty("freeStuffIap");
  });

  it("all rules are functions", () => {
    for (const [_name, rule] of Object.entries(ALL_RULES)) {
      expect(typeof rule).toBe("function");
    }
  });
});
