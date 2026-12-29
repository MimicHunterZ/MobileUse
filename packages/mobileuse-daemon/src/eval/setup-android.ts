import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { ensureMobileUseHome, type MobileUsePaths, resolveMobileUsePaths } from "../paths.ts";
import {
  compilerVersion,
  type KotlinJar,
  kotlinJars,
  matchesJar,
  missingFile,
  snippetVersion,
  verifiedKotlin,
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

async function localJar(dir: string, jar: KotlinJar, signal: AbortSignal) {
  const cached = join(dir, jar.path);
  for await (const path of candidates(cached, jar)) {
    // A copy may follow links. Read failures in optional caches skip only that candidate.
    signal.throwIfAborted();
    let bytes: Buffer;
    try {
      const file = await stat(path);
      if (!file.isFile() || file.size !== jar.size) continue;
      bytes = await readFile(path, { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (path === cached && !missingFile(error)) throw error;
      continue;
    }
    if (hash("sha256", bytes) === jar.sha256) return bytes;
  }
  return undefined;
}

async function prepareJar(dir: string, stage: string, jar: KotlinJar, signal: AbortSignal) {
  const destination = join(stage, jar.path);
  const bytes = await localJar(dir, jar, signal);
  if (bytes) return writeFile(destination, bytes, { flag: "wx", signal });
  const url = `https://repo.maven.apache.org/maven2/${jar.mavenPath}`;
  try {
    const stalled = new AbortController();
    using timer = setTimeout(() => stalled.abort(new Error("Download stalled")), 120_000);
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.any([signal, stalled.signal]),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    timer.refresh();
    await pipeline(
      response.body,
      async function* (chunks) {
        let size = 0;
        for await (const chunk of chunks) {
          timer.refresh();
          size += chunk.length;
          if (size > jar.size) throw new Error(`Response exceeds ${jar.size} bytes`);
          yield chunk;
        }
      },
      createWriteStream(destination, { flags: "wx" }),
    );
  } catch (error) {
    signal.throwIfAborted();
    const reason = error instanceof Error && error.cause ? error.cause : error;
    throw new Error(`Cannot save ${url} to ${destination}. ${reason}`);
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
  if (saved) await rm(backup, { recursive: true });
}

// Serialize only the final recheck and rename. A slow download cannot block a
// second setup with a complete local cache. Never move a valid installation.
async function publish(dir: string, stage: string, signal: AbortSignal) {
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
    if (!current) await replaceInstallation(dir, stage, signal);
  } finally {
    await rmdir(lock);
  }
}

async function installKotlin(dir: string) {
  if (await verifiedKotlin(dir)) return;
  await mkdir(dirname(dir), { recursive: true });
  const stage = await mkdtemp(`${dir}.setup-`);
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
    // Verify the staged bytes, even when the source matched before copying.
    for (const jar of kotlinJars) {
      if (!(await matchesJar(join(stage, jar.path), jar, signal)))
        throw new Error(`SHA-256 mismatch for ${jar.file}.`);
    }
    await publish(dir, stage, signal);
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    await rm(stage, { force: true, recursive: true });
  }
}

export async function setupAndroid(paths: MobileUsePaths = resolveMobileUsePaths()) {
  try {
    const path = kotlinDirectory(paths.homeDir);
    const sdk = await checkEnvironment();
    ensureMobileUseHome(paths);
    await installKotlin(path);
    return { path, compilerVersion, snippetVersion, ...sdk };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new RpcProtocolError("COMPILE_ERROR", `${reason} Retry mobileuse setup android.`);
  }
}
