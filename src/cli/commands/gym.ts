import { Command } from "commander";

export function createGymCommand(): Command {
  return new Command("gym")
    .description("Build the iOS/macOS app")
    .requiredOption("-s, --scheme <scheme>", "Xcode scheme")
    .option("-w, --workspace <path>", "Xcode workspace path")
    .option("-p, --project <path>", "Xcode project path")
    .option(
      "-m, --export-method <method>",
      "Export method: app-store-connect, release-testing, debugging, enterprise, developer-id, mac-application, validation or package (app-store, ad-hoc and development still work, deprecated since Xcode 16)",
      "app-store-connect",
    )
    .option("-c, --configuration <config>", "Build configuration")
    .option("-o, --output-directory <path>", "Output directory")
    .option("--clean", "Clean before building")
    .option("--team-id <id>", "Team ID")
    .option("--xcargs <args>", "Extra xcodebuild arguments")
    .action(async (opts) => {
      const { buildApp } = await import("../../gym/index.js");

      console.log(`Building ${opts.scheme}...`);
      const result = await buildApp({
        scheme: opts.scheme,
        workspace: opts.workspace,
        project: opts.project,
        exportMethod: opts.exportMethod,
        configuration: opts.configuration,
        outputDirectory: opts.outputDirectory,
        clean: opts.clean,
        teamId: opts.teamId,
        xcargs: opts.xcargs,
        onOutput: (chunk) => process.stdout.write(chunk),
      });

      if (result.success) {
        console.log(`\nBuild succeeded!`);
        if (result.ipaPath) console.log(`  IPA: ${result.ipaPath}`);
        if (result.pkgPath) console.log(`  PKG: ${result.pkgPath}`);
        if (result.dsymPath) console.log(`  dSYM: ${result.dsymPath}`);
        if (result.buildTime !== null) console.log(`  Archive time: ${result.buildTime.toFixed(1)}s`);
      } else {
        console.error(`\nBuild failed (exit code ${result.exitCode})`);
        process.exit(1);
      }
    });
}
