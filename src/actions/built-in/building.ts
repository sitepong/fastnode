import { registerAction } from "../index.js";
import type { ExportMethod } from "../../types/index.js";

registerAction({
  name: "build_app",
  aliases: ["gym", "build_ios_app", "build_mac_app"],
  description: "Build the iOS/macOS app using xcodebuild",
  async run(params, ctx) {
    const { buildApp } = await import("../../gym/index.js");
    const result = await buildApp({
      scheme: (params.scheme ?? ctx.get("SCHEME")) as string,
      workspace: params.workspace as string | undefined,
      project: params.project as string | undefined,
      configuration: params.configuration as string | undefined,
      exportMethod: (params.export_method ?? "app-store-connect") as ExportMethod,
      teamId: params.team_id as string | undefined,
      provisioningProfiles: params.export_options && typeof params.export_options === "object"
        ? (params.export_options as Record<string, unknown>).provisioningProfiles as Record<string, string> | undefined
        : undefined,
      codeSignIdentity: params.codesigning_identity as string | undefined,
      outputDirectory: params.output_directory as string | undefined,
      outputName: params.output_name as string | undefined,
      clean: params.clean as boolean | undefined,
      xcargs: params.xcargs as string | string[] | undefined,
      sdk: params.sdk as string | undefined,
      destination: params.destination as string | undefined,
      includeBitcode: params.include_bitcode as boolean | undefined,
      includeSymbols: params.include_symbols as boolean | undefined,
      onOutput: params.on_output as ((chunk: string) => void) | undefined,
    });
    ctx.set("IPA_OUTPUT_PATH", result.ipaPath);
    ctx.set("PKG_OUTPUT_PATH", result.pkgPath);
    ctx.set("DSYM_OUTPUT_PATH", result.dsymPath);
    ctx.set("XCODEBUILD_ARCHIVE", result.archivePath);
    ctx.set("GYM_BUILD_TIME", result.buildTime);
    return result;
  },
});

registerAction({
  name: "clean_build_artifacts",
  description: "Remove build artifacts (IPA, dSYM, etc.)",
  async run(params, ctx) {
    const { rm } = await import("node:fs/promises");
    const paths = [
      ctx.get<string>("IPA_OUTPUT_PATH"),
      ctx.get<string>("PKG_OUTPUT_PATH"),
      ctx.get<string>("DSYM_OUTPUT_PATH"),
    ].filter(Boolean) as string[];
    for (const p of paths) {
      await rm(p, { force: true }).catch(() => {});
    }
    return { cleaned: paths };
  },
});
