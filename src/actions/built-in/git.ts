import { registerAction } from "../index.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

registerAction({
  name: "add_git_tag",
  aliases: ["git_tag"],
  description: "Add a git tag to the current commit",
  async run(params) {
    const tag = params.tag as string;
    const message = params.message as string | undefined;
    const force = params.force as boolean | undefined;

    const args = ["tag"];
    if (message) args.push("-a", tag, "-m", message);
    else args.push(tag);
    if (force) args.push("-f");

    await execFileAsync("git", args);

    if (params.push !== false) {
      await execFileAsync("git", ["push", "origin", tag, ...(force ? ["-f"] : [])]);
    }

    return tag;
  },
});

registerAction({
  name: "commit_version_bump",
  aliases: ["git_commit"],
  description: "Commit version bump changes to git",
  async run(params) {
    const message = (params.message ?? "Version Bump") as string;
    const files = (params.include ?? ["."]) as string[];

    for (const file of files) {
      await execFileAsync("git", ["add", file]);
    }
    await execFileAsync("git", ["commit", "-m", message]);
    return { committed: true, message };
  },
});

/** Branch name CI exposes for a detached-HEAD checkout (fastlane Actions.git_branch). */
export function ciBranchFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const names = [
    "GIT_BRANCH", "BRANCH_NAME", "TRAVIS_BRANCH", "BITRISE_GIT_BRANCH", "CI_BUILD_REF_NAME",
    "CI_COMMIT_REF_NAME", "WERCKER_GIT_BRANCH", "BUILDKITE_BRANCH", "APPCENTER_BRANCH",
    "CIRCLE_BRANCH", "GITHUB_HEAD_REF", "GITHUB_REF_NAME",
  ];
  for (const name of names) {
    const v = env[name]?.trim();
    if (v) return v;
  }
  return undefined;
}

registerAction({
  name: "push_to_git_remote",
  aliases: ["git_push"],
  description: "Push changes to the git remote",
  async run(params) {
    const remote = (params.remote ?? "origin") as string;
    // `branch` is fastnode's older name for local_branch.
    const localBranchParam = (params.local_branch ?? params.branch) as string | undefined;
    const force = params.force as boolean | undefined;

    // fastlane 2dfd440ab: find the current branch, or on a detached HEAD (as CI
    // checks out) the branch CI names. Its local copy does not have the commits
    // made on HEAD, so a detached HEAD pushes HEAD:<branch>.
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    const current = stdout.trim();
    const detached = current === "HEAD" || current === "";
    const currentBranch = detached ? ciBranchFromEnv() ?? "HEAD" : current;

    const prefix = `${remote}/`;
    const localBranch = localBranchParam
      ?? (currentBranch.startsWith(prefix) ? currentBranch.slice(prefix.length) : currentBranch);
    if (!localBranch) throw new Error("push_to_git_remote: failed to get the current branch.");

    const remoteBranch = (params.remote_branch as string | undefined) ?? localBranch;
    if (remoteBranch === "HEAD") {
      throw new Error("push_to_git_remote: HEAD is detached and no branch name was found in the CI environment variables; pass remote_branch");
    }
    const source = localBranchParam ?? (detached ? "HEAD" : localBranch);

    const args = ["push", remote, `${source}:${remoteBranch}`];
    if (params.tags) args.push("--tags");
    if (force) args.push("-f");
    if (params.force_with_lease) args.push("--force-with-lease");
    if (params.no_verify) args.push("--no-verify");
    if (params.set_upstream) args.push("--set-upstream");
    for (const opt of (params.push_options ?? []) as string[]) args.push("--push-option", opt);

    await execFileAsync("git", args);
    return { pushed: true, source, remote_branch: remoteBranch };
  },
});

registerAction({
  name: "git_pull",
  description: "Pull from the git remote",
  async run(params) {
    const remote = (params.remote ?? "origin") as string;
    const branch = params.branch as string | undefined;
    const args = ["pull", remote];
    if (branch) args.push(branch);
    await execFileAsync("git", args);
    return { pulled: true };
  },
});

registerAction({
  name: "changelog_from_git_commits",
  description: "Generate a changelog from git commits",
  async run(params) {
    const between = params.between as [string, string] | undefined;
    const pretty = (params.pretty ?? "%B") as string;
    const args = ["log", `--pretty=format:${pretty}`];
    if (between) args.push(`${between[0]}...${between[1]}`);
    else if (params.commits_count) args.push(`-${params.commits_count}`);
    else args.push("-10");

    const { stdout } = await execFileAsync("git", args);
    return stdout.trim();
  },
});

registerAction({
  name: "last_git_commit",
  description: "Get information about the last git commit",
  async run() {
    const { stdout: hash } = await execFileAsync("git", ["log", "-1", "--format=%H"]);
    const { stdout: message } = await execFileAsync("git", ["log", "-1", "--format=%B"]);
    const { stdout: author } = await execFileAsync("git", ["log", "-1", "--format=%an"]);
    return {
      commit_hash: hash.trim(),
      message: message.trim(),
      author_name: author.trim(),
    };
  },
});

registerAction({
  name: "ensure_git_status_clean",
  description: "Ensure the git repository has no uncommitted changes",
  async run() {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"]);
    if (stdout.trim().length > 0) {
      throw new Error("Git repository has uncommitted changes:\n" + stdout);
    }
    return { clean: true };
  },
});

registerAction({
  name: "git_branch",
  description: "Get the current git branch name",
  async run() {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    return stdout.trim();
  },
});
