import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { requireMacOS } from "./platform.js";

const execFileAsync = promisify(execFile);

export async function updateSigningSettings(options: {
  projectPath: string;
  teamId: string;
  bundleIdentifier: string;
  codeSignIdentity: string;
  targets?: string[];
  profileName?: string;
  profileUuid?: string;
  automaticSigning?: boolean;
}): Promise<void> {
  const pbxprojPath = `${options.projectPath}/project.pbxproj`;
  let content = await readFile(pbxprojPath, "utf-8");

  const style = options.automaticSigning ? "Automatic" : "Manual";

  // Replace build settings across the file
  content = replaceBuildSetting(content, "CODE_SIGN_STYLE", style);
  content = replaceBuildSetting(content, "DEVELOPMENT_TEAM", options.teamId);
  content = replaceBuildSetting(content, "CODE_SIGN_IDENTITY", options.codeSignIdentity);

  if (options.profileName) {
    content = replaceBuildSetting(content, "PROVISIONING_PROFILE_SPECIFIER", options.profileName);
  }
  if (options.profileUuid) {
    content = replaceBuildSetting(content, "PROVISIONING_PROFILE", options.profileUuid);
  }

  await writeFile(pbxprojPath, content);
}

export async function setBuildNumber(
  projectPath: string,
  buildNumber: string
): Promise<void> {
  const pbxprojPath = `${projectPath}/project.pbxproj`;
  let content = await readFile(pbxprojPath, "utf-8");
  content = replaceBuildSetting(content, "CURRENT_PROJECT_VERSION", buildNumber);
  await writeFile(pbxprojPath, content);
}

export async function setVersionNumber(
  projectPath: string,
  version: string
): Promise<void> {
  const pbxprojPath = `${projectPath}/project.pbxproj`;
  let content = await readFile(pbxprojPath, "utf-8");
  content = replaceBuildSetting(content, "MARKETING_VERSION", version);
  await writeFile(pbxprojPath, content);
}

export async function readBuildSettings(options: {
  projectPath?: string;
  workspacePath?: string;
  scheme: string;
  configuration?: string;
}): Promise<Record<string, string>> {
  requireMacOS("readBuildSettings");

  const args = ["-showBuildSettings"];
  if (options.workspacePath) args.push("-workspace", options.workspacePath);
  else if (options.projectPath) args.push("-project", options.projectPath);
  args.push("-scheme", options.scheme);
  if (options.configuration) args.push("-configuration", options.configuration);

  const { stdout } = await execFileAsync("xcodebuild", args);
  const settings: Record<string, string> = {};

  for (const line of stdout.split("\n")) {
    const match = line.match(/^\s+(\w+)\s*=\s*(.*)$/);
    if (match) {
      settings[match[1]] = match[2].trim();
    }
  }

  return settings;
}

/**
 * Rewrite every `KEY = value;` in a pbxproj, including its conditional variants
 * such as `"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "...";` or
 * `"DEVELOPMENT_TEAM[sdk=macosx*][arch=*]" = ABC;` (fastlane a43b8b8bf: a
 * conditional team or identity left behind overrides the plain one for that SDK).
 */
export function replaceBuildSetting(content: string, key: string, value: string): string {
  // Plain key (optionally quoted), or quoted key followed by one or more [cond=...] parts.
  // The lookbehind/lookahead stop PROVISIONING_PROFILE matching PROVISIONING_PROFILE_SPECIFIER.
  const regex = new RegExp(
    `(?<![A-Za-z0-9_])("?)(${key}(?:\\[[^\\]\\n]*\\])*)\\1(?![A-Za-z0-9_])\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|[^;\\n]*);`,
    "g",
  );
  // Quote value if it contains anything but letters and digits.
  const needsQuotes = /[^A-Za-z0-9]/.test(value);
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const rendered = needsQuotes ? `"${escaped}"` : value;
  // A replacer function, so `$` in the value (e.g. "$(inherited)") is not read as a back-reference.
  return content.replace(regex, (_m, quote: string, fullKey: string) => `${quote}${fullKey}${quote} = ${rendered};`);
}
