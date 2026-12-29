import { hash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, assert, expect, it, onTestFinished, vi } from "vitest";
import { resolveMobileUsePaths } from "../paths.ts";
import { compileKotlin } from "./kotlin.ts";
import { kotlinJars, verifyJar } from "./kotlin-jars.ts";
import { setupAndroid } from "./setup-android.ts";
import { androidSdk, androidToolchain } from "./toolchain.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mobileuse-sdk-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  vi.stubEnv("ANDROID_HOME", root);
  function add(file: string) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    return path;
  }
  return { root, add };
}

it("selects the latest numeric platform and build tools with their own JARs independently", async () => {
  const { add } = fixture();
  add("platforms/android-37.9/android.jar");
  const android = add("platforms/android-37.10/android.jar");
  add("platforms/android-38-preview/android.jar");
  add("platforms/android-39/other.jar");
  add("build-tools/35.0.9/lib/d8.jar");
  const d8 = add("build-tools/35.0.10/lib/d8.jar");
  add("build-tools/36.0.0-rc1/lib/d8.jar");
  add("build-tools/36.0.0/lib/d8.jar/file");
  await expect(androidSdk()).resolves.toEqual({ android, d8 });
});

it("reports the missing Android component with an SDK remedy", async () => {
  const { root, add } = fixture();
  add("build-tools/35.0.0/lib/d8.jar");
  await expect(androidSdk()).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/android\.jar.*ANDROID_HOME/),
  });
  add("other/platforms/android-35/android.jar");
  vi.stubEnv("ANDROID_HOME", undefined);
  vi.stubEnv("ANDROID_SDK_ROOT", join(root, "other"));
  await expect(androidSdk()).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/d8\.jar.*Build Tools/),
  });
});

it("reports the first SDK read error when no lower version is usable", async () => {
  const { root, add } = fixture();
  const d8 = add("build-tools/35.0.0/lib/d8.jar");
  for (const version of [35, 36]) {
    const folder = join(root, `platforms/android-${version}`);
    mkdirSync(folder, { recursive: true });
    symlinkSync("android.jar", join(folder, "android.jar"));
  }
  await expect(androidSdk()).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/ANDROID_HOME.*ELOOP.*android-36/),
  });
  const android = add("platforms/android-34/android.jar");
  await expect(androidSdk()).resolves.toEqual({ android, d8 });
});

it("rejects a classpath separator in MOBILEUSE_HOME before setup or compilation", async () => {
  const { root } = fixture();
  const home = join(root, `bad${delimiter}home`);
  const failure = {
    code: "COMPILE_ERROR",
    message: expect.stringMatching(
      new RegExp(`MOBILEUSE_HOME.*classpath separator "${delimiter}"`),
    ),
  };
  await expect(setupAndroid(resolveMobileUsePaths(home))).rejects.toMatchObject(failure);
  await expect(compileKotlin("42", new AbortController().signal, home)).rejects.toMatchObject(
    failure,
  );
  expect(existsSync(home)).toBe(false);
});

it("checks the shared root of android.jar and D8 before running Java", async () => {
  const { root, add } = fixture();
  const sdk = `bad${delimiter}sdk`;
  add(`${sdk}/platforms/android-35/android.jar`);
  add(`${sdk}/build-tools/35.0.0/lib/d8.jar`);
  vi.stubEnv("ANDROID_HOME", undefined);
  vi.stubEnv("ANDROID_SDK_ROOT", join(root, sdk));
  vi.stubEnv("PATH", root);
  const failure = {
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/ANDROID_HOME.*D8.*classpath separator/),
  };
  await expect(androidSdk()).rejects.toMatchObject(failure);
  await expect(setupAndroid(resolveMobileUsePaths(root))).rejects.toMatchObject(failure);
});

it("streams a linked candidate into an independent JAR and discards a bad copy", async () => {
  const { root, add } = fixture();
  const source = add("source.jar");
  const link = join(root, "link.jar");
  const destination = join(root, "staged.jar");
  const bytes = Buffer.alloc(1024 * 1024 + 17, 42);
  const [compiler] = kotlinJars;
  assert(compiler);
  const jar = { ...compiler, size: bytes.length, sha256: hash("sha256", bytes) };
  const copy = { destination, optional: true };
  const { signal } = new AbortController();
  symlinkSync(source, link);
  writeFileSync(source, Buffer.alloc(bytes.length));
  expect(await verifyJar(link, jar, signal, copy)).toBe(false);
  expect(existsSync(destination)).toBe(false);
  writeFileSync(source, bytes);
  expect(await verifyJar(link, jar)).toBe(false);
  expect(await verifyJar(link, jar, signal, copy)).toBe(true);
  await expect(verifyJar(link, jar, signal, copy)).rejects.toMatchObject({ code: "EEXIST" });
  rmSync(source);
  expect(await verifyJar(destination, jar)).toBe(true);
});

it("preserves a cache read error instead of reporting a missing compiler", async () => {
  const { root } = fixture();
  symlinkSync("toolchains", join(root, "toolchains"), "dir");
  await expect(compileKotlin("42", new AbortController().signal, root)).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringContaining("ELOOP"),
  });
});

it("refuses system Kotlin and other versions without attempting a download", async () => {
  const { root, add } = fixture();
  add("platforms/android-35/android.jar");
  add("build-tools/35.0.0/lib/d8.jar");
  add("lib/kotlin-compiler.jar");
  add("lib/kotlin-stdlib.jar");
  add("toolchains/kotlin/9.9.9/lib/kotlin-compiler-embeddable-9.9.9.jar");
  vi.stubEnv("KOTLIN_HOME", root);
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  await expect(androidToolchain(new AbortController().signal, root)).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringContaining("mobileuse setup android"),
  });
  expect(fetch).not.toHaveBeenCalled();
});
