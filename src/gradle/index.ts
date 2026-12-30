import { spawn } from "node:child_process";
import { chmod, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// ── Types ──────────────────────────────────────────────────────────────────

export type AndroidOutputType = "aab" | "apk" | "both";

export interface GradleBuildOptions {
  /** The android/ dir or app root containing `gradlew`. */
  projectDir: string;
  /** Which artifact(s) to produce. */
  outputType: AndroidOutputType;
  /** Product flavor (e.g. "prod") — capitalized into the Gradle task name. */
  flavor?: string;
  /** Build type, defaults to "Release". */
  buildType?: string;
  /**
   * JVM args for the Gradle daemon. Defaults to a raised heap/metaspace
   * (`-Xmx3072m -XX:MaxMetaspaceSize=1024m`) because Expo's generated
   * `gradle.properties` caps metaspace at 512m, which OOMs on large RN
   * module graphs (Kotlin/AGP class metadata). Set to `null` to leave the
   * project's `gradle.properties` untouched.
   */
  jvmArgs?: string | null;
  /** Absolute (or resolvable) path to the keystore file. */
  keystorePath: string;
  keystorePassword: string;
  keyAlias: string;
  keyPassword: string;
  onOutput?: (chunk: string) => void;
  /** When aborted, the gradlew process group is killed to stop the build. */
  signal?: AbortSignal;
  /**
   * Environment for gradlew. The project's build scripts run inside it, so a
   * caller building someone else's code passes an allowlisted env here rather
   * than letting it inherit its own (secrets included). Default: inherit.
   */
  env?: NodeJS.ProcessEnv;
}

export interface GradleBuildResult {
  success: boolean;
  exitCode: number;
  aabPath?: string;
  apkPath?: string;
  logContent: string;
}

// ── Internal helpers ───────────────────────────────────────────────────────

/** Uppercase the first character (for variant/task name composition). */
function capitalize(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Spawn `./gradlew` with the given args, streaming stdout/stderr to the
 * optional `onOutput` callback and collecting full output.
 */
function runGradle(
  cwd: string,
  args: string[],
  onOutput?: (chunk: string) => void,
  signal?: AbortSignal,
  env?: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; output: string }> {
  return new Promise((res, rej) => {
    // detached:true makes the child a process-group leader so the whole Gradle
    // tree (daemon workers, kotlinc, etc.) can be signalled with kill(-pid).
    const proc = spawn("./gradlew", args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });

    const chunks: string[] = [];

    const killGroup = (sig: NodeJS.Signals) => {
      if (proc.pid === undefined) return;
      try { process.kill(-proc.pid, sig); }
      catch { try { proc.kill(sig); } catch { /* already gone */ } }
    };
    const onAbort = () => {
      chunks.push("\n[cancel] Cancellation requested — terminating Gradle...\n");
      onOutput?.("\n[cancel] Cancellation requested — terminating Gradle...\n");
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), 5_000);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    const handleData = (data: Buffer) => {
      const text = data.toString("utf-8");
      chunks.push(text);
      if (onOutput) onOutput(text);
    };

    proc.stdout.on("data", handleData);
    proc.stderr.on("data", handleData);
    proc.on("error", (err) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      rej(err);
    });
    proc.on("close", (code) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      res({ exitCode: code ?? 1, output: chunks.join("") });
    });
  });
}

/**
 * Recursively find the first file matching `ext` inside `dir`.
 */
async function findFileWithExtension(
  dir: string,
  ext: string,
): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.name.endsWith(ext) && !entry.isDirectory()) {
      return full;
    }
    if (entry.isDirectory()) {
      const found = await findFileWithExtension(full, ext);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Rewrite `versionCode` (and `versionName`, when given) in an app module's
 * Gradle file, Groovy (`versionCode 1`) or Kotlin DSL (`versionCode = 1`).
 * Returns the new source and whether each value was found.
 */
export function stampAndroidVersion(
  source: string,
  versionCode: number,
  versionName?: string | null,
): { source: string; versionCode: boolean; versionName: boolean } {
  let codeFound = false;
  let nameFound = false;
  let out = source.replace(/^(\s*versionCode)(\s*=\s*|\s+)\d+/m, (_m, key: string, sep: string) => {
    codeFound = true;
    return `${key}${sep}${versionCode}`;
  });
  if (versionName) {
    out = out.replace(/^(\s*versionName)(\s*=\s*|\s+)(["'])[^"'\n]*\3/m, (_m, key: string, sep: string, q: string) => {
      nameFound = true;
      return `${key}${sep}${q}${versionName}${q}`;
    });
  }
  return { source: out, versionCode: codeFound, versionName: nameFound };
}

/**
 * Stamp the build's version into `android/app/build.gradle(.kts)`. Play refuses
 * a versionCode it has seen, so each build must carry its own.
 */
export async function setAndroidVersion(
  projectDir: string,
  versionCode: number,
  versionName?: string | null,
): Promise<{ file: string; versionCode: boolean; versionName: boolean }> {
  for (const name of ["build.gradle", "build.gradle.kts"]) {
    const file = join(projectDir, "app", name);
    let source: string;
    try {
      source = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const result = stampAndroidVersion(source, versionCode, versionName);
    if (result.source !== source) await writeFile(file, result.source);
    return { file, versionCode: result.versionCode, versionName: result.versionName };
  }
  throw new Error(`No app/build.gradle or app/build.gradle.kts under ${projectDir}`);
}

/**
 * Resolve the directory that contains `gradlew`. Accepts either the app root
 * (which contains an `android/` subdirectory) or the `android/` dir itself.
 */
export async function detectAndroidDir(rootDir: string): Promise<string> {
  const root = resolve(rootDir);

  const hasGradlew = async (dir: string): Promise<boolean> => {
    try {
      const s = await stat(join(dir, "gradlew"));
      return s.isFile();
    } catch {
      return false;
    }
  };

  if (await hasGradlew(root)) return root;

  const androidDir = join(root, "android");
  if (await hasGradlew(androidDir)) return androidDir;

  throw new Error(
    `Could not find gradlew in ${root} or ${androidDir}. ` +
      `Pass the directory containing gradlew as projectDir.`,
  );
}

/**
 * Ensure `android/gradle.properties` grants the Gradle daemon enough heap and
 * metaspace. Expo's template sets `org.gradle.jvmargs=-Xmx2048m
 * -XX:MaxMetaspaceSize=512m`, which OOMs ("Metaspace") on large RN apps. We
 * replace (or append) the line with the requested args. Idempotent.
 */
async function ensureGradleMemory(
  projectDir: string,
  jvmArgs: string,
): Promise<void> {
  const file = join(projectDir, "gradle.properties");
  let contents = "";
  try {
    contents = await readFile(file, "utf-8");
  } catch {
    // No gradle.properties — create one with just the jvmargs line.
  }
  const line = `org.gradle.jvmargs=${jvmArgs}`;
  const re = /^org\.gradle\.jvmargs=.*$/m;
  if (re.test(contents)) {
    contents = contents.replace(re, line);
  } else {
    contents = contents.replace(/\s*$/, "") + `\n${line}\n`;
  }
  await writeFile(file, contents, "utf-8");
}

// ── Main entry point ─────────────────────────────────────────────────────────

/**
 * Build an Android app using Gradle (`./gradlew`).
 * This is the Android-side equivalent of `gym` (iOS).
 *
 * Steps:
 *  1. Resolve the gradlew directory.
 *  2. chmod +x gradlew so it's executable on fresh checkouts.
 *  3. Run the appropriate task(s) (bundle/assemble), injecting the signing
 *     config via standard AGP `-Pandroid.injected.signing.*` properties.
 *  4. Locate produced AAB/APK artifacts by globbing standard output paths.
 *  5. Return a GradleBuildResult.
 */
export async function buildAndroid(
  options: GradleBuildOptions,
): Promise<GradleBuildResult> {
  const projectDir = await detectAndroidDir(options.projectDir);

  const buildType = options.buildType ?? "Release";
  const flavorPart = options.flavor ? capitalize(options.flavor) : "";
  // Variant directory name used in build/outputs, e.g. "prodRelease" or "release".
  const variant = options.flavor
    ? options.flavor + capitalize(buildType)
    : buildType.charAt(0).toLowerCase() + buildType.slice(1);

  // Compose the gradle task names, e.g. "bundleProdRelease" / "assembleRelease".
  const bundleTask = `bundle${flavorPart}${capitalize(buildType)}`;
  const assembleTask = `assemble${flavorPart}${capitalize(buildType)}`;

  const tasks: string[] = [];
  if (options.outputType === "aab" || options.outputType === "both") {
    tasks.push(bundleTask);
  }
  if (options.outputType === "apk" || options.outputType === "both") {
    tasks.push(assembleTask);
  }

  // Standard AGP injected signing properties — understood by AGP/Gradle for
  // any signing-aware build task without editing build.gradle.
  const signingArgs = [
    `-Pandroid.injected.signing.store.file=${resolve(options.keystorePath)}`,
    `-Pandroid.injected.signing.store.password=${options.keystorePassword}`,
    `-Pandroid.injected.signing.key.alias=${options.keyAlias}`,
    `-Pandroid.injected.signing.key.password=${options.keyPassword}`,
  ];

  // `--no-daemon`: build runners are ephemeral and re-run back-to-back. A
  // persistent Gradle daemon (with our raised heap) survives between builds and
  // stacks up, exhausting RAM on small runners. No-daemon keeps each build to a
  // single short-lived JVM.
  const args = [...tasks, "--no-daemon", ...signingArgs];

  const fullOutput: string[] = [];
  const onOutput = (chunk: string) => {
    fullOutput.push(chunk);
    if (options.onOutput) options.onOutput(chunk);
  };

  // Make gradlew executable (fresh checkouts may lack the +x bit).
  await chmod(join(projectDir, "gradlew"), 0o755).catch(() => {});

  // Raise the daemon's heap/metaspace unless the caller opted out (null).
  const jvmArgs =
    options.jvmArgs === undefined
      ? "-Xmx3072m -XX:MaxMetaspaceSize=1024m -Dfile.encoding=UTF-8"
      : options.jvmArgs;
  if (jvmArgs) {
    await ensureGradleMemory(projectDir, jvmArgs);
  }

  const result = await runGradle(projectDir, args, onOutput, options.signal, options.env);

  if (result.exitCode !== 0) {
    return {
      success: false,
      exitCode: result.exitCode,
      logContent: fullOutput.join(""),
    };
  }

  // ── Locate artifacts ──────────────────────────────────────────────────

  let aabPath: string | undefined;
  let apkPath: string | undefined;

  if (options.outputType === "aab" || options.outputType === "both") {
    const bundleDir = join(
      projectDir,
      "app",
      "build",
      "outputs",
      "bundle",
      variant,
    );
    const found = await findFileWithExtension(bundleDir, ".aab");
    if (found) aabPath = found;
  }

  if (options.outputType === "apk" || options.outputType === "both") {
    const apkDir = join(
      projectDir,
      "app",
      "build",
      "outputs",
      "apk",
      variant,
    );
    const found = await findFileWithExtension(apkDir, ".apk");
    if (found) apkPath = found;
  }

  return {
    success: true,
    exitCode: 0,
    aabPath,
    apkPath,
    logContent: fullOutput.join(""),
  };
}
