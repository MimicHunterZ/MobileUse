import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, it } from "vitest";
import { build } from "./build.ts";

const app = join(import.meta.dirname, "build/snapshot_demo");
const size = join(app, "build/release-size");
beforeAll(() => {
  build();
  execFileSync(
    "flutter",
    [
      "build",
      "apk",
      "--release",
      "--target-platform=android-arm64",
      "--analyze-size",
      `--code-size-directory=${size}`,
    ],
    { cwd: app, stdio: "inherit" },
  );
}, 600000);
const sdk =
  /io[./]github[./]mimichunterz[./]mobileuse|mobileuse_flutter|org[./]lsposed[./]hiddenapibypass/;
it.each(["debug", "release"])("verifies SDK isolation in %s APK", (mode) => {
  const graph = execFileSync(
    "./gradlew",
    [
      "-q",
      "-Ptarget-platform=android-arm64",
      ":app:dependencies",
      "--configuration",
      `${mode}RuntimeClasspath`,
    ],
    { cwd: join(app, "android"), encoding: "utf8" },
  );
  const apk = join(app, `build/app/outputs/flutter-apk/app-${mode}.apk`);
  const manifest = execFileSync("apkanalyzer", ["manifest", "print", apk], { encoding: "utf8" });
  const read = (path: string) =>
    execFileSync("unzip", ["-p", apk, path], { maxBuffer: 128 * 1024 * 1024 }).toString("latin1");
  const entries = execFileSync("unzip", ["-Z1", apk], { encoding: "utf8" });
  const dex = read("classes*.dex");
  assert(graph.includes(`io.flutter:flutter_embedding_${mode}`) && !graph.includes("FAILED"));
  assert(manifest.includes("dev.mobileuse.snapshot_demo") && dex.startsWith("dex\n"));
  if (mode === "debug") {
    assert(graph.includes("project :mobileuse_flutter") && graph.includes("hiddenapibypass"));
    assert(manifest.includes("io.github.mimichunterz.mobileuse.sdk.MobileUseInitializer"));
    assert(
      entries.includes("META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider"),
    );
    assert(dex.includes("Lio/github/mimichunterz/mobileuse/flutter/FlutterProvider;"));
    assert(read("assets/flutter_assets/kernel_blob.bin").includes("MobileUseFlutter"));
    return;
  }

  const mapping = readFileSync(join(app, "build/app/outputs/mapping/release/mapping.txt"), "utf8");
  const trace = readFileSync(join(size, "trace.arm64-v8a.json"), "utf8");
  assert(trace.includes("package:snapshot_demo/main.dart"));
  for (const [name, content] of Object.entries({ graph, manifest, entries, dex, mapping, trace })) {
    assert(!sdk.test(content) && !content.includes("MobileUseFlutter"), `SDK found in ${name}`);
  }
  const aot = read("lib/arm64-v8a/libapp.so");
  assert(aot.startsWith("\x7fELF"));
  // Flutter's generated registrant retains the exception message after tree shaking.
  const code = aot.replace("`mobileuse_flutter` threw an error: ", "");
  assert(!sdk.test(code) && !code.includes("MobileUseFlutter"), "SDK found in Dart AOT");
});
