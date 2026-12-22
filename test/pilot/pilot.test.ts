import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { AppStoreConnectClient } from "../../src/client/index.js";
import { AppStoreConnectError } from "../../src/client/request.js";

// ── Mock child_process ────────────────────────────────────────────────────

let spawnMock: ReturnType<typeof vi.fn>;

vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

// ── Mock fs for existsSync ────────────────────────────────────────────────

let existsSyncMock: ReturnType<typeof vi.fn>;

vi.mock("node:fs", () => ({
  existsSync: (...args: unknown[]) => existsSyncMock(...args),
}));

// ── Mock fs/promises for temp key file ────────────────────────────────────

const writeFileMock = vi.fn().mockResolvedValue(undefined);
const unlinkMock = vi.fn().mockResolvedValue(undefined);
const mkdtempMock = vi.fn().mockResolvedValue("/tmp/fastnode-key-abc");
const rmMock = vi.fn().mockResolvedValue(undefined);
const chmodMock = vi.fn().mockResolvedValue(undefined);

vi.mock("node:fs/promises", () => ({
  chmod: (...args: unknown[]) => chmodMock(...args),
  writeFile: (...args: unknown[]) => writeFileMock(...args),
  unlink: (...args: unknown[]) => unlinkMock(...args),
  mkdtemp: (...args: unknown[]) => mkdtempMock(...args),
  rm: (...args: unknown[]) => rmMock(...args),
}));

// ── Import after mocks ───────────────────────────────────────────────────

import {
  uploadToTestFlight,
  waitForProcessing,
  distributeToGroups,
  addTester,
  groupMatches,
  betaReviewStateMessage,
  EXTERNAL_BUILD_STATES,
  setChangelog,
  expireBuild,
} from "../../src/pilot/index.js";

// ── Helpers ───────────────────────────────────────────────────────────────

function createFakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  return child;
}

function createMockClient(overrides: Record<string, unknown> = {}): AppStoreConnectClient {
  return {
    apps: {
      findByBundleId: vi.fn(),
    },
    builds: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      getLocalizations: vi.fn().mockResolvedValue([]),
      createLocalization: vi.fn().mockResolvedValue({}),
      updateLocalization: vi.fn().mockResolvedValue({}),
      expireBuild: vi.fn().mockResolvedValue(undefined),
      submitForBetaReview: vi.fn().mockResolvedValue(undefined),
      getBetaDetail: vi.fn().mockResolvedValue({
        id: "bd-1",
        attributes: { externalBuildState: "READY_FOR_BETA_SUBMISSION" },
      }),
    },
    betaTesters: {
      findByEmail: vi.fn().mockResolvedValue(null),
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "tester-new" }),
      addToBetaGroups: vi.fn().mockResolvedValue(undefined),
    },
    betaGroups: {
      listForApp: vi.fn().mockResolvedValue([]),
      addBuilds: vi.fn().mockResolvedValue(undefined),
    },
    ...overrides,
  } as unknown as AppStoreConnectClient;
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("Pilot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    existsSyncMock = vi.fn().mockReturnValue(true);
    spawnMock = vi.fn();
    mkdtempMock.mockResolvedValue("/tmp/fastnode-key-abc");
    writeFileMock.mockResolvedValue(undefined);
    unlinkMock.mockResolvedValue(undefined);
    rmMock.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
  });

  // ── uploadToTestFlight ──────────────────────────────────────────────────

  describe.sequential("uploadToTestFlight", () => {
    it("resolves with success when process exits 0", async () => {
      const child = createFakeChild();
      spawnMock.mockReturnValue(child);

      const promise = uploadToTestFlight({
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY123",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----",
        backend: "altool",
      });

      // Wait for async setup (mkdtemp + writeFile) before spawn is called
      await new Promise((r) => setTimeout(r, 20));

      // Simulate stdout then exit
      child.stdout.emit("data", Buffer.from("Uploading..."));
      child.emit("close", 0);

      const result = await promise;
      expect(result.success).toBe(true);
      expect(result.output).toContain("Uploading...");
      expect(result.backend).toBe("altool");
    });

    it("resolves with failure when process exits non-zero", async () => {
      const child = createFakeChild();
      spawnMock.mockReturnValue(child);

      const promise = uploadToTestFlight({
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY123",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "fake-key",
        backend: "altool",
      });

      await new Promise((r) => setTimeout(r, 20));
      child.stderr.emit("data", Buffer.from("Error: invalid binary"));
      child.emit("close", 1);

      const result = await promise;
      expect(result.success).toBe(false);
      expect(result.output).toContain("Error: invalid binary");
    });

    it("kills process on timeout", async () => {
      const child = createFakeChild();
      spawnMock.mockReturnValue(child);

      const promise = uploadToTestFlight({
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY123",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "fake-key",
        timeout: 50,
        backend: "altool",
      });

      // Wait for spawn to be called
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());

      // Wait for the real timeout to fire (50ms + buffer)
      await new Promise((r) => setTimeout(r, 120));
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");

      // Process closes after kill
      child.emit("close", null);
      const result = await promise;
      expect(result.success).toBe(false);
    });

    it("throws when file does not exist", async () => {
      existsSyncMock.mockReturnValue(false);

      await expect(
        uploadToTestFlight({
          ipaPath: "/nonexistent/app.ipa",
          apiKeyId: "KEY123",
          apiIssuerId: "ISSUER",
          apiPrivateKey: "fake-key",
          backend: "altool",
        })
      ).rejects.toThrow("File not found: /nonexistent/app.ipa");
    });

    it("calls onOutput callback with stdout and stderr chunks", async () => {
      const child = createFakeChild();
      spawnMock.mockReturnValue(child);
      const onOutput = vi.fn();

      const promise = uploadToTestFlight({
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY123",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "fake-key",
        onOutput,
        backend: "altool",
      });

      await new Promise((r) => setTimeout(r, 20));
      child.stdout.emit("data", Buffer.from("stdout chunk"));
      child.stderr.emit("data", Buffer.from("stderr chunk"));
      child.emit("close", 0);

      await promise;
      expect(onOutput).toHaveBeenCalledWith("stdout chunk");
      expect(onOutput).toHaveBeenCalledWith("stderr chunk");
    });

    it("uses default platform 'ios' when not specified", async () => {
      const child = createFakeChild();
      spawnMock.mockReturnValue(child);

      const promise = uploadToTestFlight({
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY123",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "fake-key",
        backend: "altool",
      });

      await new Promise((r) => setTimeout(r, 20));
      child.emit("close", 0);
      await promise;

      const args = spawnMock.mock.calls[0][1];
      expect(args).toContain("ios");
    });

    it("passes custom platform", async () => {
      const child = createFakeChild();
      spawnMock.mockReturnValue(child);

      const promise = uploadToTestFlight({
        ipaPath: "/path/to/app.ipa",
        apiKeyId: "KEY123",
        apiIssuerId: "ISSUER",
        apiPrivateKey: "fake-key",
        platform: "osx",
        backend: "altool",
      });

      await new Promise((r) => setTimeout(r, 20));
      child.emit("close", 0);
      await promise;

      const args = spawnMock.mock.calls[0][1];
      expect(args).toContain("osx");
    });
  });

  // ── waitForProcessing ───────────────────────────────────────────────────

  describe("waitForProcessing", () => {
    it("returns build when state is VALID", async () => {
      const client = createMockClient();
      const validBuild = {
        id: "build-1",
        type: "builds" as const,
        attributes: { processingState: "VALID", version: "42" },
        relationships: { app: { data: { type: "apps", id: "app-1" } } },
      };
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.builds.list as ReturnType<typeof vi.fn>).mockResolvedValue([validBuild]);

      const result = await waitForProcessing(client, {
        bundleId: "com.test.app",
        buildNumber: "42",
        appVersion: "1.0",
      });

      expect(result).toBe(validBuild);
      expect((client.builds.list as ReturnType<typeof vi.fn>).mock.calls[0][0].maxItems).toBe(1);
    });

    it("throws when build state is FAILED", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.builds.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          id: "build-1",
          attributes: { processingState: "FAILED", version: "42" },
        },
      ]);

      await expect(
        waitForProcessing(client, {
          bundleId: "com.test.app",
          buildNumber: "42",
          appVersion: "1.0",
        })
      ).rejects.toThrow("Build processing FAILED: 42");
    });

    it("throws when build state is INVALID", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.builds.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          id: "build-1",
          attributes: { processingState: "INVALID", version: "42" },
        },
      ]);

      await expect(
        waitForProcessing(client, {
          bundleId: "com.test.app",
          buildNumber: "42",
          appVersion: "1.0",
        })
      ).rejects.toThrow("Build processing INVALID: 42");
    });

    it("polls until VALID", async () => {
      vi.useFakeTimers();
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      let callCount = 0;
      (client.builds.list as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        callCount++;
        if (callCount < 3) {
          return [{ id: "b1", attributes: { processingState: "PROCESSING" } }];
        }
        return [{ id: "b1", attributes: { processingState: "VALID" } }];
      });

      const promise = waitForProcessing(client, {
        bundleId: "com.test.app",
        buildNumber: "42",
        appVersion: "1.0",
        pollInterval: 100,
      });

      // Advance timers to allow polling
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);

      const result = await promise;
      expect(result.attributes.processingState).toBe("VALID");
      expect(callCount).toBe(3);
      vi.useRealTimers();
    });

    it("throws on timeout when build never becomes VALID", async () => {
      vi.useFakeTimers();
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      (client.builds.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "b1", attributes: { processingState: "PROCESSING" } },
      ]);

      const promise = waitForProcessing(client, {
        bundleId: "com.test.app",
        buildNumber: "42",
        appVersion: "1.0",
        timeout: 300,
        pollInterval: 100,
      });

      // Attach catch handler early so the rejection isn't unhandled
      const caught = promise.catch((e: Error) => e);

      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);

      const error = await caught;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("Timeout waiting for build 42");
      vi.useRealTimers();
    });

    it("throws when app not found", async () => {
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue(null);

      await expect(
        waitForProcessing(client, {
          bundleId: "com.missing.app",
          buildNumber: "1",
          appVersion: "1.0",
        })
      ).rejects.toThrow("App not found for bundle ID: com.missing.app");
    });

    it("keeps polling when no builds returned yet", async () => {
      vi.useFakeTimers();
      const client = createMockClient();
      (client.apps.findByBundleId as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "app-1",
      });
      let callCount = 0;
      (client.builds.list as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        callCount++;
        if (callCount < 2) return []; // no builds yet
        return [{ id: "b1", attributes: { processingState: "VALID" } }];
      });

      const promise = waitForProcessing(client, {
        bundleId: "com.test.app",
        buildNumber: "42",
        appVersion: "1.0",
        pollInterval: 100,
      });

      await vi.advanceTimersByTimeAsync(100);

      const result = await promise;
      expect(result.attributes.processingState).toBe("VALID");
      vi.useRealTimers();
    });
  });

  // ── addTester ───────────────────────────────────────────────────────────

  describe("addTester (fastlane 510da5c2a)", () => {
    const groups = [
      { id: "g1", attributes: { name: "Test Group" } },
      { id: "g2", attributes: { name: "Second Group" } },
      { id: "g3", attributes: { name: "Unrelated" } },
    ];

    it("creates a new tester with all matched groups (resource splits first + rest)", async () => {
      const client = createMockClient();
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue(groups);

      const result = await addTester({
        client,
        appId: "app-1",
        email: "t@example.com",
        groups: ["Test Group", "g2"],
      });

      expect(client.betaTesters.create).toHaveBeenCalledWith({
        email: "t@example.com",
        firstName: undefined,
        lastName: undefined,
        betaGroupIds: ["g1", "g2"],
      });
      expect(result).toEqual({ testerId: "tester-new", created: true, groupIds: ["g1", "g2"] });
    });

    it("adds an existing tester only to groups they are missing", async () => {
      const client = createMockClient();
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue(groups);
      (client.betaTesters.findByEmail as ReturnType<typeof vi.fn>).mockResolvedValue({ id: "t-1" });
      (client.betaTesters.list as ReturnType<typeof vi.fn>).mockImplementation(
        async (p: { filter: { betaGroups: string } }) => (p.filter.betaGroups === "g1" ? [{ id: "t-1" }] : [])
      );

      const result = await addTester({ client, appId: "app-1", email: "t@example.com", groups: ["g1", "g2"] });

      expect(client.betaTesters.create).not.toHaveBeenCalled();
      expect(client.betaTesters.list).toHaveBeenCalledWith({
        filter: { email: "t@example.com", betaGroups: "g1" },
        limit: 1,
      });
      expect(client.betaTesters.addToBetaGroups).toHaveBeenCalledWith("t-1", ["g2"]);
      expect(result.groupIds).toEqual(["g2"]);
    });

    it("sends no request when no group matches", async () => {
      const client = createMockClient();
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue(groups);
      const result = await addTester({ client, appId: "app-1", email: "t@example.com", groups: ["Nope"] });
      expect(result.testerId).toBeNull();
      expect(client.betaTesters.findByEmail).not.toHaveBeenCalled();
      expect(client.betaTesters.create).not.toHaveBeenCalled();
    });
  });

  // ── distributeToGroups ──────────────────────────────────────────────────

  describe("distributeToGroups", () => {
    it("adds build to matching groups", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Beta Testers" } },
        { id: "g2", attributes: { name: "Internal" } },
      ]);

      const result = await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Beta Testers", "Internal"],
      });

      expect(result).toEqual(["Beta Testers", "Internal"]);
      expect(client.betaGroups.addBuilds).toHaveBeenCalledTimes(2);
    });

    it("handles 409 (already added) gracefully", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Beta Testers" } },
      ]);
      (client.betaGroups.addBuilds as ReturnType<typeof vi.fn>).mockRejectedValue(
        new AppStoreConnectError("Conflict", 409)
      );

      const result = await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Beta Testers"],
      });

      expect(result).toEqual(["Beta Testers"]);
    });

    it("returns empty array when no group names given", async () => {
      const client = createMockClient();
      const result = await distributeToGroups({
        client,
        buildId: "build-1",
      });
      expect(result).toEqual([]);
    });

    it("returns empty array when groupNames is empty", async () => {
      const client = createMockClient();
      const result = await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: [],
      });
      expect(result).toEqual([]);
    });

    it("skips non-matching group names", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Internal" } },
      ]);

      const result = await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Nonexistent Group"],
      });

      expect(result).toEqual([]);
      expect(client.betaGroups.addBuilds).not.toHaveBeenCalled();
    });

    it("expires previous builds when requested", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-2",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.builds.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "build-1" },
        { id: "build-2" },
        { id: "build-3" },
      ]);
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Testers" } },
      ]);

      await distributeToGroups({
        client,
        buildId: "build-2",
        groupNames: ["Testers"],
        expirePreviousBuilds: true,
      });

      expect(client.builds.list).toHaveBeenCalledWith({ filter: { app: "app-1", expired: "false" }, maxItems: 50 });
      // Should expire build-1 and build-3 but NOT build-2 (current)
      expect(client.builds.expireBuild).toHaveBeenCalledWith("build-1");
      expect(client.builds.expireBuild).toHaveBeenCalledWith("build-3");
      expect(client.builds.expireBuild).not.toHaveBeenCalledWith("build-2");
    });

    it("submits for beta review when requested", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Testers" } },
      ]);

      await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Testers"],
        submitForReview: true,
      });

      expect(client.builds.submitForBetaReview).toHaveBeenCalledWith("build-1");
    });

    it("matches groups by name or id, once each (fastlane 4eadc9756)", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Blue Man Group" } },
        { id: "654", attributes: { name: "Other" } },
      ]);

      const result = await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Blue Man Group", "654", "g1"],
      });

      expect(result).toEqual(["Blue Man Group", "654"]);
      expect(client.betaGroups.addBuilds).toHaveBeenCalledWith("g1", ["build-1"]);
      expect(client.betaGroups.addBuilds).toHaveBeenCalledWith("654", ["build-1"]);
      expect(client.betaGroups.addBuilds).toHaveBeenCalledTimes(2);
    });

    const stateCases: Array<[string, string | null]> = [
      ["PROCESSING", "Build build-1 cannot be submitted for beta review (external state: PROCESSING)"],
      ["READY_FOR_BETA_TESTING", "Build build-1 cannot be submitted for beta review (external state: READY_FOR_BETA_TESTING)"],
      ["IN_BETA_TESTING", "Build build-1 has already been approved for beta testing (external state: IN_BETA_TESTING)"],
      ["BETA_APPROVED", "Build build-1 has already been approved for beta testing (external state: BETA_APPROVED)"],
      ["WAITING_FOR_BETA_REVIEW", "Build build-1 has already been submitted for beta review (external state: WAITING_FOR_BETA_REVIEW)"],
      ["IN_BETA_REVIEW", "Build build-1 has already been submitted for beta review (external state: IN_BETA_REVIEW)"],
      ["BETA_REJECTED", "warning: Build build-1 was rejected during beta review (external state: BETA_REJECTED)"],
      ["NOT_APPLICABLE", "Build build-1 cannot be submitted for beta review (external state: NOT_APPLICABLE)"],
      ["READY_FOR_BETA_SUBMISSION", null],
    ];
    for (const [state, expected] of stateCases) {
      it(`reads the external state first and handles ${state} (fastlane 23c8041f7)`, async () => {
        const client = createMockClient();
        (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
          id: "build-1",
          relationships: { app: { data: { id: "app-1" } } },
        });
        (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
          { id: "g1", attributes: { name: "Testers" } },
        ]);
        (client.builds.getBetaDetail as ReturnType<typeof vi.fn>).mockResolvedValue({
          id: "bd",
          attributes: { externalBuildState: state },
        });
        const lines: string[] = [];

        await distributeToGroups({
          client,
          buildId: "build-1",
          groupNames: ["Testers"],
          submitForReview: true,
          log: (l) => lines.push(l),
        });

        expect(client.builds.getBetaDetail).toHaveBeenCalledWith("build-1");
        expect(client.betaGroups.addBuilds).toHaveBeenCalledWith("g1", ["build-1"]);
        if (expected) {
          expect(client.builds.submitForBetaReview).not.toHaveBeenCalled();
          expect(lines).toContain(expected);
        } else {
          expect(client.builds.submitForBetaReview).toHaveBeenCalledWith("build-1");
        }
      });
    }

    it("does not swallow a failed beta review submission", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Testers" } },
      ]);
      (client.builds.submitForBetaReview as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("Missing beta app review details")
      );

      await expect(
        distributeToGroups({ client, buildId: "build-1", groupNames: ["Testers"], submitForReview: true })
      ).rejects.toThrow("Missing beta app review details");
    });

    it("knows NOT_APPLICABLE and matches by id or name", () => {
      expect(EXTERNAL_BUILD_STATES).toContain("NOT_APPLICABLE");
      expect(groupMatches({ id: "1", attributes: { name: "A" } }, ["A"])).toBe(true);
      expect(groupMatches({ id: "1", attributes: { name: "A" } }, ["1"])).toBe(true);
      expect(groupMatches({ id: "1", attributes: { name: "A" } }, ["B"])).toBe(false);
      expect(betaReviewStateMessage("BETA_REJECTED").level).toBe("important");
    });

    it("throws when appId cannot be determined from build", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: {},
      });

      await expect(
        distributeToGroups({
          client,
          buildId: "build-1",
          groupNames: ["Testers"],
        })
      ).rejects.toThrow("Could not determine app for build");
    });

    it("sets changelog when provided", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Testers" } },
      ]);

      await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Testers"],
        changelog: "New features!",
      });

      // Verify changelog-related calls were made
      expect(client.builds.getLocalizations).toHaveBeenCalledWith("build-1");
    });

    it("handles expireBuild failures silently", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-2",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.builds.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "build-1" },
        { id: "build-2" },
      ]);
      (client.builds.expireBuild as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("API Error")
      );
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      // Should not throw despite expireBuild failure
      await distributeToGroups({
        client,
        buildId: "build-2",
        groupNames: [],
        expirePreviousBuilds: true,
      });
    });

    it("does not re-throw non-409 errors from addBuilds", async () => {
      const client = createMockClient();
      (client.builds.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: "build-1",
        relationships: { app: { data: { id: "app-1" } } },
      });
      (client.betaGroups.listForApp as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "g1", attributes: { name: "Testers" } },
      ]);
      (client.betaGroups.addBuilds as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("Some random error")
      );

      const result = await distributeToGroups({
        client,
        buildId: "build-1",
        groupNames: ["Testers"],
      });

      // Non-409 errors do not add the group to matched
      expect(result).toEqual([]);
    });
  });

  // ── setChangelog ────────────────────────────────────────────────────────

  describe("setChangelog", () => {
    it("updates existing localization (PATCH)", async () => {
      const client = createMockClient();
      (client.builds.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: "loc-1", attributes: { locale: "en-US", whatsNew: "Old notes" } },
      ]);

      await setChangelog({
        client,
        buildId: "build-1",
        changelog: "New notes",
      });

      expect(client.builds.updateLocalization).toHaveBeenCalledWith("loc-1", {
        whatsNew: "New notes",
      });
      expect(client.builds.createLocalization).not.toHaveBeenCalled();
    });

    it("creates new localization (POST) when none exists", async () => {
      const client = createMockClient();
      (client.builds.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      await setChangelog({
        client,
        buildId: "build-1",
        changelog: "First notes",
      });

      expect(client.builds.createLocalization).toHaveBeenCalledWith({
        buildId: "build-1",
        locale: "en-US",
        whatsNew: "First notes",
      });
      expect(client.builds.updateLocalization).not.toHaveBeenCalled();
    });

    it("uses custom locale", async () => {
      const client = createMockClient();
      (client.builds.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      await setChangelog({
        client,
        buildId: "build-1",
        changelog: "Japanese notes",
        locale: "ja",
      });

      expect(client.builds.createLocalization).toHaveBeenCalledWith(
        expect.objectContaining({ locale: "ja" })
      );
    });

    it("sanitizes changelog by stripping emojis", async () => {
      const client = createMockClient();
      (client.builds.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      await setChangelog({
        client,
        buildId: "build-1",
        changelog: "New features! \u{1F680}\u{1F389}",
      });

      expect(client.builds.createLocalization).toHaveBeenCalledWith(
        expect.objectContaining({
          whatsNew: "New features! ",
        })
      );
    });

    it("sanitizes changelog by stripping < characters", async () => {
      const client = createMockClient();
      (client.builds.getLocalizations as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      await setChangelog({
        client,
        buildId: "build-1",
        changelog: "Fix <script>injection</script>",
      });

      expect(client.builds.createLocalization).toHaveBeenCalledWith(
        expect.objectContaining({
          whatsNew: "Fix script>injection/script>",
        })
      );
    });
  });

  // ── expireBuild ─────────────────────────────────────────────────────────

  describe("expireBuild", () => {
    it("delegates to client.builds.expireBuild", async () => {
      const client = createMockClient();
      await expireBuild(client, "build-123");
      expect(client.builds.expireBuild).toHaveBeenCalledWith("build-123");
    });
  });
});
