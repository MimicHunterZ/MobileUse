import { existsSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

function kotlinHomes(): string[] {
  const { KOTLIN_HOME, PATH, ProgramFiles } = process.env;
  if (KOTLIN_HOME) return [KOTLIN_HOME];
  const homes: string[] = [];
  for (const dir of PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    const launcher = join(dir, process.platform === "win32" ? "kotlinc.bat" : "kotlinc");
    if (!existsSync(launcher)) continue;
    const home = dirname(dirname(realpathSync(launcher)));
    homes.push(home, join(home, "libexec"));
  }
  const studio =
    process.platform === "darwin"
      ? "/Applications/Android Studio.app/Contents"
      : process.platform === "win32"
        ? join(ProgramFiles ?? "C:\\Program Files", "Android", "Android Studio")
        : "/opt/android-studio";
  homes.push(join(studio, "plugins", "Kotlin", "kotlinc"));
  return homes;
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
  const versions = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const jar = versions
    .filter((version) => pattern.test(version))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((version) => join(folder, version, name))
    .find((path) => existsSync(path));
  if (!jar)
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      `Missing ${name} in ${folder}. Check ANDROID_HOME and the installed Android SDK.`,
    );
  return jar;
}

export async function androidToolchain() {
  const kotlin = kotlinHomes()
    .map((home) => ({
      compiler: join(home, "lib", "kotlin-compiler.jar"),
      stdlib: join(home, "lib", "kotlin-stdlib.jar"),
    }))
    .find(({ compiler, stdlib }) => existsSync(compiler) && existsSync(stdlib));
  if (!kotlin)
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      "Kotlin compiler not found. Set KOTLIN_HOME to the kotlinc installation directory.",
    );
  const sdk = sdkHome();
  const [android, d8] = await Promise.all([
    latestJar(join(sdk, "platforms"), "android.jar", /^android-\d+(?:\.\d+)*$/),
    latestJar(join(sdk, "build-tools"), "lib/d8.jar", /^\d+(?:\.\d+)*$/),
  ]);
  return { ...kotlin, android, d8 };
}
