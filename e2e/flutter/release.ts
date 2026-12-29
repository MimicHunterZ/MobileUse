import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const sdk =
  /io[./]github[./]mimichunterz[./:]mobileuse|mobileuse_flutter|org[./]lsposed[./]hiddenapibypass/;

export type Mode = "debug" | "release";
export function checkApk(app: string, mode: Mode | "profile", version: string) {
  const size = join(app, "build/release-size");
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
    for (const module of ["sdk", "flutter", "core", "protocol", "transport"]) {
      const coordinate = `io.github.mimichunterz:mobileuse-${module}:`;
      const resolved = graph.split("\n").filter((line) => line.includes(coordinate));
      assert(resolved.length, `Missing ${coordinate}${version}`);
      for (const line of resolved) {
        const selected = line.split(coordinate).at(-1)?.split(" -> ").at(-1)?.split(" ")[0];
        assert.equal(selected, version, line);
      }
    }
    assert(manifest.includes("io.github.mimichunterz.mobileuse.sdk.MobileUseInitializer"));
    for (const [service, provider] of Object.entries({
      NodeProvider: "FlutterProvider",
      FlutterEvalService: "AndroidFlutterEvalService",
    })) {
      const file = `META-INF/services/io.github.mimichunterz.mobileuse.core.${service}`;
      assert(entries.includes(file));
      assert(read(file).includes(`io.github.mimichunterz.mobileuse.flutter.${provider}`));
      assert(dex.includes(`Lio/github/mimichunterz/mobileuse/flutter/${provider};`));
    }
    assert(dex.includes("io.github.mimichunterz.mobileuse/tree"));
    assert(read("assets/flutter_assets/kernel_blob.bin").includes("MobileUseFlutter"));
    return;
  }

  const aot = read("lib/arm64-v8a/libapp.so");
  assert(aot.startsWith("\x7fELF"));
  if (mode === "profile") {
    // Flutter may register the Java no-op in Profile and keep Dart source URIs.
    assert(!sdk.test(graph.replaceAll("project :mobileuse_flutter", "")));
    assert(!sdk.test(manifest) && !sdk.test(entries));
    const runtime =
      /Lio\/github\/mimichunterz\/mobileuse\/(?!flutter\/(?:MobileUsePlugin|MobileUseFlutter|entry\/R[^;]*);)|hiddenapibypass/;
    assert(!runtime.test(dex), "MobileUse implementation in Profile DEX");
    if (dex.includes("Lio/github/mimichunterz/mobileuse/flutter/MobileUseFlutter;")) {
      const code = execFileSync(
        "apkanalyzer",
        [
          "dex",
          "code",
          "--class",
          "io.github.mimichunterz.mobileuse.flutter.MobileUseFlutter",
          apk,
        ],
        { encoding: "utf8" },
      );
      for (const name of ["onAttachedToEngine", "onDetachedFromEngine"]) {
        const body = code.split(`.method public ${name}(`)[1]?.split(".end method")[0];
        assert(body, `Missing Profile callback ${name}`);
        const instructions = body
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => /^[a-z]/.test(line));
        assert.deepEqual(instructions, ["return-void"], name);
      }
    }
    assert(
      !/ext\.mobileuse\.eval|mobileuse\/tree|MobileUseEvalBridge/.test(aot),
      "Dart bridge in Profile",
    );
    return;
  }
  const mapping = readFileSync(join(app, "build/app/outputs/mapping/release/mapping.txt"), "utf8");
  for (const [name, content] of Object.entries({ graph, manifest, entries, dex, mapping })) {
    assert(!sdk.test(content) && !content.includes("MobileUseFlutter"), `SDK found in ${name}`);
  }
  checkAot(aot, join(size, "trace.arm64-v8a.json"));
}

function checkAot(aot: string, file: string) {
  const trace = readFileSync(file, "utf8");
  assert(trace.includes("package:snapshot_demo/main.dart"));
  assert(!sdk.test(trace) && !trace.includes("MobileUseFlutter"), "SDK found in precompiler trace");
  // Flutter's generated registrant retains the exception message after tree shaking.
  const code = aot.replace("`mobileuse_flutter` threw an error: ", "");
  assert(!sdk.test(code) && !code.includes("MobileUseFlutter"), "SDK found in Dart AOT");
}

export function checkIos(app: string, mode: Mode, variant: string) {
  const debug = mode === "debug";
  const bundle = join(app, "build/ios", debug ? "iphonesimulator" : "iphoneos", "Runner.app");
  const framework = join(bundle, "Frameworks/mobileuse_flutter.framework/mobileuse_flutter");
  const runners = ["Runner", "Runner.debug.dylib"]
    .map((name) => join(bundle, name))
    .filter((f) => existsSync(f));
  const tool = (...args: string[]) =>
    execFileSync("xcrun", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const links = tool("otool", "-L", ...runners);
  assert(links.includes("Flutter.framework/Flutter"));
  const dynamic = variant === "dynamic";
  assert.equal(links.includes("mobileuse_flutter.framework/mobileuse_flutter"), dynamic);
  assert.equal(existsSync(framework), dynamic);
  const read = (file: string) => readFileSync(join(app, file), "utf8");
  if (variant === "spm") {
    assert.match(
      read("ios/Flutter/ephemeral/Packages/FlutterGeneratedPluginSwiftPackage/Package.swift"),
      /\.product\(name: "mobileuse-flutter", package: "mobileuse_flutter"\)/,
    );
  } else {
    assert.match(read("ios/Podfile.lock"), /mobileuse_flutter \([^)]+\):\s+- Flutter/);
  }
  // Flutter's generated Objective-C registrant still calls an empty plugin in Release.
  assert.match(
    read("ios/Runner/GeneratedPluginRegistrant.m"),
    /\[MobileUsePlugin registerWithRegistrar:/,
  );
  const binaries = dynamic ? [...runners, framework] : runners;
  const symbols = tool("nm", "-U", ...binaries);
  const native = binaries.map((file) => readFileSync(file, "latin1")).join("\n");
  assert(native.includes("MobileUsePlugin"));
  const assets = join(bundle, "Frameworks/App.framework");
  const kernel = join(assets, "flutter_assets/kernel_blob.bin");
  assert.equal(existsSync(kernel), debug);
  if (debug) {
    for (const symbol of [
      "_OBJC_CLASS_$_MobileUsePlugin",
      "_OBJC_CLASS_$_MobileUseBootstrap",
      "_MobileUseSetForeground",
      "_MobileUseFlutterInstallPlatformViewTracking",
      "SimulatorServer",
      "FlutterProvider",
      "FlutterEvalChannel",
    ])
      assert(symbols.includes(symbol), symbol);
    assert(native.includes("io.github.mimichunterz.mobileuse/tree"));
    assert(readFileSync(kernel, "latin1").includes("MobileUseFlutter"));
    return;
  }
  // Xcode emits one compatibility pointer per Swift module, even for empty modules.
  const compatibility =
    /__swift_FORCE_LOAD_\$_swiftCompatibility56_\$_MobileUse(?:Core|Protocol|Transport|UIKit)?(?=[\0\n]|$)/g;
  const runtime =
    /MobileUse(?!Plugin)|SimulatorServer|NodeRegistry|FlutterProvider|FlutterEvalChannel|SWIFTUI_VIEW_DEBUG|MOBILEUSE_RECORD_CREATION|io\.github\.mimichunterz\.mobileuse/;
  // Raw Mach-O bytes also contain unrelated file paths from the linker debug map.
  const literals = tool("otool", "-v", "-s", "__TEXT", "__cstring", ...binaries);
  const evidence = [links, symbols, literals].join("\n").replace(compatibility, "");
  const leak =
    runtime.exec(evidence) ??
    /SWIFTUI_VIEW_DEBUG|MOBILEUSE_RECORD_CREATION|io\.github\.mimichunterz\.mobileuse/.exec(native);
  assert(!leak, `SDK runtime found in iOS release: ${leak?.[0]}`);
  // The generated registrar calls this Objective-C thunk. Verify the arm64
  // implementation returns immediately, even if no known SDK strings survive.
  const disassembly = tool("otool", "-tv", dynamic ? framework : join(bundle, "Runner"));
  const stub = /MobileUsePluginC8register4with[^:\n]*To:\n[0-9a-f]+\s+ret\b/;
  assert(stub.test(disassembly), "Expected an empty iOS plugin registrar");
  const aot = readFileSync(join(assets, "App"), "latin1");
  assert(/kDart(?:IsolateSnapshotInstructions|SnapshotText)/.test(aot));
  checkAot(aot, join(app, "build/release-size/trace.arm64.json"));
}
