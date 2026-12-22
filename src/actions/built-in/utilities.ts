import { registerAction } from "../index.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { envTruthy } from "../../cli/options.js";

const execFileAsync = promisify(execFile);

registerAction({
  name: "sh",
  aliases: ["shell"],
  description: "Execute a shell command",
  async run(params) {
    const command = params.command as string;
    const { exec } = await import("node:child_process");
    return new Promise<string>((resolve, reject) => {
      exec(command, { maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err && params.error_callback) return resolve(stderr);
        if (err) return reject(err);
        resolve(stdout);
      });
    });
  },
});

registerAction({
  name: "puts",
  aliases: ["say", "echo"],
  description: "Print a message to stdout",
  async run(params) {
    const message = (params.message ?? params[""]) as string;
    console.log(message);
    return message;
  },
});

registerAction({
  name: "prompt",
  description: "Ask the user for input",
  async run(params) {
    const text = (params.text ?? "Enter a value:") as string;
    const { createInterface } = await import("node:readline");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    return new Promise<string>((resolve) => {
      rl.question(text + " ", (answer) => {
        rl.close();
        resolve(answer);
      });
    });
  },
});

registerAction({
  name: "lane_context",
  description: "Access the current lane context",
  async run(_params, ctx) {
    return ctx.toRecord();
  },
});

/** Variables CI services set; any one of them truthy means CI. */
export const CI_ENV_VARS = [
  "CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "CIRCLECI", "TRAVIS", "JENKINS_URL",
  "JENKINS_HOME", "BITRISE_IO", "BUILDKITE", "GITLAB_CI", "TEAMCITY_VERSION",
  "CODEBUILD_BUILD_ARN", "XCS", "APPCENTER_BUILD_ID", "TF_BUILD",
] as const;

registerAction({
  name: "is_ci",
  aliases: ["is_ci?"],
  description: "Check if running in a CI environment",
  async run() {
    // fastlane Helper.ci? with Env.truthy? (a5818f305): CI=false or CI=0 is not CI.
    return CI_ENV_VARS.some((name) => envTruthy(name));
  },
});

registerAction({
  name: "number_of_commits",
  description: "Get the total number of commits in the repo",
  async run() {
    const { stdout } = await execFileAsync("git", ["rev-list", "--count", "HEAD"]);
    return parseInt(stdout.trim(), 10);
  },
});

registerAction({
  name: "ensure_env_vars",
  description: "Ensure required environment variables are set",
  async run(params) {
    const vars = (params.env_vars ?? []) as string[];
    const missing = vars.filter((v) => !process.env[v]);
    if (missing.length > 0) {
      throw new Error(`Missing environment variables: ${missing.join(", ")}`);
    }
    return { all_set: true };
  },
});

registerAction({
  name: "update_code_signing_settings",
  description: "Update code signing settings in an Xcode project",
  async run(params, ctx) {
    const { updateSigningSettings } = await import("../../xcode/project.js");
    await updateSigningSettings({
      projectPath: params.path as string,
      teamId: (params.team_id ?? ctx.get("TEAM_ID")) as string,
      bundleIdentifier: (params.bundle_identifier ?? ctx.get("APP_IDENTIFIER")) as string,
      codeSignIdentity: (params.code_sign_identity ?? "Apple Distribution") as string,
      profileName: params.profile_name as string | undefined,
      profileUuid: params.profile_uuid as string | undefined,
      automaticSigning: (params.use_automatic_signing ?? false) as boolean,
    });
    return { updated: true };
  },
});
