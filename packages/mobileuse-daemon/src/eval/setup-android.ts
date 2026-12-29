import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm, rmdir } from "node:fs/promises";
import { constants, homedir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import manifest from "../../package.json" with { type: "json" };
import { ensureMobileUseHome, type MobileUsePaths, resolveMobileUsePaths } from "../paths.ts";
import {
  compilerVersion,
  type KotlinJar,
  kotlinJars,
  snippetVersion,
  verifiedKotlin,
  verifyJar,
} from "./kotlin-jars.ts";
import { androidPlatformIssue, androidSdk, kotlinDirectory } from "./toolchain.ts";

const run = promisify(execFile);

async function checkEnvironment() {
  const { android, d8 } = await androidSdk();
  const options = { timeout: 15_000 };
  try {
    await run("java", ["-version"], options);
  } catch (error) {
    throw new Error(`Check java on PATH (use JDK 17+). ${error}`);
  }
  const issue = await androidPlatformIssue(android);
  if (issue) throw new Error(issue);
  try {
    await run("java", ["-cp", d8, "com.android.tools.r8.D8", "--version"], options);
  } catch (error) {
    throw new Error(`Check Java and Android SDK Build Tools (${d8}). ${error}`);
  }
  return { android, d8 };
}

function studioHome() {
  const { ProgramFiles } = process.env;
  if (process.platform === "darwin") return "/Applications/Android Studio.app/Contents";
  if (process.platform === "win32")
    return join(ProgramFiles ?? "C:\\Program Files", "Android", "Android Studio");
  return "/opt/android-studio";
}

async function* candidates(cached: string, jar: KotlinJar) {
  yield cached;
  const { GRADLE_USER_HOME, KOTLIN_HOME } = process.env;
  const gradle = join(
    GRADLE_USER_HOME || join(homedir(), ".gradle"),
    "caches/modules-2/files-2.1",
    jar.group,
    jar.name,
    jar.version,
  );
  for (const digest of await readdir(gradle).catch(() => [])) yield join(gradle, digest, jar.file);
  yield join(homedir(), ".m2/repository", jar.mavenPath);
  for (const home of [KOTLIN_HOME, join(studioHome(), "plugins/Kotlin/kotlinc")]) {
    if (!home) continue;
    yield join(home, "lib", jar.file);
    yield join(home, "lib", `${jar.name}.jar`);
    if (jar.name.endsWith("-embeddable"))
      yield join(home, "lib", jar.name.replace("-embeddable", ".jar"));
  }
}

class DownloadError extends Error {}

// Central can delegate the compiler to JetBrains. Only GitHub can supply its signed asset URL.
function compilerRedirect(jar: KotlinJar, hop: number, status: number, location: string | null) {
  if (jar.name !== "kotlin-compiler-embeddable" || !location) return;
  if (hop === 0 && status === 301) {
    const path = `kotlin/releases/download/v${jar.version}/${jar.file}`;
    if (location.match(/^https:\/\/github\.com\/jetbrains\/(.+)$/i)?.[1] === path)
      return `https://github.com/JetBrains/${path}`;
  }
  if (hop === 1 && status === 302) {
    const root =
      "https://release-assets.githubusercontent.com/github-production-release-asset/3432266/";
    const asset = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\?[^#]+$/i;
    if (location.startsWith(root) && asset.test(location.slice(root.length))) return location;
  }
  return undefined;
}

async function prepareJar(dir: string, stage: string, jar: KotlinJar, signal: AbortSignal) {
  const cached = join(dir, jar.path);
  const destination = join(stage, jar.path);
  for await (const path of candidates(cached, jar)) {
    signal.throwIfAborted();
    if (await verifyJar(path, jar, signal, { destination, optional: path !== cached })) return;
  }
  const url = `https://repo1.maven.org/maven2/${jar.mavenPath}`;
  const stalled = new AbortController();
  let hop = 0;
  try {
    using timer = setTimeout(() => stalled.abort(new Error("Download stalled")), 120_000);
    const options: RequestInit = {
      headers: {
        "User-Agent": `MobileUse/${manifest.version} (+https://github.com/MimicHunterZ/MobileUse)`,
      },
      redirect: "manual",
      signal: AbortSignal.any([signal, stalled.signal]),
    };
    let response = await fetch(url, options);
    while (!response.ok || !response.body) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      const next = compilerRedirect(jar, hop, response.status, location);
      if (!next) {
        const origin = location && URL.parse(location, response.url || url)?.origin;
        throw new DownloadError(
          `HTTP ${response.status}${origin ? ` (Location origin ${origin})` : ""}`,
        );
      }
      hop++;
      timer.refresh();
      response = await fetch(next, options);
    }
    timer.refresh();
    await pipeline(
      response.body,
      async function* (chunks) {
        let size = 0;
        for await (const chunk of chunks) {
          timer.refresh();
          size += chunk.length;
          if (size > jar.size) throw new DownloadError(`Response exceeds ${jar.size} bytes`);
          yield chunk;
        }
      },
      createWriteStream(destination, { flags: "wx" }),
    );
  } catch (error) {
    signal.throwIfAborted();
    let reason = error instanceof Error && error.cause ? error.cause : error;
    if (stalled.signal.aborted) reason = stalled.signal.reason;
    else if (hop === 2 && !(error instanceof DownloadError)) {
      // Keep OS errors such as ENOSPC, but never print a signed URL from fetch or stream errors.
      const code = (reason as NodeJS.ErrnoException)?.code;
      reason =
        code && Object.hasOwn(constants.errno, code)
          ? code
          : "GitHub release asset download failed";
    }
    throw new Error(`Cannot save ${url} to ${destination}. ${reason}`);
  }
}

// Cleanup cannot undo a publish or replace a failure and its recovery instructions.
async function cleanup(path: string, kind: "backup" | "lock" | "stage", warnings: string[]) {
  try {
    if (kind === "lock") await rmdir(path);
    else await rm(path, { recursive: true, force: true });
  } catch (error) {
    const hint = kind === "lock" ? " Remove the lock only if no setup is running." : "";
    warnings.push(`Cannot remove ${kind} ${path} (${error}).${hint}`);
  }
}

async function replaceInstallation(dir: string, stage: string, signal: AbortSignal) {
  // Keep the previous installation outside the staging tree. If rollback fails
  // the caller can still remove the staged files without deleting the backup.
  const backup = `${stage}.previous`;
  let saved = false;
  try {
    await rename(dir, backup);
    saved = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    signal.throwIfAborted();
    await rename(stage, dir);
  } catch (error) {
    if (!saved) throw error;
    try {
      await rename(backup, dir);
    } catch (rollback) {
      throw new Error(
        `Cannot publish Kotlin (${error}) or restore it (${rollback}). Previous installation kept at ${backup}.`,
      );
    }
    throw error;
  }
  return saved ? backup : undefined;
}

// Serialize only the final recheck and rename. A slow download cannot block a
// second setup with a complete local cache. Never move a valid installation.
async function publish(dir: string, stage: string, signal: AbortSignal, warnings: string[]) {
  const lock = `${dir}.lock`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    signal.throwIfAborted();
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline)
        throw new Error(`Setup busy. If no setup is running, remove stale lock ${lock}.`);
      await delay(100, undefined, { signal }).finally(() => signal.throwIfAborted());
    }
  }
  try {
    const current = await verifiedKotlin(dir, signal);
    signal.throwIfAborted();
    // On reuse the stage remains. A successful rename leaves only the old backup.
    return current ? stage : await replaceInstallation(dir, stage, signal);
  } finally {
    await cleanup(lock, "lock", warnings);
  }
}

async function installKotlin(dir: string, warnings: string[]) {
  if (await verifiedKotlin(dir)) return;
  await mkdir(dirname(dir), { recursive: true });
  const stage = await mkdtemp(`${dir}.setup-`);
  let remaining: string | undefined = stage;
  const interrupted = new AbortController();
  const { signal } = interrupted;
  const cancel = () => interrupted.abort(new Error("Setup interrupted."));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    await mkdir(join(stage, "lib"));
    await mkdir(join(stage, "snippet"));
    for (const jar of kotlinJars) {
      signal.throwIfAborted();
      await prepareJar(dir, stage, jar, signal);
    }
    // Verify the bytes on disk independently of the source and download.
    for (const jar of kotlinJars) {
      if (!(await verifyJar(join(stage, jar.path), jar, signal)))
        throw new Error(`SHA-256 mismatch for ${jar.file}.`);
    }
    remaining = await publish(dir, stage, signal, warnings);
  } finally {
    if (remaining) await cleanup(remaining, remaining === stage ? "stage" : "backup", warnings);
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

export async function setupAndroid(paths: MobileUsePaths = resolveMobileUsePaths()) {
  const warnings: string[] = [];
  try {
    const path = kotlinDirectory(paths.homeDir);
    const sdk = await checkEnvironment();
    ensureMobileUseHome(paths);
    await installKotlin(path, warnings);
    return { path, compilerVersion, snippetVersion, ...sdk, ...(warnings.length && { warnings }) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = [reason, ...warnings, "Retry mobileuse setup android."].join(" ");
    throw new RpcProtocolError("COMPILE_ERROR", message);
  }
}
