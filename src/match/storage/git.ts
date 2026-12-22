import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { SaveChangesOptions, StorageBackend, StorageParams } from "./index.js";

/** Git 2.31 added GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n. */
const MIN_GIT_FOR_ENV_CONFIG = [2, 31] as const;

export class GitStorage implements StorageBackend {
  workingDirectory: string;
  private gitUrl: string;
  private branch: string;
  private privateKeyPath?: string;
  private privateKeyContent?: string;
  private basicAuth?: { user: string; pass: string };
  private bearerToken?: string;
  private userName?: string;
  private userEmail?: string;
  private shallowClone: boolean;
  /** Temp path written from `gitPrivateKeyContent`. Cleaned up on `cleanup`. */
  private tempKeyPath?: string;
  private gitVersionChecked = false;

  constructor(params: StorageParams) {
    this.gitUrl = params.gitUrl ?? "";
    this.branch = params.gitBranch ?? "master";
    this.privateKeyPath = params.gitPrivateKey;
    this.privateKeyContent = params.gitPrivateKeyContent;
    this.basicAuth = params.gitBasicAuth;
    this.bearerToken = params.gitBearerToken;
    this.userName = params.gitUserName;
    this.userEmail = params.gitUserEmail;
    this.shallowClone = params.shallowClone ?? true;
    this.workingDirectory = "";
  }

  async download(): Promise<string> {
    this.workingDirectory = mkdtempSync(join(tmpdir(), "fastnode-match-"));

    // Materialise inline private key content to a temp file with 0600 perms.
    if (this.privateKeyContent && !this.privateKeyPath) {
      this.tempKeyPath = join(
        mkdtempSync(join(tmpdir(), "fastnode-match-key-")),
        "id_rsa"
      );
      writeFileSync(this.tempKeyPath, this.privateKeyContent, { mode: 0o600 });
      chmodSync(this.tempKeyPath, 0o600);
    }

    const env = this.buildEnv();
    const baseArgs = this.shallowClone ? ["--depth", "1"] : [];
    const branchArgs = ["-b", this.branch, "--single-branch"];

    try {
      try {
        this.git(["clone", ...baseArgs, ...branchArgs, this.gitUrl, this.workingDirectory], { env });
      } catch {
        // Branch may not exist — clone without branch and create it
        this.git(["clone", ...baseArgs, this.gitUrl, this.workingDirectory], { env });
        try {
          this.git(["checkout", this.branch], { cwd: this.workingDirectory, env });
        } catch {
          this.git(["checkout", "--orphan", this.branch], { cwd: this.workingDirectory, env });
        }
      }
    } catch (err) {
      // Never echo the command: it can carry the URL's credentials (fastlane 8e08a6a42).
      throw new Error(
        `Error cloning certificates repo, please make sure you have read access to the repository you want to use: ${this.scrub(errorText(err))}`
      );
    }

    // Set commit author locally when provided (don't touch global config).
    if (this.userName) {
      this.git(["config", "user.name", this.userName], { cwd: this.workingDirectory, env });
    }
    if (this.userEmail) {
      this.git(["config", "user.email", this.userEmail], { cwd: this.workingDirectory, env });
    }

    return this.workingDirectory;
  }

  /**
   * Commit and push. A failure to commit or push throws (with credentials
   * scrubbed), instead of being swallowed: match must not report success
   * while the new certificate exists only on Apple's side.
   */
  async saveChanges(files: string[], message: string, options: SaveChangesOptions = {}): Promise<void> {
    const env = this.buildEnv();
    const opts = { cwd: this.workingDirectory, env };

    for (const file of [...files, ...(options.filesToDelete ?? [])]) {
      // -A stages a deleted file's removal as well as an added/changed file.
      this.git(["add", "-A", "--", file], opts);
    }

    // Nothing staged → nothing to commit or push.
    try {
      this.git(["diff", "--cached", "--quiet"], opts);
      return;
    } catch {
      // Exit code 1: there are staged changes.
    }

    try {
      this.git(["commit", "-m", message], opts);
      this.git(["push", "origin", this.branch], opts);
    } catch (err) {
      throw new Error(`Couldn't commit or push changes back to git: ${this.scrub(errorText(err))}`);
    }
  }

  async cleanup(): Promise<void> {
    if (this.workingDirectory) {
      rmSync(this.workingDirectory, { recursive: true, force: true });
    }
    if (this.tempKeyPath) {
      rmSync(this.tempKeyPath, { force: true });
      rmSync(join(this.tempKeyPath, ".."), { recursive: true, force: true });
    }
  }

  private git(args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv }): void {
    execFileSync("git", args, { ...options, stdio: "pipe" });
  }

  /**
   * The `Authorization` header values, if any. Mirrors Fastlane's match
   * `GitStorage` which injects Basic/Bearer credentials via `http.extraheader`.
   */
  private authHeaders(): string[] {
    if (this.basicAuth) {
      const encoded = Buffer.from(`${this.basicAuth.user}:${this.basicAuth.pass}`).toString("base64");
      return [`Authorization: Basic ${encoded}`];
    }
    if (this.bearerToken) {
      return [`Authorization: Bearer ${this.bearerToken}`];
    }
    return [];
  }

  /**
   * Git's environment. The auth header goes through GIT_CONFIG_COUNT /
   * GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n (git 2.31+), so it is neither on
   * the command line (visible in `ps`) nor stored in the clone's .git/config
   * (fastlane b56455f8a). SSH never prompts (fastlane dd954d6a7).
   */
  private buildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    };

    const keyPath = this.privateKeyPath ?? this.tempKeyPath;
    if (keyPath) {
      env.GIT_SSH_COMMAND = `ssh -i ${shellQuote(keyPath)} -o StrictHostKeyChecking=no -o IdentitiesOnly=yes -o BatchMode=yes`;
    } else {
      const existing = process.env.GIT_SSH_COMMAND;
      env.GIT_SSH_COMMAND = !existing
        ? "ssh -o BatchMode=yes"
        : existing.includes("BatchMode=yes")
          ? existing
          : `${existing} -o BatchMode=yes`;
    }

    const headers = this.authHeaders();
    if (headers.length > 0) {
      this.assertGitSupportsEnvConfig();
      // Keep pairs the caller already passes this way.
      const first = parseInt(process.env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
      env.GIT_CONFIG_COUNT = String(first + headers.length);
      headers.forEach((header, i) => {
        env[`GIT_CONFIG_KEY_${first + i}`] = "http.extraheader";
        env[`GIT_CONFIG_VALUE_${first + i}`] = header;
      });
    }
    return env;
  }

  private assertGitSupportsEnvConfig(): void {
    if (this.gitVersionChecked) return;
    let version: string | undefined;
    try {
      const out = execFileSync("git", ["--version"], { stdio: "pipe" }).toString();
      version = out.match(/\d+\.\d+(\.\d+)?/)?.[0];
    } catch {
      // git can't run: the clone reports that.
    }
    if (version) {
      const [major, minor] = version.split(".").map((n) => parseInt(n, 10));
      const [needMajor, needMinor] = MIN_GIT_FOR_ENV_CONFIG;
      if (major < needMajor || (major === needMajor && minor < needMinor)) {
        throw new Error(
          `gitBasicAuth and gitBearerToken need git ${needMajor}.${needMinor} or later, found git ${version}`
        );
      }
    }
    this.gitVersionChecked = true;
  }

  /** Remove every credential this storage knows from a message. */
  private scrub(text: string): string {
    const secrets: string[] = [];
    if (this.basicAuth) {
      secrets.push(
        Buffer.from(`${this.basicAuth.user}:${this.basicAuth.pass}`).toString("base64"),
        `${this.basicAuth.user}:${this.basicAuth.pass}`,
        this.basicAuth.pass
      );
    }
    if (this.bearerToken) secrets.push(this.bearerToken);
    let out = text;
    for (const secret of secrets.filter((s) => s.length > 0).sort((a, b) => b.length - a.length)) {
      out = out.split(secret).join("***");
    }
    // Credentials embedded in a URL: https://user:token@host/…
    out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(:[^/\s@]*)?@/gi, "$1***@");
    // Any Authorization header that slipped into output.
    out = out.replace(/(Authorization:\s*(?:Basic|Bearer)\s+)\S+/gi, "$1***");
    return out;
  }
}

function errorText(err: unknown): string {
  const e = err as { stderr?: Buffer | string; message?: string };
  const stderr = e?.stderr ? e.stderr.toString().trim() : "";
  return stderr || e?.message || String(err);
}

/** Single-quote a value for the shell that runs GIT_SSH_COMMAND. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
