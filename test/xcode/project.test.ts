import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock modules before importing the source
vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

vi.mock("node:util", () => ({
  promisify: (fn: any) => fn,
}));

vi.mock("../../src/xcode/platform.js", () => ({
  requireMacOS: vi.fn(),
}));

import { readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import {
  updateSigningSettings,
  setBuildNumber,
  setVersionNumber,
  readBuildSettings,
  replaceBuildSetting,
} from "../../src/xcode/project.js";

const mockReadFile = vi.mocked(readFile);
const mockWriteFile = vi.mocked(writeFile);
const mockExecFile = vi.mocked(execFile);

describe("updateSigningSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWriteFile.mockResolvedValue(undefined);
  });

  const basePbxproj = [
    'CODE_SIGN_STYLE = Automatic;',
    'DEVELOPMENT_TEAM = OLDTEAM;',
    'CODE_SIGN_IDENTITY = "Apple Development";',
    'PROVISIONING_PROFILE_SPECIFIER = "OldProfile";',
    'PROVISIONING_PROFILE = "old-uuid";',
  ].join("\n");

  it("replaces signing settings with manual style", async () => {
    mockReadFile.mockResolvedValue(basePbxproj);

    await updateSigningSettings({
      projectPath: "/path/to/MyApp.xcodeproj",
      teamId: "NEWTEAM",
      bundleIdentifier: "com.example.app",
      codeSignIdentity: "iPhone Distribution",
      automaticSigning: false,
      profileName: "NewProfile",
      profileUuid: "new-uuid",
    });

    expect(mockReadFile).toHaveBeenCalledWith(
      "/path/to/MyApp.xcodeproj/project.pbxproj",
      "utf-8"
    );
    expect(mockWriteFile).toHaveBeenCalledWith(
      "/path/to/MyApp.xcodeproj/project.pbxproj",
      expect.any(String)
    );

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain("CODE_SIGN_STYLE = Manual;");
    expect(written).toContain("DEVELOPMENT_TEAM = NEWTEAM;");
    expect(written).toContain('CODE_SIGN_IDENTITY = "iPhone Distribution";');
    expect(written).toContain("PROVISIONING_PROFILE_SPECIFIER = NewProfile;");
    expect(written).toContain('PROVISIONING_PROFILE = "new-uuid";');
  });

  it("replaces signing settings with automatic style", async () => {
    mockReadFile.mockResolvedValue(basePbxproj);

    await updateSigningSettings({
      projectPath: "/path/to/MyApp.xcodeproj",
      teamId: "TEAM1",
      bundleIdentifier: "com.example.app",
      codeSignIdentity: "Apple Development",
      automaticSigning: true,
    });

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain("CODE_SIGN_STYLE = Automatic;");
    expect(written).toContain("DEVELOPMENT_TEAM = TEAM1;");
  });

  it("defaults to Manual when automaticSigning is undefined", async () => {
    mockReadFile.mockResolvedValue(basePbxproj);

    await updateSigningSettings({
      projectPath: "/path/to/Proj.xcodeproj",
      teamId: "T",
      bundleIdentifier: "com.b",
      codeSignIdentity: "CI",
    });

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain("CODE_SIGN_STYLE = Manual;");
  });

  it("does not replace profileName when not provided", async () => {
    mockReadFile.mockResolvedValue(basePbxproj);

    await updateSigningSettings({
      projectPath: "/path/to/Proj.xcodeproj",
      teamId: "T",
      bundleIdentifier: "com.b",
      codeSignIdentity: "CI",
    });

    const written = mockWriteFile.mock.calls[0][1] as string;
    // Should still have old profile specifier since we only replace if provided
    expect(written).toContain('PROVISIONING_PROFILE_SPECIFIER = "OldProfile";');
  });

  it("does not replace profileUuid when not provided", async () => {
    mockReadFile.mockResolvedValue(basePbxproj);

    await updateSigningSettings({
      projectPath: "/path/to/Proj.xcodeproj",
      teamId: "T",
      bundleIdentifier: "com.b",
      codeSignIdentity: "CI",
    });

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain('PROVISIONING_PROFILE = "old-uuid";');
  });

  it("quotes values that contain dots", async () => {
    const content = 'CODE_SIGN_IDENTITY = "old.value";';
    mockReadFile.mockResolvedValue(content);

    await updateSigningSettings({
      projectPath: "/p.xcodeproj",
      teamId: "T",
      bundleIdentifier: "com.b",
      codeSignIdentity: "Apple Distribution: My Company (ABC123)",
    });

    const written = mockWriteFile.mock.calls[0][1] as string;
    // The identity has a dot-containing value, should be quoted
    expect(written).toContain('"Apple Distribution: My Company (ABC123)"');
  });
});

describe("setBuildNumber", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWriteFile.mockResolvedValue(undefined);
  });

  it("replaces CURRENT_PROJECT_VERSION", async () => {
    mockReadFile.mockResolvedValue("CURRENT_PROJECT_VERSION = 1;");

    await setBuildNumber("/path/to/MyApp.xcodeproj", "42");

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain("CURRENT_PROJECT_VERSION = 42;");
  });

  it("replaces quoted CURRENT_PROJECT_VERSION", async () => {
    mockReadFile.mockResolvedValue('CURRENT_PROJECT_VERSION = "10";');

    await setBuildNumber("/path/to/MyApp.xcodeproj", "99");

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain("CURRENT_PROJECT_VERSION = 99;");
  });

  it("reads and writes the correct pbxproj path", async () => {
    mockReadFile.mockResolvedValue("CURRENT_PROJECT_VERSION = 1;");

    await setBuildNumber("/my/project.xcodeproj", "5");

    expect(mockReadFile).toHaveBeenCalledWith(
      "/my/project.xcodeproj/project.pbxproj",
      "utf-8"
    );
    expect(mockWriteFile).toHaveBeenCalledWith(
      "/my/project.xcodeproj/project.pbxproj",
      expect.any(String)
    );
  });
});

describe("setVersionNumber", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWriteFile.mockResolvedValue(undefined);
  });

  it("replaces MARKETING_VERSION", async () => {
    mockReadFile.mockResolvedValue('MARKETING_VERSION = "1.0.0";');

    await setVersionNumber("/path/to/MyApp.xcodeproj", "2.1.0");

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain('MARKETING_VERSION = "2.1.0";');
  });

  it("replaces unquoted MARKETING_VERSION", async () => {
    mockReadFile.mockResolvedValue("MARKETING_VERSION = 1.0;");

    await setVersionNumber("/path/to/MyApp.xcodeproj", "3.0.0");

    const written = mockWriteFile.mock.calls[0][1] as string;
    expect(written).toContain('MARKETING_VERSION = "3.0.0";');
  });
});

describe("readBuildSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("parses xcodebuild -showBuildSettings output", async () => {
    mockExecFile.mockResolvedValue({
      stdout: [
        "Build settings for action build and target MyApp:",
        "    PRODUCT_NAME = MyApp",
        "    PRODUCT_BUNDLE_IDENTIFIER = com.example.myapp",
        "    CURRENT_PROJECT_VERSION = 42",
        "    MARKETING_VERSION = 1.2.3",
        "",
      ].join("\n"),
      stderr: "",
    } as any);

    const settings = await readBuildSettings({
      workspacePath: "/path/to/App.xcworkspace",
      scheme: "MyApp",
    });

    expect(settings.PRODUCT_NAME).toBe("MyApp");
    expect(settings.PRODUCT_BUNDLE_IDENTIFIER).toBe("com.example.myapp");
    expect(settings.CURRENT_PROJECT_VERSION).toBe("42");
    expect(settings.MARKETING_VERSION).toBe("1.2.3");
  });

  it("passes workspace and scheme to xcodebuild", async () => {
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

    await readBuildSettings({
      workspacePath: "/path/to/App.xcworkspace",
      scheme: "MyApp",
      configuration: "Release",
    });

    expect(mockExecFile).toHaveBeenCalledWith("xcodebuild", [
      "-showBuildSettings",
      "-workspace",
      "/path/to/App.xcworkspace",
      "-scheme",
      "MyApp",
      "-configuration",
      "Release",
    ]);
  });

  it("passes project instead of workspace", async () => {
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

    await readBuildSettings({
      projectPath: "/path/to/App.xcodeproj",
      scheme: "MyApp",
    });

    expect(mockExecFile).toHaveBeenCalledWith("xcodebuild", [
      "-showBuildSettings",
      "-project",
      "/path/to/App.xcodeproj",
      "-scheme",
      "MyApp",
    ]);
  });

  it("prefers workspace over project when both provided", async () => {
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

    await readBuildSettings({
      workspacePath: "/ws.xcworkspace",
      projectPath: "/proj.xcodeproj",
      scheme: "S",
    });

    const args = mockExecFile.mock.calls[0][1] as string[];
    expect(args).toContain("-workspace");
    expect(args).not.toContain("-project");
  });

  it("omits configuration when not provided", async () => {
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

    await readBuildSettings({ scheme: "S" });

    const args = mockExecFile.mock.calls[0][1] as string[];
    expect(args).not.toContain("-configuration");
  });

  it("returns empty object for empty output", async () => {
    mockExecFile.mockResolvedValue({ stdout: "", stderr: "" } as any);

    const settings = await readBuildSettings({ scheme: "S" });
    expect(settings).toEqual({});
  });

  it("skips lines that do not match build setting format", async () => {
    mockExecFile.mockResolvedValue({
      stdout: [
        "Build settings for action build:",
        "    KEY1 = value1",
        "Not a setting line",
        "    KEY2 = value2",
      ].join("\n"),
      stderr: "",
    } as any);

    const settings = await readBuildSettings({ scheme: "S" });
    expect(settings.KEY1).toBe("value1");
    expect(settings.KEY2).toBe("value2");
    expect(Object.keys(settings)).toHaveLength(2);
  });

  it("trims values with trailing whitespace", async () => {
    mockExecFile.mockResolvedValue({
      stdout: "    BUILD_DIR = /path/to/build   \n",
      stderr: "",
    } as any);

    const settings = await readBuildSettings({ scheme: "S" });
    expect(settings.BUILD_DIR).toBe("/path/to/build");
  });
});

describe("replaceBuildSetting (fastlane a43b8b8bf)", () => {
  const pbx = [
    '\t\t\t\tCODE_SIGN_IDENTITY = "Apple Development";',
    '\t\t\t\t"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "iPhone Developer";',
    '\t\t\t\t"CODE_SIGN_IDENTITY[sdk=macosx*][arch=*]" = "-";',
    '\t\t\t\tDEVELOPMENT_TEAM = OLDTEAM;',
    '\t\t\t\t"DEVELOPMENT_TEAM[sdk=iphoneos*]" = OLDTEAM2;',
    '\t\t\t\tPROVISIONING_PROFILE = "old";',
    '\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "Keep";',
    '\t\t\t\t"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]" = "KeepToo";',
    '\t\t\t\tOTHER_DEVELOPMENT_TEAM = UNTOUCHED;',
  ].join("\n");

  it("rewrites the plain key and every [sdk=...] variant", () => {
    const out = replaceBuildSetting(pbx, "CODE_SIGN_IDENTITY", "Apple Distribution");
    expect(out).toContain('CODE_SIGN_IDENTITY = "Apple Distribution";');
    expect(out).toContain('"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";');
    expect(out).toContain('"CODE_SIGN_IDENTITY[sdk=macosx*][arch=*]" = "Apple Distribution";');
    expect(out).not.toContain("iPhone Developer");
  });

  it("rewrites conditional DEVELOPMENT_TEAM but not keys that only end with it", () => {
    const out = replaceBuildSetting(pbx, "DEVELOPMENT_TEAM", "NEWTEAM");
    expect(out).toContain("DEVELOPMENT_TEAM = NEWTEAM;");
    expect(out).toContain('"DEVELOPMENT_TEAM[sdk=iphoneos*]" = NEWTEAM;');
    expect(out).toContain("OTHER_DEVELOPMENT_TEAM = UNTOUCHED;");
  });

  it("does not treat PROVISIONING_PROFILE as a prefix of _SPECIFIER", () => {
    const out = replaceBuildSetting(pbx, "PROVISIONING_PROFILE", "new-uuid");
    expect(out).toContain('PROVISIONING_PROFILE = "new-uuid";');
    expect(out).toContain('PROVISIONING_PROFILE_SPECIFIER = "Keep";');
    expect(out).toContain('"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]" = "KeepToo";');
  });

  it("keeps $ in values literally (no back-reference expansion)", () => {
    const out = replaceBuildSetting(pbx, "DEVELOPMENT_TEAM", "$(inherited) $1 $&");
    expect(out).toContain('DEVELOPMENT_TEAM = "$(inherited) $1 $&";');
    expect(out).toContain('"DEVELOPMENT_TEAM[sdk=iphoneos*]" = "$(inherited) $1 $&";');
  });

  it("updateSigningSettings writes the conditional team and identity too", async () => {
    vi.mocked(readFile).mockResolvedValue(pbx as any);
    vi.mocked(writeFile).mockResolvedValue(undefined);
    await updateSigningSettings({
      projectPath: "/p/App.xcodeproj",
      teamId: "TEAM9",
      bundleIdentifier: "com.example",
      codeSignIdentity: "Apple Distribution",
    });
    const written = vi.mocked(writeFile).mock.calls.at(-1)![1] as string;
    expect(written).toContain('"DEVELOPMENT_TEAM[sdk=iphoneos*]" = TEAM9;');
    expect(written).toContain('"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";');
  });
});
