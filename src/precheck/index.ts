import type { AppStoreConnectClient } from "../client/index.js";
import { ALL_RULES, type Rule, type RuleResult } from "./rules.js";

export { ALL_RULES } from "./rules.js";
export type { Rule, RuleResult } from "./rules.js";

export interface PrecheckOptions {
  client: AppStoreConnectClient;
  bundleIdentifier: string;
  includeInAppPurchases?: boolean;
  rules?: PrecheckRule[];
}

export interface PrecheckRule {
  name: string;
  level: "error" | "warning";
}

export interface ValidationResult {
  passed: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface ValidationIssue {
  rule: string;
  message: string;
  field?: string;
  locale?: string;
}

export function latestVersion<V extends { attributes: { createdDate?: string | null } }>(versions: V[]): V {
  return versions.reduce((best, v) =>
    Date.parse(v.attributes.createdDate ?? "") > Date.parse(best.attributes.createdDate ?? "") ? v : best
  );
}

export async function validateMetadata(
  options: PrecheckOptions
): Promise<ValidationResult> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  // Find app
  const app = await options.client.apps.findByBundleId(options.bundleIdentifier);
  if (!app) throw new Error(`App not found: ${options.bundleIdentifier}`);

  // Get latest version
  const versions = await options.client.appStoreVersions.listForApp(app.id, {
    filter: { platform: "IOS" },
  });

  if (versions.length === 0) {
    throw new Error("No app store version found");
  }

  // The API's order is not newest-first: take the most recently created version.
  const version = latestVersion(versions);
  const localizations = await options.client.appStoreVersions.getLocalizations(version.id);

  // Determine which rules to run
  const ruleConfig = options.rules ?? Object.keys(ALL_RULES).map((name) => ({
    name,
    level: "error" as const,
  }));

  // Run rules against each localization
  for (const loc of localizations) {
    const locale = loc.attributes.locale;
    const fields: Record<string, string | null> = {
      description: loc.attributes.description,
      keywords: loc.attributes.keywords,
      whatsNew: loc.attributes.whatsNew,
      supportUrl: loc.attributes.supportUrl,
      marketingUrl: loc.attributes.marketingUrl,
      promotionalText: loc.attributes.promotionalText,
    };

    for (const [field, value] of Object.entries(fields)) {
      if (!value) continue;

      for (const ruleConfig_ of ruleConfig) {
        const rule = ALL_RULES[ruleConfig_.name];
        if (!rule) continue;

        // Respect the rule's supportedFields list (nil/null = applies to all).
        // Mirrors Fastlane precheck's `Rule#item_field_supported?`.
        const supported = rule.metadata?.supportedFields;
        if (supported && !supported.includes(field)) continue;

        const result = rule(value);
        if (!result.passed) {
          const issue: ValidationIssue = {
            rule: ruleConfig_.name,
            message: result.message,
            field,
            locale,
          };
          if (ruleConfig_.level === "error") {
            errors.push(issue);
          } else {
            warnings.push(issue);
          }
        }
      }
    }
  }

  // Check copyright on the version — only run copyright-supporting rules.
  if (version.attributes.copyright) {
    for (const ruleConfig_ of ruleConfig) {
      const rule = ALL_RULES[ruleConfig_.name];
      if (!rule) continue;
      const supported = rule.metadata?.supportedFields;
      if (supported && !supported.includes("copyright")) continue;
      const result = rule(version.attributes.copyright);
      if (!result.passed) {
        const issue: ValidationIssue = {
          rule: ruleConfig_.name,
          message: result.message,
          field: "copyright",
        };
        if (ruleConfig_.level === "error") errors.push(issue);
        else warnings.push(issue);
      }
    }
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
  };
}
