import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { resolveMobileUsePaths } from "../paths.ts";
import { compilerVersion, missingFile, verifiedKotlin } from "./kotlin-jars.ts";

const run = promisify(execFile);

function classpathRoot(root: string, setting: string) {
  const path = resolve(root);
  if (path.includes(delimiter))
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      `Set ${setting} to a directory without the Java classpath separator "${delimiter}". Current path: ${path}`,
    );
  return path;
}

export function kotlinDirectory(home: string) {
  return join(classpathRoot(home, "MOBILEUSE_HOME"), "toolchains", "kotlin", compilerVersion);
}

function sdkHome() {
  const { ANDROID_HOME, ANDROID_SDK_ROOT, LOCALAPPDATA } = process.env;
  const sdk = ANDROID_HOME || ANDROID_SDK_ROOT;
  if (sdk) return sdk;
  if (process.platform === "darwin") return join(homedir(), "Library", "Android", "sdk");
  if (process.platform === "win32")
    return join(LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Android", "Sdk");
  return join(homedir(), "Android", "Sdk");
}

async function latestJar(folder: string, name: string, pattern: RegExp) {
  let failure: NodeJS.ErrnoException | undefined;
  function unavailable(error: NodeJS.ErrnoException) {
    if (!missingFile(error)) failure ??= error;
    return undefined;
  }
  const versions = (await readdir(folder).catch(unavailable)) ?? [];
  for (const version of versions
    .filter((v) => pattern.test(v))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))) {
    const path = join(folder, version, name);
    if ((await stat(path).catch(unavailable))?.isFile()) return path;
  }
  if (failure)
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      `Check ANDROID_HOME and SDK permissions. ${failure.message}`,
    );
  throw new RpcProtocolError(
    "COMPILE_ERROR",
    `Missing ${name} in ${folder}. Check ANDROID_HOME and install Android SDK Platform and Build Tools.`,
  );
}

export async function androidPlatformIssue(android: string, signal?: AbortSignal) {
  const entry = "android/app/Application.class";
  try {
    const { stdout } = await run("jar", ["tf", android, entry], { signal, timeout: 15_000 });
    if (!stdout.split(/\r?\n/).includes(entry)) throw new Error("Missing android.app.Application");
    return "";
  } catch (error) {
    signal?.throwIfAborted();
    return `Check jar on PATH, ANDROID_HOME and permissions, or reinstall the Android SDK Platform (${android}). ${error}`;
  }
}

export async function androidSdk() {
  const sdk = classpathRoot(sdkHome(), "ANDROID_HOME (Android SDK Platform and D8)");
  const [android, d8] = await Promise.all([
    latestJar(join(sdk, "platforms"), "android.jar", /^android-\d+(?:\.\d+)*$/),
    latestJar(join(sdk, "build-tools"), "lib/d8.jar", /^\d+(?:\.\d+)*$/),
  ]);
  return { android, d8 };
}

export async function androidToolchain(
  signal: AbortSignal,
  home = resolveMobileUsePaths().homeDir,
) {
  const kotlin = await verifiedKotlin(kotlinDirectory(home), signal);
  if (!kotlin) {
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      `Kotlin ${compilerVersion} toolchain missing or damaged. Run mobileuse setup android.`,
    );
  }
  return { ...kotlin, ...(await androidSdk()) };
}
