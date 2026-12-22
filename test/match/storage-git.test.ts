import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const execFileSync = vi.fn();
vi.mock("node:child_process", () => ({
  execFileSync: (...args: unknown[]) => execFileSync(...args),
}));

import { GitStorage } from "../../src/match/storage/git.js";

type Call = [string, string[], { env?: NodeJS.ProcessEnv; cwd?: string }];
const calls = () => execFileSync.mock.calls as Call[];
const gitCall = (sub: string) => calls().find((c) => c[1].includes(sub));

function gitError(stderr: string): Error {
  return Object.assign(new Error(`Command failed: git ${stderr}`), { stderr: Buffer.from(stderr) });
}

describe("GitStorage", () => {
  const savedEnv = { ...process.env };
  let storage: GitStorage | undefined;

  beforeEach(() => {
    execFileSync.mockReset();
    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "--version") return Buffer.from("git version 2.43.0\n");
      return Buffer.from("");
    });
    delete process.env.GIT_SSH_COMMAND;
    delete process.env.GIT_CONFIG_COUNT;
  });

  afterEach(async () => {
    await storage?.cleanup();
    storage = undefined;
    process.env = { ...savedEnv };
  });

  // ── fastlane b56455f8a: auth header through the environment ────────────

  it("passes the bearer header through GIT_CONFIG_* env, never argv", async () => {
    storage = new GitStorage({ mode: "git", gitUrl: "https://example.com/certs.git", gitBearerToken: "tok-SECRET" });
    await storage.download();

    const clone = gitCall("clone")!;
    expect(clone[1].join(" ")).not.toContain("tok-SECRET");
    expect(clone[1]).not.toContain("-c");
    expect(clone[2].env).toMatchObject({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.extraheader",
      GIT_CONFIG_VALUE_0: "Authorization: Bearer tok-SECRET",
    });
  });

  it("encodes basic auth and appends after GIT_CONFIG pairs the caller already set", async () => {
    process.env.GIT_CONFIG_COUNT = "2";
    storage = new GitStorage({
      mode: "git",
      gitUrl: "https://example.com/certs.git",
      gitBasicAuth: { user: "u", pass: "p@ss" },
    });
    await storage.download();

    const env = gitCall("clone")![2].env!;
    expect(env.GIT_CONFIG_COUNT).toBe("3");
    expect(env.GIT_CONFIG_KEY_2).toBe("http.extraheader");
    expect(env.GIT_CONFIG_VALUE_2).toBe(`Authorization: Basic ${Buffer.from("u:p@ss").toString("base64")}`);
  });

  it("refuses header auth on git older than 2.31", async () => {
    execFileSync.mockImplementation((_cmd: string, args: string[]) =>
      args[0] === "--version" ? Buffer.from("git version 2.30.1\n") : Buffer.from("")
    );
    storage = new GitStorage({ mode: "git", gitUrl: "https://example.com/certs.git", gitBearerToken: "t" });
    await expect(storage.download()).rejects.toThrow("need git 2.31 or later, found git 2.30.1");
    expect(gitCall("clone")).toBeUndefined();
  });

  it("sets no auth config without credentials", async () => {
    storage = new GitStorage({ mode: "git", gitUrl: "git@example.com:certs.git" });
    await storage.download();
    expect(gitCall("clone")![2].env!.GIT_CONFIG_COUNT).toBeUndefined();
    expect(gitCall("--version")).toBeUndefined();
  });

  // ── fastlane dd954d6a7: SSH never prompts; key path quoted ─────────────

  it("always uses BatchMode=yes and quotes the key path", async () => {
    storage = new GitStorage({ mode: "git", gitUrl: "git@example.com:certs.git", gitPrivateKey: "/keys/my key's/id_rsa" });
    await storage.download();

    const ssh = gitCall("clone")![2].env!.GIT_SSH_COMMAND!;
    expect(ssh).toContain(`-i '/keys/my key'\\''s/id_rsa'`);
    expect(ssh).toContain("-o BatchMode=yes");
  });

  it("adds BatchMode=yes to the caller's GIT_SSH_COMMAND, once", async () => {
    process.env.GIT_SSH_COMMAND = "ssh -p 2222";
    storage = new GitStorage({ mode: "git", gitUrl: "git@example.com:certs.git" });
    await storage.download();
    expect(gitCall("clone")![2].env!.GIT_SSH_COMMAND).toBe("ssh -p 2222 -o BatchMode=yes");

    execFileSync.mockClear();
    process.env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes -p 2222";
    await storage.saveChanges(["/w/a.cer"], "msg");
    expect(gitCall("add")![2].env!.GIT_SSH_COMMAND).toBe("ssh -o BatchMode=yes -p 2222");

    delete process.env.GIT_SSH_COMMAND;
    execFileSync.mockClear();
    await storage.saveChanges(["/w/a.cer"], "msg");
    expect(gitCall("add")![2].env!.GIT_SSH_COMMAND).toBe("ssh -o BatchMode=yes");
  });

  // ── fastlane 8e08a6a42: no secrets in errors ───────────────────────────

  it("scrubs tokens and URL credentials from a clone failure", async () => {
    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "--version") return Buffer.from("git version 2.43.0\n");
      if (args[0] === "clone") {
        throw gitError(
          "fatal: unable to access 'https://bot:ghp_URLTOKEN@example.com/certs.git/': Authorization: Bearer tok-SECRET rejected"
        );
      }
      return Buffer.from("");
    });
    storage = new GitStorage({
      mode: "git",
      gitUrl: "https://bot:ghp_URLTOKEN@example.com/certs.git",
      gitBearerToken: "tok-SECRET",
    });

    const err = await storage.download().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("Error cloning certificates repo");
    expect((err as Error).message).not.toContain("tok-SECRET");
    expect((err as Error).message).not.toContain("ghp_URLTOKEN");
    expect((err as Error).message).toContain("https://***@example.com");
  });

  // ── saveChanges must not swallow push failures ─────────────────────────

  it("throws when the push fails, without leaking the token", async () => {
    storage = new GitStorage({ mode: "git", gitUrl: "https://example.com/certs.git", gitBearerToken: "tok-SECRET" });
    await storage.download();

    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "diff") throw gitError("diff: changes staged"); // exit 1: something to commit
      if (args[0] === "push") throw gitError("remote: Permission denied for Authorization: Bearer tok-SECRET");
      return Buffer.from("");
    });

    const err = await storage.saveChanges(["/w/certs/a.cer"], "msg").catch((e: Error) => e);
    expect((err as Error).message).toContain("Couldn't commit or push changes back to git");
    expect((err as Error).message).not.toContain("tok-SECRET");
  });

  it("stages deletions, commits and pushes; skips both when nothing is staged", async () => {
    storage = new GitStorage({ mode: "git", gitUrl: "git@example.com:certs.git", gitBranch: "main" });
    await storage.download();

    // Nothing staged: `git diff --cached --quiet` exits 0.
    execFileSync.mockClear();
    await storage.saveChanges(["/w/a.cer"], "msg");
    expect(gitCall("commit")).toBeUndefined();
    expect(gitCall("push")).toBeUndefined();

    execFileSync.mockClear();
    execFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "diff") throw gitError("");
      return Buffer.from("");
    });
    await storage.saveChanges(["/w/new.cer"], "msg", { filesToDelete: ["/w/old.cer"] });
    const adds = calls().filter((c) => c[1][0] === "add").map((c) => c[1]);
    expect(adds).toEqual([
      ["add", "-A", "--", "/w/new.cer"],
      ["add", "-A", "--", "/w/old.cer"],
    ]);
    expect(gitCall("commit")![1]).toEqual(["commit", "-m", "msg"]);
    expect(gitCall("push")![1]).toEqual(["push", "origin", "main"]);
  });
});
