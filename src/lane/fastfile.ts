import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { _registerLane, type LaneDefinition } from "./index.js";

const FASTFILE_NAMES = ["Fastfile.ts", "Fastfile.js", "Fastfile.mts", "Fastfile.mjs"];

export async function loadFastfile(dir?: string): Promise<{
  path: string;
  laneCount: number;
}> {
  const baseDir = dir ?? process.cwd();
  let fastfilePath: string | null = null;

  // Search for Fastfile in common locations
  const searchDirs = [
    baseDir,
    join(baseDir, "fastlane"),
    join(baseDir, "fastnode"),
  ];

  for (const searchDir of searchDirs) {
    for (const name of FASTFILE_NAMES) {
      const candidate = resolve(searchDir, name);
      if (existsSync(candidate)) {
        fastfilePath = candidate;
        break;
      }
    }
    if (fastfilePath) break;
  }

  if (!fastfilePath) {
    throw new Error(
      `No Fastfile found. Searched for ${FASTFILE_NAMES.join(", ")} in:\n` +
      searchDirs.map((d) => `  - ${d}`).join("\n") +
      "\n\nRun 'fastnode init' to create one."
    );
  }

  // Dynamic import of the Fastfile
  // For TypeScript files, the user needs tsx or ts-node registered
  const module = await import(fastfilePath);

  // Register all exported lanes
  let laneCount = 0;
  for (const [exportName, value] of Object.entries(module)) {
    if (isLaneDefinition(value)) {
      _registerLane(exportName, value);
      laneCount++;
    }
  }

  if (laneCount === 0) {
    throw new Error(
      `Fastfile at ${fastfilePath} has no exported lanes. ` +
      `Export functions wrapped with lane() or privateLane().`
    );
  }

  return { path: fastfilePath, laneCount };
}

function isLaneDefinition(value: unknown): value is LaneDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    "callback" in value &&
    typeof (value as LaneDefinition).callback === "function" &&
    "isPrivate" in value
  );
}

export function generateFastfileTemplate(): string {
  return `import { lane, privateLane, beforeAll, afterAll, action } from "fastnode";
import type { LaneContext } from "fastnode/lane";

// ── Hooks ──────────────────────────────────────────────────────────────────

beforeAll(async (ctx: LaneContext) => {
  console.log(\`Running lane: \${ctx.laneName}\`);
});

afterAll(async (ctx: LaneContext) => {
  console.log(\`Finished lane: \${ctx.laneName}\`);
});

// ── Lanes ──────────────────────────────────────────────────────────────────

export const beta = lane("ios", async (ctx) => {
  // Create certificate
  const certResult = await action.cert({
    development: false,
  });

  // Get provisioning profile
  await action.sigh({
    app_identifier: "com.example.app",
  });

  // Build the app
  await action.build_app({
    scheme: "MyApp",
    export_method: "app-store-connect",
  });

  // Upload to TestFlight
  await action.upload_to_testflight({
    changelog: "Bug fixes and improvements",
  });
});

export const release = lane("ios", async (ctx) => {
  // Upload to App Store
  await action.deliver({
    submit_for_review: true,
  });
});

export const tests = lane(async (ctx) => {
  await action.run_tests({
    scheme: "MyAppTests",
  });
});
`;
}
