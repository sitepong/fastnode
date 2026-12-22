import { Command } from "commander";

export function createPilotCommand(): Command {
  const cmd = new Command("pilot")
    .description("Manage TestFlight builds and testers");

  cmd.command("upload")
    .description("Upload a build to TestFlight")
    .requiredOption("-i, --ipa <path>", "Path to IPA file")
    .option("--api-key-id <id>", "ASC API Key ID")
    .option("--api-issuer-id <id>", "ASC API Issuer ID")
    .option("--api-key <path>", "Path to .p8 API key file")
    .action(async (opts) => {
      const { uploadToTestFlight } = await import("../../pilot/index.js");
      const { readFile } = await import("node:fs/promises");

      let apiPrivateKey = "";
      if (opts.apiKey) {
        apiPrivateKey = await readFile(opts.apiKey, "utf-8");
      }

      console.log(`Uploading ${opts.ipa}...`);
      const result = await uploadToTestFlight({
        ipaPath: opts.ipa,
        apiKeyId: opts.apiKeyId ?? process.env.APP_STORE_CONNECT_API_KEY_KEY_ID ?? "",
        apiIssuerId: opts.apiIssuerId ?? process.env.APP_STORE_CONNECT_API_KEY_ISSUER_ID ?? "",
        apiPrivateKey,
        onOutput: (chunk) => process.stdout.write(chunk),
      });

      if (result.success) {
        console.log("\nUpload succeeded!");
      } else {
        console.error("\nUpload failed.");
        process.exit(1);
      }
    });

  cmd.command("distribute")
    .description("Distribute a build to beta groups")
    .requiredOption("-b, --build-id <id>", "ASC Build ID")
    .option(
      "-g, --groups <groups...>",
      'Beta groups by name or id, e.g. -g "Team 1" a06cf5b5-95a9-4beb-88c6-f22bd6b3f7a2'
    )
    .option("--changelog <text>", "What to Test notes")
    .option("--submit-beta-review", "Submit the build for beta review when it can be submitted")
    .action(async (opts) => {
      const { resolveClientFromEnv } = await import("../options.js");
      const { distributeToGroups } = await import("../../pilot/index.js");

      const client = await resolveClientFromEnv();
      const matched = await distributeToGroups({
        client,
        buildId: opts.buildId,
        groupNames: opts.groups ?? [],
        changelog: opts.changelog,
        submitForReview: Boolean(opts.submitBetaReview),
        log: (line) => console.log(line),
      });

      console.log(`Distributed to: ${matched.join(", ") || "(none)"}`);
    });

  cmd.command("add-tester")
    .description("Add a tester to one or more beta groups")
    .requiredOption("-a, --app-id <id>", "ASC App ID")
    .requiredOption("-e, --email <email>", "Tester email")
    .requiredOption(
      "-g, --groups <groups...>",
      'Beta groups by name or id, e.g. -g "Team 1" a06cf5b5-95a9-4beb-88c6-f22bd6b3f7a2'
    )
    .option("--first-name <name>", "Tester first name")
    .option("--last-name <name>", "Tester last name")
    .action(async (opts) => {
      const { resolveClientFromEnv } = await import("../options.js");
      const { addTester } = await import("../../pilot/index.js");

      const client = await resolveClientFromEnv();
      const result = await addTester({
        client,
        appId: opts.appId,
        email: opts.email,
        firstName: opts.firstName,
        lastName: opts.lastName,
        groups: opts.groups,
      });
      if (!result.testerId) {
        console.error(`No beta group matched: ${opts.groups.join(", ")}`);
        process.exit(1);
      }
      console.log(
        `${result.created ? "Created" : "Updated"} tester ${opts.email} in ${result.groupIds.length} group(s)`
      );
    });

  return cmd;
}
