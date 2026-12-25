import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { createConnection, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { duplexPair } from "node:stream";
import {
  checkSchema,
  DaemonMethod,
  EvalReleaseParamsSchema,
  type FlutterEvalResolveRpcParams,
  FlutterEvalResolveRpcParamsSchema,
  type JsonValue,
  PROTOCOL_VERSION,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { buildKernelComponent } from "../../test/flutter-kernel.ts";
import { requestDaemon } from "../../test/request-daemon.ts";
import {
  AdbBackend,
  type AdbExecutor,
  type DeviceDiscoveryBackend,
} from "../discovery/adb-backend.ts";
import { AdbForwards } from "../discovery/adb-forwards.ts";
import { LockManager } from "../lock-manager.ts";
import { resolveMobileUsePaths } from "../paths.ts";
import { MobileUseDaemonServer } from "../server.ts";
import { AppLink } from "../session/app-link.ts";
import { Registry } from "../session/registry.ts";
import { formatDartSnippet, type PrepareDartOptions, parseDartSnippet } from "./dart.ts";
import { executeEval } from "./execute.ts";
import { mapVmEvaluateError } from "./flutter.ts";
import { FrontendServerPool, FrontendServerProcess } from "./flutter-frontend.ts";
import {
  extractAndroidKernelBlob,
  pruneKernelCache,
  readKernelHeader,
  resolveIosKernelBlob,
  synthesizePackageConfig,
  unzipKernelBlob,
} from "./flutter-kernel.ts";
import { discoverFlutterSdk, parseVmDartVersion } from "./flutter-toolchain.ts";
import { VmRpcError, VmServiceClient } from "./flutter-vm.ts";

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeApkAdb(
  apkPath: string,
  onCopy?: (destination: string) => void,
  timestamp = () => 1700000001,
): AdbExecutor {
  const remote = "/data/app/base.apk";
  return async (args, _timeout, _signal, output) => {
    const command = args.slice(2);
    if (command[0] === "shell" && command[1] === "pm" && command[2] === "path") {
      return { stdout: `package:${remote}\n`, stderr: "" };
    }
    if (command[1] === "stat") {
      expect(command).toEqual(["shell", "stat", "-c", "%s:%Y", remote]);
      return { stdout: `${statSync(apkPath).size}:${timestamp()}\n`, stderr: "" };
    }
    expect(command).toEqual(["shell", "-T", "cat", remote]);
    assert(output, "Expected binary APK transfer");
    expect(output.bytes).toBe(statSync(apkPath).size);
    writeFileSync(output.path, readFileSync(apkPath));
    onCopy?.(output.path);
    return { stdout: "", stderr: "" };
  };
}

function seedOldKernelCache(cacheRoot: string, app: string[], identity: string) {
  const scope = createHash("sha256").update(JSON.stringify(app)).digest("hex");
  const key = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  const dir = join(cacheRoot, scope, key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package_config.json"), '{"stale":true}');
  return key;
}

function deadPid(): number {
  const result = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  if (!result.pid) throw new Error("Failed to obtain exited process PID");
  return result.pid;
}

function createFakeFlutterSdk(
  rootDir: string,
  opts: { dartVersion: string; kernelFormat: number },
): string {
  const dartSdkDir = join(rootDir, "bin", "cache", "dart-sdk");
  const snapDir = join(dartSdkDir, "bin", "snapshots");
  const patchedSdkDir = join(
    rootDir,
    "bin",
    "cache",
    "artifacts",
    "engine",
    "common",
    "flutter_patched_sdk",
  );
  mkdirSync(snapDir, { recursive: true });
  mkdirSync(patchedSdkDir, { recursive: true });
  mkdirSync(join(rootDir, "bin"), { recursive: true });

  writeFileSync(join(dartSdkDir, "version"), `${opts.dartVersion}\n`);
  writeFileSync(join(dartSdkDir, "bin", "dartaotruntime"), "#!/bin/sh\n");
  chmodSync(join(dartSdkDir, "bin", "dartaotruntime"), 0o755);
  writeFileSync(join(snapDir, "frontend_server_aot.dart.snapshot"), "snapshot");
  writeFileSync(join(rootDir, "bin", "flutter"), "#!/bin/sh\n");
  chmodSync(join(rootDir, "bin", "flutter"), 0o755);

  const header = Buffer.alloc(8);
  header.writeUInt32BE(0x90abcdef, 0);
  header.writeUInt32BE(opts.kernelFormat, 4);
  writeFileSync(join(patchedSdkDir, "platform_strong.dill"), header);
  return rootDir;
}

describe("AdbForwards TCP leases and recovery", () => {
  it("opens, tracks, closes, and recovers abandoned TCP forwards without removing unrelated mappings", async () => {
    const home = makeTempDir("mobileuse-adb-tcp-");
    const calls: string[][] = [];
    const activeForwards = new Map<string, string>();
    let nextPort = 41234;

    const forwards = new AdbForwards(home, async (args) => {
      calls.push(args);
      if (args[0] === "forward" && args[1] === "--list") {
        return { stdout: [...activeForwards.values()].join("\n") };
      }
      if (args[2] === "forward" && args[3] === "tcp:0") {
        const localPort = nextPort++;
        const deviceId = args[1] ?? "";
        const remote = args[4] ?? "";
        activeForwards.set(`tcp:${localPort}`, `${deviceId} tcp:${localPort} ${remote}`);
        return { stdout: `${localPort}\n` };
      }
      if (args[2] === "forward" && args[3] === "--remove") {
        activeForwards.delete(args[4] ?? "");
        return { stdout: "" };
      }
      throw new Error(`Unexpected adb args: ${args.join(" ")}`);
    });

    const handle = await forwards.openTcp("emulator-5554", 39123);
    expect(handle.host).toBe("127.0.0.1");
    expect(handle.port).toBe(41234);
    expect(readdirSync(join(home, "forwards"))).toHaveLength(1);

    await handle.close();
    expect(activeForwards.size).toBe(0);
    expect(readdirSync(join(home, "forwards"))).toHaveLength(0);

    const exited = deadPid();
    const deadMatchId = randomUUID();
    const deadReusedId = randomUUID();
    const liveId = randomUUID();
    activeForwards.set("tcp:50001", "emulator-5554 tcp:50001 tcp:39001");
    activeForwards.set("tcp:50002", "emulator-5554 tcp:50002 tcp:99999");
    activeForwards.set("tcp:50003", "emulator-5554 tcp:50003 tcp:39003");
    writeFileSync(
      join(home, "forwards", deadMatchId),
      JSON.stringify({
        id: deadMatchId,
        kind: "tcp",
        deviceId: "emulator-5554",
        localPort: 50001,
        remotePort: 39001,
        pid: exited,
      }),
    );
    writeFileSync(
      join(home, "forwards", deadReusedId),
      JSON.stringify({
        id: deadReusedId,
        kind: "tcp",
        deviceId: "emulator-5554",
        localPort: 50002,
        remotePort: 39002,
        pid: exited,
      }),
    );
    writeFileSync(
      join(home, "forwards", liveId),
      JSON.stringify({
        id: liveId,
        kind: "tcp",
        deviceId: "emulator-5554",
        localPort: 50003,
        remotePort: 39003,
        pid: process.pid,
      }),
    );

    forwards.recover();
    await forwards.drain();

    expect(activeForwards.has("tcp:50001")).toBe(false);
    expect(activeForwards.has("tcp:50002")).toBe(true);
    expect(activeForwards.has("tcp:50003")).toBe(true);
    expect(existsSync(join(home, "forwards", deadMatchId))).toBe(false);
    expect(existsSync(join(home, "forwards", deadReusedId))).toBe(false);
    expect(existsSync(join(home, "forwards", liveId))).toBe(true);
  });
});

describe("flutter-kernel component parsing and package_config synthesis", () => {
  it("reads kernel header and synthesizes package_config.json across concatenated components", () => {
    const dir = makeTempDir("mobileuse-kernel-");
    const blobPath = join(dir, "kernel_blob.bin");
    const outPath = join(dir, "package_config.json");

    const compA = buildKernelComponent({
      formatVersion: 127,
      languageMajor: 3,
      languageMinor: 11,
      sources: [
        {
          importUri: "package:demo_app/main.dart",
          fileUri: "file:///Users/dev/demo_app/lib/main.dart",
        },
        {
          importUri: "package:demo_app/features/counter.dart",
          fileUri: "file:///Users/dev/demo_app/lib/features/counter.dart",
        },
      ],
    });
    const compB = buildKernelComponent({
      formatVersion: 127,
      languageMajor: 3,
      languageMinor: 8,
      sources: [
        {
          importUri: "package:custom_root/entry.dart",
          fileUri: "file:///Users/dev/custom_root/src/entry.dart",
        },
      ],
    });
    writeFileSync(blobPath, Buffer.concat([compA, compB]));

    const header = readKernelHeader(blobPath);
    expect(header.formatVersion).toBe(127);

    const synth = synthesizePackageConfig(blobPath, outPath);
    expect(synth.packageCount).toBe(2);
    const parsed = JSON.parse(readFileSync(outPath, "utf8"));
    expect(parsed.configVersion).toBe(2);
    expect(parsed.packages).toEqual(
      expect.arrayContaining([
        {
          name: "demo_app",
          rootUri: "file:///Users/dev/demo_app",
          packageUri: "lib/",
          languageVersion: "3.11",
        },
        {
          name: "custom_root",
          rootUri: "file:///Users/dev/custom_root/src/",
          packageUri: "",
          languageVersion: "3.8",
        },
      ]),
    );
  });

  it("rejects corrupt or truncated kernel_blob.bin headers", () => {
    const dir = makeTempDir("mobileuse-kernel-bad-");
    const badPath = join(dir, "bad.bin");
    writeFileSync(badPath, Buffer.from("not-a-kernel"));
    expect(() => readKernelHeader(badPath)).toThrow(RpcProtocolError);
  });
  it("distinguishes missing entries, corrupt APKs and cancelled child processes", async () => {
    const dir = makeTempDir("mobileuse-kernel-split-");
    const apk = join(dir, "split.apk");
    writeFileSync(join(dir, "classes.dex"), "classes");
    expect(spawnSync("zip", [apk, "classes.dex"], { cwd: dir }).status).toBe(0);
    const controller = new AbortController();
    const { signal } = controller;
    await expect(unzipKernelBlob(apk, dir, 5000, signal)).resolves.toBeUndefined();

    const reason = new RpcProtocolError("DISCONNECTED", "VM connection closed");
    const adb = new AdbBackend(process.execPath, dir);
    const command = adb.runAdb(["-e", "setInterval(() => {}, 1000)"], 5000, signal);
    const extracting = unzipKernelBlob(apk, dir, 5000, signal);
    controller.abort(reason);
    await Promise.all([
      expect(command).rejects.toBe(reason),
      expect(extracting).rejects.toBe(reason),
    ]);

    writeFileSync(apk, "corrupt");
    await expect(
      unzipKernelBlob(apk, dir, 5000, new AbortController().signal),
    ).rejects.toMatchObject({
      code: "INTERNAL",
    });
  });

  it.each(["/data/app/a;evil.apk", "/data/app/../other.apk", "/data/app/a$(id).apk"])(
    "rejects unsafe remote APK paths before Android shell access (%s)",
    async (apk) => {
      const adb = vi.fn(async () => ({ stdout: `package:${apk}\n`, stderr: "" }));
      await expect(
        extractAndroidKernelBlob({
          adb,
          deviceId: "emulator-5554",
          appId: "com.demo.s6",
          cacheRoot: makeTempDir("mobileuse-apk-test-"),
          timeoutMs: 5000,
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ code: "INTERNAL" });
      expect(adb).toHaveBeenCalledTimes(1);
    },
  );

  it("extracts Android kernel_blob.bin on the same filesystem, propagates abort during stat, and rejects failed fingerprints", async () => {
    const dir = makeTempDir("mobileuse-android-kernel-s6-");
    const apkSrc = join(dir, "apk-src");
    mkdirSync(join(apkSrc, "assets", "flutter_assets"), { recursive: true });
    writeFileSync(
      join(apkSrc, "assets", "flutter_assets", "kernel_blob.bin"),
      buildKernelComponent({
        formatVersion: 127,
        languageMajor: 3,
        languageMinor: 11,
        sources: [
          {
            importUri: "package:demo_app/main.dart",
            fileUri: "file:///src/demo_app/lib/main.dart",
          },
        ],
      }),
    );
    const apkPath = join(dir, "base.apk");
    expect(spawnSync("zip", ["-r", apkPath, "assets"], { cwd: apkSrc }).status).toBe(0);

    const cacheRoot = join(dir, "cache");
    const oldKey = seedOldKernelCache(
      cacheRoot,
      ["android", "emulator-5554", "com.demo.s6"],
      `/data/app/base.apk|${statSync(apkPath).size}:1700000001`,
    );
    const destinations: string[] = [];
    const artifact = await extractAndroidKernelBlob({
      adb: fakeApkAdb(apkPath, (dst) => destinations.push(dst)),
      deviceId: "emulator-5554",
      appId: "com.demo.s6",
      cacheRoot,
      timeoutMs: 5_000,
      signal: new AbortController().signal,
    });

    expect(artifact.fingerprint).not.toBe(oldKey);
    expect(existsSync(artifact.kernelBlobPath)).toBe(true);
    expect(existsSync(artifact.packageConfigPath)).toBe(true);
    const entryDir = dirname(artifact.kernelBlobPath);
    expect(destinations).toHaveLength(1);
    expect(destinations[0]?.startsWith(join(entryDir, ".extract-"))).toBe(true);
    expect(readdirSync(entryDir).filter((name) => name.startsWith(".extract-"))).toEqual([]);

    const abortController = new AbortController();
    const abortCalls: string[] = [];
    await expect(
      extractAndroidKernelBlob({
        adb: async (args) => {
          abortCalls.push(args.join(" "));
          if (args.includes("pm") && args.includes("path")) {
            return { stdout: "package:/data/app/base.apk\n", stderr: "" };
          }
          if (args.includes("stat")) {
            const abortReason = new RpcProtocolError("TIMEOUT", "aborted during stat");
            abortController.abort(abortReason);
            throw abortReason;
          }
          throw new Error(`Unexpected fallback after abort: ${args.join(" ")}`);
        },
        deviceId: "emulator-5554",
        appId: "com.demo.s6",
        cacheRoot,
        timeoutMs: 5_000,
        signal: abortController.signal,
      }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(abortCalls).toHaveLength(2);

    await expect(
      extractAndroidKernelBlob({
        adb: async (args) => {
          if (args.includes("pm") && args.includes("path")) {
            return { stdout: "package:/data/app/base.apk\n", stderr: "" };
          }
          throw new Error("device offline");
        },
        deviceId: "emulator-5554",
        appId: "com.demo.s6",
        cacheRoot,
        timeoutMs: 5_000,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL" });

    await expect(
      extractAndroidKernelBlob({
        adb: async (args) => {
          if (args.includes("pm") && args.includes("path")) {
            return { stdout: "package:/data/app/base.apk\n", stderr: "" };
          }
          if (args.includes("stat")) {
            return { stdout: "   \n", stderr: "" };
          }
          throw new Error(`Unexpected adb args: ${args.join(" ")}`);
        },
        deviceId: "emulator-5554",
        appId: "com.demo.s6",
        cacheRoot,
        timeoutMs: 5_000,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL" });
  });
});

describe("flutter-toolchain discovery and version matching", () => {
  it("prefers exact Dart + Kernel format match, falls back to same format + minor, and reports diagnostics when missing", () => {
    const dir = makeTempDir("mobileuse-sdk-");
    const fvmCache = join(dir, "fvm");
    const sdkOld = createFakeFlutterSdk(join(fvmCache, "versions", "3.35.0"), {
      dartVersion: "3.10.2",
      kernelFormat: 122,
    });
    const sdkCompat = createFakeFlutterSdk(join(fvmCache, "versions", "3.47.0"), {
      dartVersion: "3.13.1",
      kernelFormat: 127,
    });
    const sdkExact = createFakeFlutterSdk(join(dir, "custom-exact"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const pathBin = join(dir, "path-bin");
    mkdirSync(pathBin, { recursive: true });
    symlinkSync(join(sdkExact, "bin", "flutter"), join(pathBin, "flutter"));

    expect(parseVmDartVersion("3.13.5 (stable) (Mon Jan 1) on macos_arm64")).toBe("3.13.5");

    const exact = discoverFlutterSdk(
      { vmVersion: "3.13.5 (stable)", kernelFormat: 127 },
      {
        env: { FVM_CACHE_PATH: fvmCache, PATH: pathBin },
        homeDir: dir,
      },
    );
    expect(exact.sdkDir).toBe(sdkExact);

    const compat = discoverFlutterSdk(
      { vmVersion: "3.13.5 (stable)", kernelFormat: 127 },
      {
        env: { FVM_CACHE_PATH: fvmCache, PATH: "" },
        homeDir: dir,
      },
    );
    expect(compat.sdkDir).toBe(sdkCompat);

    const pinned = discoverFlutterSdk(
      { vmVersion: "3.10.2 (stable)", kernelFormat: 122 },
      {
        env: { MOBILEUSE_FLUTTER_ROOT: sdkOld, PATH: pathBin },
        homeDir: dir,
      },
    );
    expect(pinned.sdkDir).toBe(sdkOld);

    let missingError: unknown;
    try {
      discoverFlutterSdk(
        { vmVersion: "3.19.0 (stable)", kernelFormat: 140 },
        {
          env: { FVM_CACHE_PATH: fvmCache, PATH: "" },
          homeDir: dir,
        },
      );
    } catch (err) {
      missingError = err;
    }
    expect(missingError).toBeInstanceOf(RpcProtocolError);
    expect((missingError as RpcProtocolError).code).toBe("UNSUPPORTED");
    expect((missingError as RpcProtocolError).message).toContain("3.19.0");
    expect((missingError as RpcProtocolError).message).toContain("140");
    expect((missingError as RpcProtocolError).message).toContain("3.13.1");
  });

  it("normalizes prerelease dart-sdk/version, prefers exact prerelease match, and falls back to matching base semver", () => {
    const dir = makeTempDir("mobileuse-sdk-prerelease-");
    const fvmCache = join(dir, "fvm");
    const sdkMinor = createFakeFlutterSdk(join(fvmCache, "versions", "3.47.0"), {
      dartVersion: "3.13.4",
      kernelFormat: 128,
    });
    const sdkBase = createFakeFlutterSdk(join(fvmCache, "versions", "3.48.0"), {
      dartVersion: "3.13.0 (stable) (Mon Jan 1) on macos_arm64",
      kernelFormat: 128,
    });
    const sdkPrerelease = createFakeFlutterSdk(join(fvmCache, "versions", "3.48.0-dev"), {
      dartVersion: "3.13.0-12.0.dev (dev) (Tue Jan 2) on macos_arm64",
      kernelFormat: 128,
    });

    expect(parseVmDartVersion("3.13.0-12.0.dev (dev) (Tue Jan 2) on macos_arm64")).toBe(
      "3.13.0-12.0.dev",
    );

    const exactPre = discoverFlutterSdk(
      { vmVersion: "3.13.0-12.0.dev (dev)", kernelFormat: 128 },
      { env: { FVM_CACHE_PATH: fvmCache, PATH: "" }, homeDir: dir },
    );
    expect(exactPre.sdkDir).toBe(sdkPrerelease);
    expect(exactPre.dartVersion).toBe("3.13.0-12.0.dev");

    const baseFallback = discoverFlutterSdk(
      { vmVersion: "3.13.0-99.0.beta (beta)", kernelFormat: 128 },
      { env: { FVM_CACHE_PATH: fvmCache, PATH: "" }, homeDir: dir },
    );
    expect(baseFallback.sdkDir).toBe(sdkBase);

    const minorFallback = discoverFlutterSdk(
      { vmVersion: "3.13.9 (stable)", kernelFormat: 128 },
      { env: { FVM_CACHE_PATH: fvmCache, PATH: "" }, homeDir: dir },
    );
    expect(minorFallback.sdkDir).toBe(sdkMinor);
  });
});

function prepareDartSnippet(code: string, options?: PrepareDartOptions) {
  const parsed = parseDartSnippet(code);
  return { ...parsed, expression: formatDartSnippet(parsed, options) };
}

describe("Dart single-line folding, wrapping, and import guard", () => {
  it("wraps single expressions and multi-statement blocks into single-line muBridge closures", () => {
    const expr = prepareDartSnippet("1 + 2");
    expect(expr.isStatements).toBe(false);
    expect(expr.expression).toBe(
      "(() { final dynamic muFn = () => (1 + 2); return muBridge.encode(muFn()); })()",
    );
    expect(expr.expression).not.toContain("\n");
    expect(expr.expression).not.toContain("__");

    const boundVoid = prepareDartSnippet("state.setState(() { state._count++; })", {
      pinId: "pin_abc",
      nullBindings: ["renderObject"],
    });
    expect(boundVoid.isStatements).toBe(false);
    expect(boundVoid.expression).toBe(
      '(() { muBridge.consumePin("pin_abc"); final dynamic renderObject = null; final dynamic muFn = () => (state.setState(() { state._count++; })); return muBridge.encode(muFn()); })()',
    );

    expect(prepareDartSnippet("const [1, 2]").isStatements).toBe(false);
    expect(prepareDartSnippet("throw StateError('boom')").isStatements).toBe(false);

    const stmts = prepareDartSnippet(`
      // compute sum
      final a = 10; /* outer /* nested */ comment */
      final b = "hello // not a comment";
      return a + b.length;
    `);
    expect(stmts.isStatements).toBe(true);
    expect(stmts.expression).not.toContain("\n");
    expect(stmts.expression).toContain('"hello // not a comment"');
    expect(stmts.expression).not.toContain("compute sum");
    expect(stmts.expression).not.toContain("nested");
    expect(stmts.expression).toContain("final dynamic muFn = () {");
    expect(stmts.expression).toContain("return muBridge.encode(muFn());");
  });

  it("folds multiline triple-quoted strings safely without breaking single-line protocol", () => {
    const folded = prepareDartSnippet("'''line1\nline2'''");
    expect(folded.expression).not.toContain("\n");
    expect(folded.expression).toContain("\\n");

    const multilineInterp = prepareDartSnippet(
      `'''line1\n\${\n  items.map((e) => e['k']).join(',')\n}\nline2'''`,
    );
    expect(multilineInterp.isStatements).toBe(false);
    expect(multilineInterp.expression).not.toContain("\n");
    expect(multilineInterp.folded).toBe(
      `'line1\\n\${   items.map((e) => e['k']).join(',') }\\nline2'`,
    );

    const doubleMultilineInterp = prepareDartSnippet(`"""head\n\${\n  1 +\n  2\n}\ntail"""`);
    expect(doubleMultilineInterp.expression).not.toContain("\n");
    expect(doubleMultilineInterp.folded).toBe(`"head\\n\${   1 +   2 }\\ntail"`);
  });

  it("distinguishes Dart switch statements from switch expressions and handles nested quotes in string interpolations", () => {
    const switchStmt = prepareDartSnippet(
      "switch (x) {\n  case 1:\n    return 'a';\n  default:\n    return 'b';\n}",
    );
    expect(switchStmt.isStatements).toBe(true);
    expect(switchStmt.expression).toContain("final dynamic muFn = () {");
    expect(switchStmt.expression).not.toContain("\n");

    const switchStmtWithGuard = prepareDartSnippet(
      "switch (x) { case int n when check((v) => v > 0): return n; default: return 0; }",
    );
    expect(switchStmtWithGuard.isStatements).toBe(true);

    const switchExpr = prepareDartSnippet("switch (x) { 1 => 'a', _ => 'b' }");
    expect(switchExpr.isStatements).toBe(false);
    expect(switchExpr.expression).toContain("final dynamic muFn = () => (");

    const switchExprWithNestedStmt = prepareDartSnippet(
      "switch (x) { 1 => () { switch (y) { case 0: return 'z'; } }, _ => () => 'w' }",
    );
    expect(switchExprWithNestedStmt.isStatements).toBe(false);

    const nestedSingle = prepareDartSnippet(`"\${map['}']}"`);
    expect(nestedSingle.isStatements).toBe(false);
    expect(nestedSingle.folded).toBe(`"\${map['}']}"`);

    const nestedDouble = prepareDartSnippet(`'\${map["}"]}'`);
    expect(nestedDouble.isStatements).toBe(false);
    expect(nestedDouble.folded).toBe(`'\${map["}"]}'`);

    const deeplyNested = prepareDartSnippet(`"prefix \${cond ? "\${m['}']}" : 'ok'} suffix"`);
    expect(deeplyNested.isStatements).toBe(false);
    expect(deeplyNested.folded).toBe(`"prefix \${cond ? "\${m['}']}" : 'ok'} suffix"`);
  });

  it("rejects top-level import statements with INVALID_ARGS while allowing import inside strings or comments", () => {
    for (const bad of [
      "import 'dart:math';\npi",
      '/* leading */\n// comment\nimport "package:demo/repo.dart";\n1',
    ]) {
      try {
        prepareDartSnippet(bad);
        expect.unreachable("Expected INVALID_ARGS for top-level import");
      } catch (err) {
        expect(err).toBeInstanceOf(RpcProtocolError);
        expect((err as RpcProtocolError).code).toBe("INVALID_ARGS");
        expect((err as RpcProtocolError).message).toContain("--library");
      }
    }

    expect(() => prepareDartSnippet("// import 'dart:math';\n1 + 1")).not.toThrow();
    expect(() => prepareDartSnippet("'import dart:math'")).not.toThrow();
    expect(() => prepareDartSnippet("/* only comment */ // end")).toThrow(RpcProtocolError);
  });
});

interface FakePinEntry {
  self: { id: string; classId: string; libraryUri: string };
  state?: { id: string; classId: string; libraryUri: string } | null;
  widget?: { id: string; classId: string; libraryUri: string } | null;
  renderObject?: { id: string; classId: string; libraryUri: string } | null;
}

interface EvaluateRequest {
  isolateId: string;
  targetId: string;
  expression: string;
  scope: object;
}

interface LocalVmServerOptions {
  vmVersion: string;
  libraries?: Array<{ id: string; uri: string }>;
  pendingPins?: Map<string, FakePinEntry>;
  redirectTo?: string;
  initialServices?: Array<{ service: string; alias: string; method?: string }>;
  onEvaluate: (
    params: EvaluateRequest,
    compiledKernelBase64: string | null,
    compileError: { code: number; message: string; data?: unknown } | null,
    socket: Socket,
    id: string | number,
  ) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  compileRequest?: () => unknown;
  fullStringByObjectId?: Map<string, string>;
}

function sendWsText(socket: Socket, text: string): void {
  const payload = Buffer.from(text, "utf8");
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

async function startLocalVmServiceServer(opts: LocalVmServerOptions) {
  const sockets = new Set<Socket>();
  let activeConnections = 0;
  let totalConnections = 0;
  let closedConnections = 0;
  let redirectedUpgradeCount = 0;
  let nonUpgradeWsRequests = 0;
  let getVmCalls = 0;
  const wsPaths: string[] = [];
  const registeredServices: string[] = [];
  const listenedStreams: string[] = [];
  const requestedObjectIds: string[] = [];

  const server = createServer((req, res) => {
    if (opts.redirectTo) {
      res.writeHead(302, { Location: opts.redirectTo });
      res.end();
      return;
    }
    if ((req.url ?? "").endsWith("/ws")) {
      // Mirror Dart vm-service behavior: a plain non-Upgrade GET on /ws breaks the service isolate.
      nonUpgradeWsRequests += 1;
      res.writeHead(400);
      res.end("Invalid WebSocket upgrade request");
      server.close();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req: IncomingMessage, socket: Socket) => {
    if (opts.redirectTo) {
      redirectedUpgradeCount += 1;
      socket.write(
        `HTTP/1.1 302 Found\r\nLocation: ${opts.redirectTo}\r\nConnection: close\r\n\r\n`,
      );
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    wsPaths.push(req.url ?? "");
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );

    sockets.add(socket);
    activeConnections += 1;
    totalConnections += 1;
    let buf = Buffer.alloc(0);
    let nextCallId = 0;
    const pendingClientCalls = new Map<
      string | number,
      {
        resolve: (value: { kernelBytes?: string }) => void;
        reject: (err: { code: number; message: string; data?: unknown }) => void;
      }
    >();

    socket.on("close", () => {
      sockets.delete(socket);
      activeConnections -= 1;
      closedConnections += 1;
    });

    const handleMessage = async ({
      id,
      method,
      error,
      result,
      params = {},
    }: {
      id: string | number;
      method?: string;
      error?: { code: number; message: string; data?: unknown };
      result?: { kernelBytes?: string };
      params?: Record<string, unknown>;
    }) => {
      if (!method) {
        const entry = pendingClientCalls.get(id);
        if (!entry) return;
        pendingClientCalls.delete(id);
        if (error) entry.reject(error);
        else entry.resolve(result ?? {});
        return;
      }
      const reply = (result: unknown) =>
        sendWsText(socket, JSON.stringify({ jsonrpc: "2.0", id, result }));
      const replyError = (code: number, message: string, data?: unknown) =>
        sendWsText(socket, JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, data } }));

      if (method === "getVM") {
        getVmCalls += 1;
        reply({
          type: "VM",
          version: opts.vmVersion,
          isolates: [{ id: "isolates/1", name: "main" }],
        });
        return;
      }
      if (method === "getIsolate") {
        const extraLibs = (opts.libraries ?? []).map((l) => ({
          type: "@Library",
          id: l.id,
          uri: l.uri,
        }));
        reply({
          type: "Isolate",
          id: "isolates/1",
          rootLib: { type: "@Library", id: "libraries/root", uri: "package:demo_app/main.dart" },
          libraries: [
            { type: "@Library", id: "libraries/root", uri: "package:demo_app/main.dart" },
            {
              type: "@Library",
              id: "libraries/bridge",
              uri: "package:mobileuse_flutter/src/eval_bridge.dart",
            },
            ...extraLibs,
          ],
        });
        return;
      }
      if (method === "streamListen") {
        const { streamId } = params;
        assert(typeof streamId === "string");
        listenedStreams.push(streamId);
        if (streamId === "Service") {
          for (const [idx, svc] of (opts.initialServices ?? []).entries()) {
            sendWsText(
              socket,
              JSON.stringify({
                jsonrpc: "2.0",
                method: "streamNotify",
                params: {
                  streamId: "Service",
                  event: {
                    type: "Event",
                    kind: "ServiceRegistered",
                    service: svc.service,
                    alias: svc.alias,
                    method: svc.method ?? `s${idx}.${svc.service}`,
                  },
                },
              }),
            );
          }
        }
        reply({ type: "Success" });
        return;
      }
      if (method === "registerService") {
        const { service } = params;
        assert(typeof service === "string");
        registeredServices.push(service);
        reply({ type: "Success" });
        return;
      }
      if (method === "getObject") {
        const { objectId } = params;
        assert(typeof objectId === "string");
        requestedObjectIds.push(objectId);
        if (objectId === "libraries/bridge") {
          reply({
            type: "Library",
            id: objectId,
            classes: [{ type: "@Class", id: "classes/bridge", name: "MobileUseEvalBridge" }],
          });
          return;
        }
        if (objectId === "classes/bridge") {
          reply({
            type: "Class",
            id: objectId,
            fields: [
              { type: "@Field", id: "fields/runtime", name: "runtime" },
              { type: "@Field", id: "fields/pendingPins", name: "_pendingPins" },
            ],
          });
          return;
        }
        if (objectId === "fields/runtime") {
          reply({
            type: "Field",
            id: objectId,
            staticValue: { type: "@Instance", kind: "PlainInstance", id: "objects/mu-runtime" },
          });
          return;
        }
        if (objectId === "fields/pendingPins") {
          reply({
            type: "Field",
            id: objectId,
            staticValue: { type: "@Instance", kind: "Map", id: "objects/pending-pins-map" },
          });
          return;
        }
        if (objectId === "objects/pending-pins-map") {
          const associations = [...(opts.pendingPins?.keys() ?? [])].map((pinId) => ({
            key: { type: "@Instance", kind: "String", valueAsString: pinId },
            value: { type: "@Instance", kind: "PlainInstance", id: `objects/pin-entry/${pinId}` },
          }));
          reply({
            type: "Instance",
            kind: "Map",
            id: objectId,
            associations,
          });
          return;
        }
        if (objectId.startsWith("objects/pin-entry/")) {
          const pinId = objectId.slice("objects/pin-entry/".length);
          const entry = opts.pendingPins?.get(pinId);
          if (!entry) {
            replyError(100, `Unknown pin ${pinId}`);
            return;
          }
          const toField = (
            name: string,
            ref: { id: string; classId: string; libraryUri: string } | null | undefined,
          ) => ({
            decl: { name },
            value: ref
              ? {
                  type: "@Instance",
                  kind: "PlainInstance",
                  id: ref.id,
                  class: { type: "@Class", id: ref.classId, name: name },
                }
              : { type: "@Instance", kind: "Null", valueAsString: "null" },
          });
          reply({
            type: "Instance",
            kind: "PlainInstance",
            id: objectId,
            fields: [
              toField("self", entry.self),
              toField("state", entry.state),
              toField("widget", entry.widget),
              toField("renderObject", entry.renderObject),
            ],
          });
          return;
        }
        if (objectId.startsWith("classes/custom/")) {
          for (const entry of opts.pendingPins?.values() ?? []) {
            for (const candidate of [entry.self, entry.state, entry.widget, entry.renderObject]) {
              if (candidate && candidate.classId === objectId) {
                reply({
                  type: "Class",
                  id: objectId,
                  library: {
                    type: "@Library",
                    id: "libraries/resolved",
                    uri: candidate.libraryUri,
                  },
                });
                return;
              }
            }
          }
        }
        const full = opts.fullStringByObjectId?.get(objectId);
        if (full !== undefined) {
          const { offset = 0, count = full.length } = params;
          assert(typeof offset === "number" && typeof count === "number");
          reply({
            type: "Instance",
            kind: "String",
            id: objectId,
            length: full.length,
            valueAsString: full.slice(offset, offset + count),
          });
          return;
        }
        replyError(100, `Unknown objectId ${objectId}`);
        return;
      }
      if (method === "evaluate") {
        const { isolateId, targetId, expression, scope } = params;
        assert(
          typeof isolateId === "string" &&
            typeof targetId === "string" &&
            typeof expression === "string",
        );
        assert(scope && typeof scope === "object" && !Array.isArray(scope));
        let compiled: string | null = null;
        let compileError: { code: number; message: string; data?: unknown } | null = null;
        if (registeredServices.includes("compileExpression")) {
          const callId = opts.compileRequest ? nextCallId++ : `srv_${nextCallId++}`;
          const compilePromise = new Promise<{ kernelBytes?: string }>((resolve, reject) => {
            pendingClientCalls.set(callId, { resolve, reject });
          });
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              id: callId,
              method: "compileExpression",
              params: opts.compileRequest
                ? opts.compileRequest()
                : {
                    isolateId,
                    expression,
                    definitions: Object.keys(scope),
                    definitionTypes: [],
                    typeDefinitions: [],
                    typeBounds: [],
                    typeDefaults: [],
                    libraryUri: "package:demo_app/main.dart",
                    isStatic: true,
                  },
            }),
          );
          try {
            const compiledRes = await compilePromise;
            compiled = compiledRes.kernelBytes ?? null;
          } catch (err) {
            compileError = err as { code: number; message: string; data?: unknown };
          }
        }
        if (compileError) {
          replyError(compileError.code, compileError.message, compileError.data);
          return;
        }
        const evalReply = await opts.onEvaluate(
          { isolateId, targetId, expression, scope },
          compiled,
          compileError,
          socket,
          id,
        );
        if (evalReply !== null) {
          reply(evalReply);
        }
        return;
      }
      replyError(-32601, `Unknown method: ${method}`);
    };

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const b0 = buf.readUInt8(0);
        const b1 = buf.readUInt8(1);
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) return;
          payloadLen = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + payloadLen) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
        buf = buf.subarray(offset + maskLen + payloadLen);
        if (mask) {
          for (let i = 0; i < payload.length; i += 1) {
            payload[i] = payload.readUInt8(i) ^ mask.readUInt8(i % 4);
          }
        }
        if (opcode === 0x8) {
          socket.write(Buffer.from([0x88, 0x00]));
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          socket.write(Buffer.from([0x8a, 0x00]));
          continue;
        }
        if (opcode === 0x1) {
          void handleMessage(JSON.parse(payload.toString("utf8")));
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    disconnect() {
      for (const socket of sockets) socket.destroy();
    },
    getStats: () => ({
      activeConnections,
      totalConnections,
      closedConnections,
      redirectedUpgradeCount,
      nonUpgradeWsRequests,
      getVmCalls,
      wsPaths,
      registeredServices,
      listenedStreams,
      requestedObjectIds,
    }),
  };
}

const evaluateParams = { isolateId: "i", targetId: "t", expression: "3", scope: {} };

it("ignores malformed VM messages before the matching evaluation response", async () => {
  const server = await startLocalVmServiceServer({
    vmVersion: "3.13.5",
    onEvaluate: (_params, _compiled, _error, socket, id) => {
      const error = { code: 113, message: "compilation failed" };
      // A binary WebSocket frame is not a VM JSON response.
      socket.write(Buffer.from([0x82, 0x01, 0xff]));
      sendWsText(socket, "null");
      for (const invalid of [
        { id: [id], result: {} },
        { id: Number(id), result: {} },
        { id },
        { id, error: null },
        { id, error: false },
        { id, error: [] },
        { id, error: { code: 113 } },
        { id, error: { code: 1.5, message: "invalid" } },
        { id, error, result: {} },
        { id, result: null },
        { id, result: [] },
        { id, result: {}, jsonrpc: "1.0" },
      ])
        sendWsText(socket, JSON.stringify({ jsonrpc: "2.0", ...invalid }));
      return { ok: true };
    },
  });
  const client = new VmServiceClient(`ws://127.0.0.1:${server.port}/ws`);
  const signal = AbortSignal.timeout(5000);
  try {
    await client.connect(signal);
    await expect(client.call("evaluate", evaluateParams, signal)).resolves.toEqual({ ok: true });
  } finally {
    await client.close();
  }
});

it("checks VM compileExpression params before invoking the frontend and accepts the next callback", async () => {
  const valid = {
    isolateId: "isolates/1",
    expression: "4",
    libraryUri: "package:demo_app/main.dart",
    definitions: ["a"],
    definitionTypes: [],
    typeDefinitions: [],
    typeBounds: [],
    typeDefaults: [],
    klass: null,
    method: null,
    isStatic: null,
  };
  let params: unknown = valid;
  const server = await startLocalVmServiceServer({
    vmVersion: "3.13.5",
    compileRequest: () => params,
    onEvaluate: (_request, compiled) => ({ compiled }),
  });
  const client = new VmServiceClient(`ws://127.0.0.1:${server.port}/ws`);
  const signal = AbortSignal.timeout(5000);
  try {
    await client.connect(signal);
    const compile = vi.fn(async () => "kernel");
    await client.registerCompileExpression(compile, signal);
    for (params of [
      undefined,
      null,
      {},
      { libraryUri: "x" },
      { ...valid, isolateId: "" },
      { ...valid, expression: null },
      { ...valid, expression: "" },
      { ...valid, libraryUri: undefined },
      { ...valid, definitions: [1] },
      { ...valid, definitionTypes: undefined },
      { ...valid, typeDefinitions: null },
      { ...valid, typeBounds: false },
      { ...valid, typeDefaults: undefined },
      { ...valid, isStatic: "true" },
      { ...valid, klass: 1 },
      { ...valid, method: [] },
    ]) {
      await expect(client.call("evaluate", evaluateParams, signal)).rejects.toMatchObject({
        code: -32602,
      });
    }
    expect(compile).not.toHaveBeenCalled();
    params = valid;
    await expect(client.call("evaluate", evaluateParams, signal)).resolves.toEqual({
      compiled: "kernel",
    });
    expect(compile).toHaveBeenCalledOnce();
    expect(compile).toHaveBeenCalledWith({
      expression: "4",
      libraryUri: "package:demo_app/main.dart",
      definitions: ["a"],
      definitionTypes: [],
      typeDefinitions: [],
      typeBounds: [],
      typeDefaults: [],
      isStatic: false,
    });
  } finally {
    await client.close();
  }
});

function createFakeFrontendServerSdk(
  rootDir: string,
  opts: { dartVersion: string; kernelFormat: number },
): string {
  createFakeFlutterSdk(rootDir, opts);
  const runtimePath = join(rootDir, "bin", "cache", "dart-sdk", "bin", "dartaotruntime");
  // Real executable implementing the frontend_server stdin/stdout incremental protocol.
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--output-dill');
const outDill = outIdx >= 0 ? args[outIdx + 1] : '/tmp/out.dill';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = [];
let idx = 0;
let waiting = null;
function nextLine() {
  if (idx < lines.length) return Promise.resolve(lines[idx++]);
  return new Promise((r) => { waiting = r; });
}
rl.on('line', (line) => {
  if (waiting) { const w = waiting; waiting = null; w(line); }
  else lines.push(line);
});
(async () => {
  while (true) {
    const cmd = await nextLine();
    if (cmd === 'quit') process.exit(0);
    if (cmd === 'accept') continue;
    if (cmd.startsWith('compile ')) {
      const k = 'init-key';
      process.stdout.write('result ' + k + '\\n' + k + '\\n' + k + ' ' + outDill + ' 0\\n');
      continue;
    }
    if (cmd.startsWith('compile-expression ')) {
      const inputKey = cmd.slice('compile-expression '.length);
      const outKey = 'out-' + Math.random().toString(16).slice(2);
      const expr = await nextLine();
      for (let section = 0; section < 5; section++) {
        while ((await nextLine()) !== inputKey) {}
      }
      await nextLine(); // libraryUri
      await nextLine(); // klass
      await nextLine(); // method
      await nextLine(); // isStatic
      if (expr.includes('WAIT_FOR_DISCONNECT')) {
        fs.writeFileSync(__filename + '.started', 'compiling');
        await new Promise(() => {});
      }
      if (expr.includes('TRIGGER_COMPILE_ERROR')) {
        process.stdout.write('result ' + outKey + '\\nError: Undefined name TRIGGER_COMPILE_ERROR\\n' + outKey + ' ' + outDill + ' 1\\n');
      } else {
        fs.writeFileSync(outDill, Buffer.from('COMPILED:' + expr, 'utf8'));
        process.stdout.write('result ' + outKey + '\\n' + outKey + ' ' + outDill + ' 0\\n');
      }
    }
  }
})();
`;
  writeFileSync(runtimePath, script);
  chmodSync(runtimePath, 0o755);
  return rootDir;
}

function setupEvalHarness(opts: {
  platform: "android" | "ios";
  hasFlutterModule: boolean;
  onRequest: (method: string, params: Record<string, unknown>) => Promise<JsonValue> | JsonValue;
}) {
  const dir = makeTempDir("mobileuse-eval-harness-");
  const [daemonStream, sdkStream] = duplexPair();
  const daemonRpc = new RpcConnection(daemonStream);
  const sdkRpc = new RpcConnection(sdkStream);
  sdkRpc.onRequest((req) => opts.onRequest(req.method, req.params ?? {}));

  const registry = new Registry(join(dir, "artifacts"));
  const locks = new LockManager();
  const deviceId = opts.platform === "android" ? "emulator-5554" : "SIM-UDID-1";
  registry.updateDevices([
    {
      id: deviceId,
      ...(opts.platform === "android"
        ? { platform: opts.platform, model: "Pixel", transportId: "1" }
        : { platform: opts.platform, model: "iPhone" }),
      osVersion: "15",
      state: "online",
    },
  ]);

  const runtimeMethods =
    opts.platform === "android"
      ? [
          SdkModule.RUNTIME.EVAL,
          ...(opts.hasFlutterModule
            ? [SdkModule.RUNTIME.FLUTTER_RESOLVE, SdkModule.RUNTIME.FLUTTER_RELEASE]
            : []),
        ]
      : [
          SdkModule.RUNTIME.RESOLVE,
          SdkModule.RUNTIME.RELEASE,
          ...(opts.hasFlutterModule
            ? [SdkModule.RUNTIME.FLUTTER_RESOLVE, SdkModule.RUNTIME.FLUTTER_RELEASE]
            : []),
        ];

  const hello: SessionHelloParams = {
    protocol: PROTOCOL_VERSION,
    sdk: { version: "0.1.0", platform: opts.platform },
    app: { id: "com.demo.flutter", name: "Demo", version: "1.0.0", pid: 4321 },
    device: { osVersion: "15", model: "Pixel" },
    screen: { width: 1080, height: 2400, unit: "px", scale: 2, rotation: 0 },
    modules: [
      {
        name: SdkModule.UI.NAME,
        version: 1,
        methods: [SdkModule.UI.GET_TREE, SdkModule.UI.LOCATE],
      },
      { name: SdkModule.RUNTIME.NAME, version: 1, methods: runtimeMethods },
    ],
    foreground: true,
  };
  registry.registerApp({
    socketKey: `${deviceId}:mobileuse_${hello.app.pid}`,
    deviceId,
    appId: hello.app.id,
    pid: hello.app.pid,
    hello,
    foreground: true,
    connection: daemonRpc,
  });

  const backend: DeviceDiscoveryBackend = {
    watchDevices: () => ({ close() {} }),
    listAppSockets: async () => [],
    openForward: async () => {
      throw new Error("unused");
    },
    drainForwards: async () => {},
  };
  const link = new AppLink(backend, registry, { daemonVersion: "0.1.0" });
  const lockId = locks.acquire(deviceId, { ttlMs: 30_000 }).lockId;

  onTestFinished(() => {
    daemonRpc.close();
    sdkRpc.close();
  });

  return { dir, deviceId, lockId, locks, registry, link, daemonRpc, backend };
}

describe("executeEval multi-runtime routing and Android Flutter vertical slice", () => {
  it("waits for an in-flight TCP forward to close before the daemon stops", async () => {
    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: () => ({ vmServiceUri: "ws://127.0.0.1:9876/ws", isolateId: "isolates/1" }),
    });
    const listener = createNetServer();
    let finishOpening!: () => void;
    const opening = new Promise<void>((resolve) => {
      finishOpening = resolve;
    });
    const daemon = new MobileUseDaemonServer({
      paths: resolveMobileUsePaths(harness.dir),
      backend: {
        ...harness.backend,
        watchDevices(onDevices) {
          onDevices(
            harness.registry.listDevices().filter((device) => device.platform === "android"),
          );
          return { close() {} };
        },
        async openTcpForward() {
          const host = "127.0.0.1";
          await new Promise<void>((resolve) => listener.listen(0, host, resolve));
          const { port } = listener.address() as AddressInfo;
          await opening;
          return {
            host,
            port,
            close: () => new Promise<void>((resolve) => listener.close(() => resolve())),
          };
        },
      },
    });
    onTestFinished(async () => {
      finishOpening();
      await daemon.stop();
      if (listener.listening) listener.close();
    });
    await daemon.start();
    daemon.registry.registerApp(harness.registry.resolveApp(harness.deviceId));
    const cli = new RpcConnection(createConnection(daemon.paths.socketPath));
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    const disconnected = expect(
      cli.request(DaemonMethod.EVAL, {
        lock,
        code: "1 + 2",
        deadlineMs: Date.now() + 10_000,
      }),
    ).rejects.toMatchObject({ code: "DISCONNECTED" });
    await expect.poll(() => listener.listening).toBe(true);
    const stopping = daemon.stop();
    await disconnected;
    finishOpening();
    await stopping;
    expect(listener.listening).toBe(false);
  });

  it("enforces deterministic routing, conflict errors, capability errors, and worker thread rejection", async () => {
    const pureAndroid = setupEvalHarness({
      platform: "android",
      hasFlutterModule: false,
      onRequest: () => ({ value: "native", handles: [] }),
    });

    await expect(
      executeEval(
        pureAndroid.locks,
        pureAndroid.registry,
        pureAndroid.link,
        {
          lock: pureAndroid.lockId,
          device: pureAndroid.deviceId,
          runtime: "flutter",
          code: "1 + 2",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED", data: { execution: "not_started" } });

    await expect(
      executeEval(
        pureAndroid.locks,
        pureAndroid.registry,
        pureAndroid.link,
        {
          lock: pureAndroid.lockId,
          device: pureAndroid.deviceId,
          file: "query.dart",
          code: "1 + 2",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED", data: { execution: "not_started" } });

    await expect(
      executeEval(
        pureAndroid.locks,
        pureAndroid.registry,
        pureAndroid.link,
        {
          lock: pureAndroid.lockId,
          device: pureAndroid.deviceId,
          runtime: "native",
          file: "query.dart",
          code: "1 + 2",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

    await expect(
      executeEval(
        pureAndroid.locks,
        pureAndroid.registry,
        pureAndroid.link,
        {
          lock: pureAndroid.lockId,
          device: pureAndroid.deviceId,
          file: "snippet.swift",
          code: "1 + 2",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

    const flutterAndroid = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          throw new RpcProtocolError(
            "NOT_FOUND",
            "No active Flutter engine attached. Use --runtime native to evaluate in the native runtime.",
            { execution: "not_started" },
          );
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });

    await expect(
      executeEval(
        flutterAndroid.locks,
        flutterAndroid.registry,
        flutterAndroid.link,
        {
          lock: flutterAndroid.lockId,
          device: flutterAndroid.deviceId,
          thread: "worker",
          code: "1 + 2",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED", data: { execution: "not_started" } });

    await expect(
      executeEval(
        flutterAndroid.locks,
        flutterAndroid.registry,
        flutterAndroid.link,
        {
          lock: flutterAndroid.lockId,
          device: flutterAndroid.deviceId,
          target: "obj_0123456789abcdef0123456789abcdef",
          thread: "worker",
          code: "self.toString()",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "STALE_REF", data: { execution: "not_started" } });

    const dummyPool = new FrontendServerPool(1000);
    onTestFinished(() => dummyPool.dispose());
    await expect(
      executeEval(
        flutterAndroid.locks,
        flutterAndroid.registry,
        flutterAndroid.link,
        {
          lock: flutterAndroid.lockId,
          device: flutterAndroid.deviceId,
          code: "1 + 2",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: { cacheDir: tmpdir(), frontendPool: dummyPool } },
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", data: { execution: "not_started" } });

    await expect(
      executeEval(
        flutterAndroid.locks,
        flutterAndroid.registry,
        flutterAndroid.link,
        {
          lock: flutterAndroid.lockId,
          device: flutterAndroid.deviceId,
          code: "import 'dart:math';\npi",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });
  });

  it("executes unbound Dart eval end-to-end with kernel extraction, chunked string read, error mapping, and TCP forward cleanup", async () => {
    const dir = makeTempDir("mobileuse-flutter-e2e-");
    const sdkDir = createFakeFrontendServerSdk(join(dir, "flutter-sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const kernelDir = join(dir, "apk-src");
    mkdirSync(join(kernelDir, "assets", "flutter_assets"), { recursive: true });
    writeFileSync(
      join(kernelDir, "assets", "flutter_assets", "kernel_blob.bin"),
      buildKernelComponent({
        formatVersion: 127,
        languageMajor: 3,
        languageMinor: 11,
        sources: [
          {
            importUri: "package:demo_app/main.dart",
            fileUri: "file:///nonexistent/demo_app/lib/main.dart",
          },
        ],
      }),
    );
    const apkPath = join(dir, "demo.apk");
    const zipRes = spawnSync("zip", ["-r", apkPath, "assets"], { cwd: kernelDir });
    expect(zipRes.status).toBe(0);

    const largePayload = JSON.stringify({ value: "X".repeat(70_000), handles: [] });
    const fullStrings = new Map<string, string>([["objects/large-str", largePayload]]);
    let mode: "ok" | "large" | "runtime_error" = "ok";

    const vmServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      fullStringByObjectId: fullStrings,
      onEvaluate: (params, compiled) => {
        expect(compiled).toBeTruthy();
        expect(params.scope).toEqual({ muBridge: "objects/mu-runtime" });
        if (mode === "runtime_error") {
          return {
            type: "@Error",
            kind: "UnhandledException",
            message: "RangeError (index): Invalid value: Valid value range is empty: 0",
          };
        }
        if (mode === "large") {
          return {
            type: "@Instance",
            kind: "String",
            id: "objects/large-str",
            length: largePayload.length,
            valueAsString: largePayload.slice(0, 128),
            valueAsStringIsTruncated: true,
          };
        }
        return {
          type: "@Instance",
          kind: "String",
          id: "objects/res-1",
          valueAsString: JSON.stringify({ value: 3, handles: [] }),
          valueAsStringIsTruncated: false,
        };
      },
    });

    const resolveCalls: Record<string, unknown>[] = [];
    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method, params): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          resolveCalls.push(params);
          return {
            vmServiceUri: "ws://127.0.0.1:45678/auth=/ws",
            isolateId: "isolates/1",
          };
        }
        throw new Error(`Unexpected SDK call: ${method}`);
      },
    });

    let apkTimestamp = 1700000000;
    let cachedKernel = "";
    let tcpForwardsOpened = 0;
    let tcpForwardsClosed = 0;
    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const flutterHost = {
      cacheDir: join(dir, "cache"),
      env: { MOBILEUSE_FLUTTER_ROOT: sdkDir, PATH: "" },
      homeDir: dir,
      frontendPool: pool,
      openAndroidTcpForward: async (_deviceId: string, remotePort: number) => {
        expect(remotePort).toBe(45678);
        tcpForwardsOpened += 1;
        return {
          host: "127.0.0.1",
          port: vmServer.port,
          close: async () => {
            tcpForwardsClosed += 1;
          },
        };
      },
      runAdb: fakeApkAdb(
        apkPath,
        (dst) => {
          cachedKernel = join(dirname(dirname(dst)), "kernel_blob.bin");
        },
        () => apkTimestamp,
      ),
    };

    const okRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        code: "1 + 2",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(okRes).toEqual({ thread: "main", value: 3 });
    expect(resolveCalls).toEqual([{ target: { kind: "unbound" } }]);
    expect(tcpForwardsOpened).toBe(1);
    expect(tcpForwardsClosed).toBe(1);
    await expect.poll(() => vmServer.getStats().activeConnections).toBe(0);

    mode = "large";
    const largeRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        file: "big.dart",
        code: "'X' * 70000",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(largeRes.thread).toBe("main");
    expect((largeRes.value as string).length).toBe(70_000);
    expect(resolveCalls[1]).toEqual({ target: { kind: "unbound" } });
    expect(tcpForwardsOpened).toBe(2);
    expect(tcpForwardsClosed).toBe(2);

    mode = "ok";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          code: "TRIGGER_COMPILE_ERROR",
          deadlineMs: Date.now() + 10_000,
        },
        10_000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "COMPILE_ERROR", data: { execution: "not_started" } });
    expect(tcpForwardsClosed).toBe(3);

    mode = "runtime_error";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          code: "[][0]",
          deadlineMs: Date.now() + 10_000,
        },
        10_000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "EVAL_FAILED", data: { execution: "failed" } });
    expect(tcpForwardsClosed).toBe(4);
    await expect.poll(() => vmServer.getStats().activeConnections).toBe(0);

    mode = "ok";
    const evaluate = (code: string) =>
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        { lock: harness.lockId, device: harness.deviceId, code, deadlineMs: Date.now() + 10_000 },
        10_000,
        new AbortController().signal,
        { flutter: flutterHost },
      );
    const interrupted = evaluate("WAIT_FOR_DISCONNECT");
    const marker = join(sdkDir, "bin", "cache", "dart-sdk", "bin", "dartaotruntime.started");
    await expect.poll(() => existsSync(marker)).toBe(true);
    vmServer.disconnect();
    await expect(interrupted).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "unknown" },
    });
    await expect(evaluate("1 + 2")).resolves.toEqual({ thread: "main", value: 3 });
    expect(tcpForwardsClosed).toBe(6);
    const previousKernel = cachedKernel;
    expect(existsSync(previousKernel)).toBe(true);
    apkTimestamp++;
    await expect(evaluate("1 + 2")).resolves.toEqual({ thread: "main", value: 3 });
    expect(existsSync(cachedKernel)).toBe(true);
    expect(existsSync(dirname(previousKernel))).toBe(false);
  });

  it("binds @ref with 4-variable scope, resolves default/explicit --library, tracks obj_ handles, enforces routing conflicts, and releases pins only when unconsumed", async () => {
    const dir = makeTempDir("mobileuse-flutter-73-");
    const sdkDir = createFakeFrontendServerSdk(join(dir, "flutter-sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const kernelDir = join(dir, "apk-src");
    mkdirSync(join(kernelDir, "assets", "flutter_assets"), { recursive: true });
    writeFileSync(
      join(kernelDir, "assets", "flutter_assets", "kernel_blob.bin"),
      buildKernelComponent({
        formatVersion: 127,
        languageMajor: 3,
        languageMinor: 11,
        sources: [
          {
            importUri: "package:demo_app/main.dart",
            fileUri: "file:///nonexistent/demo_app/lib/main.dart",
          },
        ],
      }),
    );
    const apkPath = join(dir, "demo.apk");
    expect(spawnSync("zip", ["-r", apkPath, "assets"], { cwd: kernelDir }).status).toBe(0);

    const pendingPins = new Map<string, FakePinEntry>([
      [
        "pin_stateful",
        {
          self: {
            id: "objects/el-1",
            classId: "classes/custom/el",
            libraryUri: "package:flutter/src/widgets/framework.dart",
          },
          state: {
            id: "objects/state-1",
            classId: "classes/custom/state",
            libraryUri: "package:demo_app/features/counter_page.dart",
          },
          widget: {
            id: "objects/widget-1",
            classId: "classes/custom/widget",
            libraryUri: "package:demo_app/widgets/counter_widget.dart",
          },
          renderObject: {
            id: "objects/ro-1",
            classId: "classes/custom/ro",
            libraryUri: "package:flutter/src/rendering/box.dart",
          },
        },
      ],
      [
        "pin_stateless",
        {
          self: {
            id: "objects/el-2",
            classId: "classes/custom/el2",
            libraryUri: "package:flutter/src/widgets/framework.dart",
          },
          state: null,
          widget: {
            id: "objects/widget-2",
            classId: "classes/custom/widget2",
            libraryUri: "package:demo_app/widgets/badge.dart",
          },
          renderObject: null,
        },
      ],
      [
        "pin_object",
        {
          self: {
            id: "objects/repo-1",
            classId: "classes/custom/repo",
            libraryUri: "package:demo_app/data/eval_repo.dart",
          },
        },
      ],
    ]);

    const observedEvals: EvaluateRequest[] = [];
    let evalBehavior: "normal" | "handle" | "runtime_err" | "hang" | "disconnect" = "normal";
    const mintedHandle = "obj_0123456789abcdef0123456789abcdef";

    const vmServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      libraries: [
        { id: "libraries/counter_page", uri: "package:demo_app/features/counter_page.dart" },
        { id: "libraries/counter_widget", uri: "package:demo_app/widgets/counter_widget.dart" },
        { id: "libraries/badge", uri: "package:demo_app/widgets/badge.dart" },
        { id: "libraries/eval_repo", uri: "package:demo_app/data/eval_repo.dart" },
        { id: "libraries/other_eval_repo", uri: "package:demo_app/data/other_eval_repo.dart" },
        { id: "libraries/dup_a", uri: "package:demo_app/a/shared.dart" },
        { id: "libraries/dup_b", uri: "package:demo_app/b/shared.dart" },
      ],
      pendingPins,
      onEvaluate: async (params, _compiled, _compileError, socket, id) => {
        observedEvals.push(params);
        if (evalBehavior === "hang") {
          // An ambiguous reply cannot establish that a submitted expression never ran.
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: 113, message: "invalid" },
              result: {},
            }),
          );
          return null;
        }
        if (evalBehavior === "disconnect") {
          socket.destroy();
          return null;
        }
        if (evalBehavior === "runtime_err") {
          return {
            type: "@Error",
            kind: "UnhandledException",
            message: "NoSuchMethodError: Class '_CounterState' has no instance getter 'missing'",
          };
        }
        if (evalBehavior === "handle") {
          return {
            type: "@Instance",
            kind: "String",
            id: "objects/handle-res",
            valueAsString: JSON.stringify({
              value: { nested: [{ handle: mintedHandle, type: "EvalRepo" }] },
              handles: [mintedHandle],
            }),
            valueAsStringIsTruncated: false,
          };
        }
        return {
          type: "@Instance",
          kind: "String",
          id: "objects/ok-res",
          valueAsString: JSON.stringify({ value: "ok", handles: [] }),
          valueAsStringIsTruncated: false,
        };
      },
    });

    const releasedPins: string[] = [];
    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method, params): JsonValue => {
        if (method === SdkMethod.UI_GET_TREE) {
          return {
            screen: { width: 1080, height: 2400, unit: "px", scale: 2, rotation: 0 },
            maxLocalId: 3,
            roots: [
              {
                id: 1,
                className: "io.flutter.embedding.android.FlutterView",
                simpleName: "FlutterView",
                bounds: { x: 0, y: 0, width: 1080, height: 2400 },
                state: { enabled: true },
                actions: [],
                origin: "view",
                children: [
                  {
                    id: 2,
                    className: "flutter.CounterPage",
                    simpleName: "CounterPage",
                    bounds: { x: 0, y: 0, width: 1080, height: 400 },
                    state: { enabled: true },
                    actions: [],
                    origin: "flutter",
                    flutter: { local: true },
                  },
                  {
                    id: 3,
                    className: "flutter.Badge",
                    simpleName: "Badge",
                    bounds: { x: 0, y: 400, width: 200, height: 100 },
                    state: { enabled: true },
                    actions: [],
                    origin: "flutter",
                    flutter: { local: true },
                  },
                ],
              },
            ],
          };
        }
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          assert(checkSchema(FlutterEvalResolveRpcParamsSchema, params));
          const { target } = params;
          if (target.kind === "node" && target.localId === 2) {
            return {
              vmServiceUri: "ws://127.0.0.1:45678/auth=/ws",
              isolateId: "isolates/1",
              pinId: "pin_stateful",
            };
          }
          if (target.kind === "node" && target.localId === 3) {
            return {
              vmServiceUri: "ws://127.0.0.1:45678/auth=/ws",
              isolateId: "isolates/1",
              pinId: "pin_stateless",
            };
          }
          if (target.kind === "object" && target.handle === mintedHandle) {
            return {
              vmServiceUri: "ws://127.0.0.1:45678/auth=/ws",
              isolateId: "isolates/1",
              pinId: "pin_object",
            };
          }
          return {
            vmServiceUri: "ws://127.0.0.1:45678/auth=/ws",
            isolateId: "isolates/1",
          };
        }
        if (method === SdkMethod.RUNTIME_FLUTTER_RELEASE) {
          assert(checkSchema(EvalReleaseParamsSchema, params));
          releasedPins.push(params.pinId);
          return { released: true };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const app = harness.registry.resolveApp(harness.deviceId);
    const snapshot = await harness.registry
      .snapshotStore(app)
      .refresh(app.connection, new AbortController().signal, 5000, {
        kind: "tree",
        reply: {},
      });
    const rootNode = snapshot.raw.roots[0];
    if (!rootNode?.children?.[0] || !rootNode.children[1]) {
      throw new Error("Expected FlutterView root with two Flutter children");
    }
    const nativeRef = `@${rootNode.id}`;
    const statefulRef = `@${rootNode.children[0].id}`;
    const statelessRef = `@${rootNode.children[1].id}`;

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());
    const flutterHost = {
      cacheDir: join(dir, "cache"),
      env: { MOBILEUSE_FLUTTER_ROOT: sdkDir, PATH: "" },
      homeDir: dir,
      frontendPool: pool,
      openAndroidTcpForward: async () => ({
        host: "127.0.0.1",
        port: vmServer.port,
        close: async () => {},
      }),
      runAdb: fakeApkAdb(apkPath),
    };

    for (const conflict of [
      { target: statefulRef, runtime: "native" as const, code: "self" },
      { target: statefulRef, file: "check.kt", code: "self" },
      { target: nativeRef, runtime: "flutter" as const, code: "self" },
      { target: nativeRef, file: "check.dart", code: "self" },
      { runtime: "native" as const, library: "eval_repo.dart", code: "1 + 1" },
    ]) {
      await expect(
        executeEval(
          harness.locks,
          harness.registry,
          harness.link,
          {
            lock: harness.lockId,
            device: harness.deviceId,
            ...conflict,
            deadlineMs: Date.now() + 5000,
          },
          5000,
          new AbortController().signal,
          { flutter: flutterHost },
        ),
      ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });
    }

    const statefulRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: statefulRef,
        code: "state._count",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(statefulRes).toEqual({ target: statefulRef, thread: "main", value: "ok" });
    expect(observedEvals.at(-1)).toMatchObject({
      targetId: "libraries/counter_page",
      scope: {
        muBridge: "objects/mu-runtime",
        self: "objects/el-1",
        state: "objects/state-1",
        widget: "objects/widget-1",
        renderObject: "objects/ro-1",
      },
    });
    expect(String(observedEvals.at(-1)?.expression)).toContain(
      'muBridge.consumePin("pin_stateful")',
    );
    expect(releasedPins).toEqual([]);

    await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: statelessRef,
        code: "state == null",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(observedEvals.at(-1)).toMatchObject({
      targetId: "libraries/badge",
      scope: {
        muBridge: "objects/mu-runtime",
        self: "objects/el-2",
        widget: "objects/widget-2",
      },
    });
    expect(String(observedEvals.at(-1)?.expression)).toContain("final dynamic state = null;");
    expect(String(observedEvals.at(-1)?.expression)).toContain(
      "final dynamic renderObject = null;",
    );
    expect(releasedPins).toEqual([]);

    evalBehavior = "handle";
    const minted = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        library: "eval_repo.dart",
        code: "EvalRepo.instance",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(observedEvals.at(-1)?.targetId).toBe("libraries/eval_repo");
    expect(minted.value).toEqual({ nested: [{ handle: mintedHandle, type: "EvalRepo" }] });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: mintedHandle,
          runtime: "native",
          code: "self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

    evalBehavior = "normal";
    await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: mintedHandle,
        code: "self._secret",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(observedEvals.at(-1)).toMatchObject({
      targetId: "libraries/eval_repo",
      scope: {
        muBridge: "objects/mu-runtime",
        self: "objects/repo-1",
      },
    });
    expect(releasedPins).toEqual([]);

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          library: "missing_file.dart",
          code: "1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", data: { execution: "not_started" } });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          library: "shared.dart",
          code: "1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({
      code: "AMBIGUOUS",
      data: { execution: "not_started" },
      message: expect.stringMatching(/a\/shared\.dart.*b\/shared\.dart/),
    });

    evalBehavior = "runtime_err";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: statefulRef,
          code: "state.missing",
          deadlineMs: Date.now() + 10_000,
        },
        10_000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "EVAL_FAILED", data: { execution: "failed" } });
    expect(releasedPins).toEqual([]);

    evalBehavior = "normal";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: statefulRef,
          code: "TRIGGER_COMPILE_ERROR",
          deadlineMs: Date.now() + 10_000,
        },
        10_000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "COMPILE_ERROR", data: { execution: "not_started" } });
    expect(releasedPins).toEqual(["pin_stateful"]);

    evalBehavior = "hang";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: statefulRef,
          code: "1 + 1",
          deadlineMs: Date.now() + 300,
        },
        300,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", data: { execution: "unknown" } });
    expect(releasedPins).toEqual(["pin_stateful", "pin_stateful"]);

    evalBehavior = "disconnect";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: statefulRef,
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "DISCONNECTED", data: { execution: "unknown" } });
    expect(releasedPins).toEqual(["pin_stateful", "pin_stateful", "pin_stateful"]);

    evalBehavior = "hang";
    const beforeUnlockCount = observedEvals.length;
    const unlockPromise = executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: statefulRef,
        code: "1 + 1",
        deadlineMs: Date.now() + 5000,
      },
      5000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    await expect.poll(() => observedEvals.length).toBe(beforeUnlockCount + 1);
    harness.locks.release({ lockId: harness.lockId });
    await expect(unlockPromise).rejects.toMatchObject({
      code: "LOCK_REQUIRED",
      data: { execution: "unknown" },
    });
    expect(releasedPins).toEqual(["pin_stateful", "pin_stateful", "pin_stateful", "pin_stateful"]);
  });
});

describe("iOS simulator Flutter eval: in-place kernel_blob, direct 127.0.0.1, foreground hard-block, and cross-platform suffix checks", () => {
  it("resolves iOS simulator kernel_blob.bin in place without copying and rejects missing debug assets", async () => {
    const dir = makeTempDir("mobileuse-ios-kernel-");
    const appBundle = join(dir, "Runner.app");
    const assetsDir = join(appBundle, "Frameworks", "App.framework", "flutter_assets");
    mkdirSync(assetsDir, { recursive: true });
    const inPlaceBlob = join(assetsDir, "kernel_blob.bin");
    const comp = buildKernelComponent({
      formatVersion: 127,
      languageMajor: 3,
      languageMinor: 11,
      sources: [
        { importUri: "package:ios_demo/main.dart", fileUri: "file:///src/ios_demo/lib/main.dart" },
      ],
    });
    writeFileSync(inPlaceBlob, comp);

    const cacheRoot = join(dir, "cache");
    const { size, mtimeMs } = statSync(inPlaceBlob);
    const oldKey = seedOldKernelCache(
      cacheRoot,
      ["ios", "SIM-UDID-1", "dev.mobileuse.iosDemo"],
      `${inPlaceBlob}|${size}:${Math.trunc(mtimeMs)}`,
    );
    const resolved = await resolveIosKernelBlob({
      getAppContainer: async () => appBundle,
      deviceId: "SIM-UDID-1",
      appId: "dev.mobileuse.iosDemo",
      cacheRoot,
      signal: new AbortController().signal,
    });
    expect(resolved.fingerprint).not.toBe(oldKey);
    expect(resolved.kernelBlobPath).toBe(inPlaceBlob);
    expect(resolved.formatVersion).toBe(127);
    expect(existsSync(resolved.packageConfigPath)).toBe(true);
    expect(existsSync(join(dirname(resolved.packageConfigPath), "kernel_blob.bin"))).toBe(false);

    const pkgConfig = JSON.parse(readFileSync(resolved.packageConfigPath, "utf8")) as {
      packages: Array<{ name: string; languageVersion: string }>;
    };
    expect(pkgConfig.packages).toContainEqual(
      expect.objectContaining({ name: "ios_demo", languageVersion: "3.11" }),
    );

    const releaseBundle = join(dir, "ReleaseRunner.app");
    mkdirSync(releaseBundle, { recursive: true });
    await expect(
      resolveIosKernelBlob({
        getAppContainer: async () => releaseBundle,
        deviceId: "SIM-UDID-1",
        appId: "dev.mobileuse.iosRelease",
        cacheRoot,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });

    await expect(
      resolveIosKernelBlob({
        getAppContainer: async () => {
          throw new Error("No such app");
        },
        deviceId: "SIM-UDID-1",
        appId: "dev.mobileuse.missing",
        cacheRoot,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("only removes unused fingerprints for the same app and device and never removes installed assets", async () => {
    const dir = makeTempDir("mobileuse-cache-ownership-");
    const sdkDir = createFakeFrontendServerSdk(join(dir, "sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const sdk = discoverFlutterSdk(
      { vmVersion: "3.13.5 (stable)", kernelFormat: 127 },
      { env: { MOBILEUSE_FLUTTER_ROOT: sdkDir, PATH: "" }, homeDir: dir },
    );
    const install = (bundle: string, deviceId: string, appId: string) => {
      const container = join(dir, bundle);
      const assets = join(container, "Frameworks", "App.framework", "flutter_assets");
      mkdirSync(assets, { recursive: true });
      writeFileSync(
        join(assets, "kernel_blob.bin"),
        buildKernelComponent({
          formatVersion: 127,
          languageMajor: 3,
          languageMinor: 11,
          sources: [],
        }),
      );
      return resolveIosKernelBlob({
        deviceId,
        appId,
        getAppContainer: async () => container,
        cacheRoot: join(dir, "cache"),
        signal: new AbortController().signal,
      });
    };
    const previous = await install("old.app", "A", "demo");
    const otherDevice = await install("second.app", "B", "demo");
    const otherApp = await install("other.app", "A", "other");
    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());
    const lease = pool.acquire(sdk, previous);
    await lease.proc.ensureInitialized("package:demo/main.dart", new AbortController().signal);
    const current = await install("new.app", "A", "demo");
    const prune = () => pruneKernelCache(current, (path) => pool.retireIdle(path));
    prune();
    expect(existsSync(previous.packageConfigPath)).toBe(true);
    expect(lease.proc.isAlive()).toBe(true);
    lease.release();
    prune();
    expect(lease.proc.isAlive()).toBe(false);
    expect(existsSync(dirname(previous.packageConfigPath))).toBe(false);
    expect(existsSync(previous.kernelBlobPath)).toBe(true);
    for (const artifact of [current, otherDevice, otherApp]) {
      expect(existsSync(artifact.packageConfigPath)).toBe(true);
    }
  });

  it("enforces iOS foreground hard-block before flutterResolve or VM Service, connects directly to 127.0.0.1, and ignores handle-shaped maps when routing by file suffix", async () => {
    const dir = makeTempDir("mobileuse-ios-flutter-e2e-");
    const sdkRoot = createFakeFrontendServerSdk(join(dir, "flutter-sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const appBundle = join(dir, "Runner.app");
    const assetsDir = join(appBundle, "Frameworks", "App.framework", "flutter_assets");
    mkdirSync(assetsDir, { recursive: true });
    const inPlaceBlob = join(assetsDir, "kernel_blob.bin");
    writeFileSync(
      inPlaceBlob,
      buildKernelComponent({
        formatVersion: 127,
        languageMajor: 3,
        languageMinor: 11,
        sources: [
          {
            importUri: "package:demo_app/main.dart",
            fileUri: "file:///app/demo_app/lib/main.dart",
          },
        ],
      }),
    );

    const plainMap = { handle: "obj_abcdefabcdefabcdefabcdefabcdefab", type: "Application" };
    const vm = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      onEvaluate: async () => ({
        type: "@Instance",
        kind: "String",
        valueAsString: JSON.stringify({ value: plainMap, handles: [] }),
      }),
    });

    let flutterResolveCalls = 0;
    let flutterReleaseCalls = 0;
    let nativeResolveCalls = 0;
    let dropForegroundDuringResolve = false;

    const harness = setupEvalHarness({
      platform: "ios",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          flutterResolveCalls += 1;
          if (dropForegroundDuringResolve) {
            harness.registry.resolveApp(harness.deviceId).foreground = false;
            return {
              vmServiceUri: `ws://127.0.0.1:${vm.port}/tok=/ws`,
              isolateId: "isolates/1",
              pinId: "pin_bg_race",
            };
          }
          return {
            vmServiceUri: `ws://127.0.0.1:${vm.port}/tok=/ws`,
            isolateId: "isolates/1",
          };
        }
        if (method === SdkMethod.RUNTIME_FLUTTER_RELEASE) {
          flutterReleaseCalls += 1;
          return { released: true };
        }
        if (method === SdkMethod.RUNTIME_RESOLVE) {
          nativeResolveCalls += 1;
          throw new RpcProtocolError("UNSUPPORTED", "stop-at-native-resolve");
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());
    const flutterHost = {
      cacheDir: join(dir, "cache"),
      frontendPool: pool,
      getIosAppContainer: async () => appBundle,
      env: { MOBILEUSE_FLUTTER_ROOT: sdkRoot },
      homeDir: dir,
    };

    harness.registry.resolveApp(harness.deviceId).foreground = false;
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "APP_NOT_FOREGROUND", data: { execution: "not_started" } });
    expect(flutterResolveCalls).toBe(0);
    expect(vm.getStats().totalConnections).toBe(0);

    harness.registry.resolveApp(harness.deviceId).foreground = true;
    const ok = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        code: `{'handle': '${plainMap.handle}', 'type': 'Application'}`,
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(ok).toEqual({ thread: "main", value: plainMap });
    expect(flutterResolveCalls).toBe(1);
    const connectionsAfterForegroundEval = vm.getStats().totalConnections;
    expect(connectionsAfterForegroundEval).toBeGreaterThan(0);
    expect(vm.getStats().nonUpgradeWsRequests).toBe(0);
    await expect.poll(() => vm.getStats().activeConnections).toBe(0);

    dropForegroundDuringResolve = true;
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: "obj_0123456789abcdef0123456789abcdef",
          runtime: "flutter",
          code: "self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "APP_NOT_FOREGROUND", data: { execution: "not_started" } });
    expect(vm.getStats().totalConnections).toBe(connectionsAfterForegroundEval);
    expect(flutterReleaseCalls).toBe(0);
    dropForegroundDuringResolve = false;
    harness.registry.resolveApp(harness.deviceId).foreground = true;

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          file: "probe.kt",
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          file: "probe.swift",
          runtime: "flutter",
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          file: "probe.dart",
          runtime: "native",
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost },
      ),
    ).rejects.toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: plainMap.handle,
          file: "probe.swift",
          code: "self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { flutter: flutterHost, lldbDapPath: join(dir, "unused-lldb-dap") },
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED", message: "stop-at-native-resolve" });
    expect(nativeResolveCalls).toBe(1);

    const dartFileRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        file: "probe.dart",
        code: `{'handle': '${plainMap.handle}', 'type': 'Application'}`,
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { flutter: flutterHost },
    );
    expect(dartFileRes).toEqual({ thread: "main", value: plainMap });

    const pureIos = setupEvalHarness({
      platform: "ios",
      hasFlutterModule: false,
      onRequest: () => {
        throw new Error("should not reach SDK");
      },
    });
    await expect(
      executeEval(
        pureIos.locks,
        pureIos.registry,
        pureIos.link,
        {
          lock: pureIos.lockId,
          device: pureIos.deviceId,
          file: "probe.dart",
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED", data: { execution: "not_started" } });
  });
});

describe("DDS HTTP 302 redirect and ServiceRegistered collaborative compiler detection", () => {
  it("follows HTTP 302 to DDS, reuses external compileExpression without starting frontend_server, and releases the short connection", async () => {
    const dir = makeTempDir("mobileuse-dds-collab-");
    const ddsServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      initialServices: [
        { service: "reloadSources", alias: "Flutter Tools" },
        { service: "compileExpression", alias: "Flutter Tools" },
      ],
      onEvaluate: async () => ({
        type: "@Instance",
        kind: "String",
        valueAsString: JSON.stringify({ value: "dds-collab-ok", handles: [] }),
      }),
    });
    const rawVmServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      redirectTo: `http://127.0.0.1:${ddsServer.port}/ddsTok=/`,
      onEvaluate: async () => {
        throw new Error("should have redirected to DDS");
      },
    });

    let forwardClosed = 0;
    let kernelExtracted = 0;
    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          return {
            vmServiceUri: `ws://127.0.0.1:40021/rawTok=/ws`,
            isolateId: "isolates/1",
          };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const result = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        code: "1 + 2",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      {
        flutter: {
          cacheDir: join(dir, "cache"),
          frontendPool: pool,
          openAndroidTcpForward: async () => ({
            host: "127.0.0.1",
            port: rawVmServer.port,
            close: async () => {
              forwardClosed += 1;
            },
          }),
          runAdb: async () => {
            kernelExtracted += 1;
            throw new Error("collaborative mode must not extract APK kernel_blob.bin");
          },
          env: { PATH: "" },
          homeDir: dir,
        },
      },
    );

    expect(result).toEqual({ thread: "main", value: "dds-collab-ok" });
    expect(rawVmServer.getStats().redirectedUpgradeCount).toBe(1);
    expect(rawVmServer.getStats().totalConnections).toBe(0);
    expect(rawVmServer.getStats().nonUpgradeWsRequests).toBe(0);
    expect(ddsServer.getStats().wsPaths).toEqual(["/ddsTok=/ws"]);
    expect(ddsServer.getStats().listenedStreams).toContain("Service");
    expect(ddsServer.getStats().registeredServices).toEqual([]);
    expect(kernelExtracted).toBe(0);
    expect(forwardClosed).toBe(1);
    await expect.poll(() => ddsServer.getStats().activeConnections).toBe(0);
  });

  it("falls back to standalone frontend_server when 302 Location already ends with /ws and Service stream has no compileExpression", async () => {
    const dir = makeTempDir("mobileuse-dds-standalone-");
    const sdkRoot = createFakeFrontendServerSdk(join(dir, "flutter-sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const appBundle = join(dir, "Runner.app");
    const assetsDir = join(appBundle, "Frameworks", "App.framework", "flutter_assets");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(
      join(assetsDir, "kernel_blob.bin"),
      buildKernelComponent({
        formatVersion: 127,
        languageMajor: 3,
        languageMinor: 11,
        sources: [
          {
            importUri: "package:demo_app/main.dart",
            fileUri: "file:///app/demo_app/lib/main.dart",
          },
        ],
      }),
    );

    let observedCompiledKernel: string | null = null;
    const ddsServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      initialServices: [{ service: "reloadSources", alias: "Other Tool" }],
      onEvaluate: async (_params, compiled) => {
        observedCompiledKernel = compiled;
        return {
          type: "@Instance",
          kind: "String",
          valueAsString: JSON.stringify({ value: "standalone-after-302", handles: [] }),
        };
      },
    });
    const rawVmServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      redirectTo: `http://127.0.0.1:${ddsServer.port}/ddsTok=/ws`,
      onEvaluate: async () => {
        throw new Error("should have redirected to DDS");
      },
    });

    const harness = setupEvalHarness({
      platform: "ios",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          return {
            vmServiceUri: `ws://127.0.0.1:${rawVmServer.port}/rawTok=/ws`,
            isolateId: "isolates/1",
          };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const result = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        code: "1 + 2",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      {
        flutter: {
          cacheDir: join(dir, "cache"),
          frontendPool: pool,
          getIosAppContainer: async () => appBundle,
          env: { MOBILEUSE_FLUTTER_ROOT: sdkRoot },
          homeDir: dir,
        },
      },
    );

    expect(result).toEqual({ thread: "main", value: "standalone-after-302" });
    expect(ddsServer.getStats().wsPaths).toEqual(["/ddsTok=/ws"]);
    expect(ddsServer.getStats().registeredServices).toEqual(["compileExpression"]);
    expect(Buffer.from(observedCompiledKernel ?? "", "base64").toString("utf8")).toContain(
      "COMPILED:",
    );
    await expect.poll(() => ddsServer.getStats().activeConnections).toBe(0);
  });

  it("enters collaborative mode on direct VM Service without 302 when ServiceRegistered already lists compileExpression", async () => {
    const dir = makeTempDir("mobileuse-direct-collab-");
    const directServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      initialServices: [{ service: "compileExpression", alias: "External IDE" }],
      onEvaluate: async () => ({
        type: "@Instance",
        kind: "String",
        valueAsString: JSON.stringify({ value: "direct-collab-ok", handles: [] }),
      }),
    });

    const harness = setupEvalHarness({
      platform: "ios",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          return {
            vmServiceUri: `ws://127.0.0.1:${directServer.port}/directTok=/ws`,
            isolateId: "isolates/1",
          };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const result = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        code: "1 + 2",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      {
        flutter: {
          cacheDir: join(dir, "cache"),
          frontendPool: pool,
          getIosAppContainer: async () => {
            throw new Error("collaborative mode must not resolve app container");
          },
          env: { PATH: "" },
          homeDir: dir,
        },
      },
    );

    expect(result).toEqual({ thread: "main", value: "direct-collab-ok" });
    expect(directServer.getStats().nonUpgradeWsRequests).toBe(0);
    expect(directServer.getStats().wsPaths).toEqual(["/directTok=/ws", "/directTok=/ws"]);
    expect(directServer.getStats().registeredServices).toEqual([]);
    await expect.poll(() => directServer.getStats().activeConnections).toBe(0);
  });

  it("connects directly to host-side DDS on Android when Service.getInfo() already yields host DDS port", async () => {
    const dir = makeTempDir("mobileuse-android-host-dds-");
    const hostDdsServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      initialServices: [{ service: "compileExpression", alias: "Flutter Tools" }],
      onEvaluate: async () => ({
        type: "@Instance",
        kind: "String",
        valueAsString: JSON.stringify({ value: "android-host-dds-ok", handles: [] }),
      }),
    });
    // Simulate an ADB forward to a non-existent device port (immediately closes TCP sockets).
    const refusedForwardServer = createServer((_req, res) => {
      res.socket?.destroy();
    });
    refusedForwardServer.on("upgrade", (_req, socket) => {
      socket.destroy();
    });
    await new Promise<void>((resolve) => refusedForwardServer.listen(0, "127.0.0.1", resolve));
    onTestFinished(
      () => new Promise<void>((resolve) => refusedForwardServer.close(() => resolve())),
    );
    const deadForwardPort = (refusedForwardServer.address() as AddressInfo).port;

    let forwardClosed = 0;
    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          return {
            vmServiceUri: `ws://127.0.0.1:${hostDdsServer.port}/hostDdsTok=/ws`,
            isolateId: "isolates/1",
          };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const result = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        code: "1 + 2",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      {
        flutter: {
          cacheDir: join(dir, "cache"),
          frontendPool: pool,
          openAndroidTcpForward: async () => ({
            host: "127.0.0.1",
            port: deadForwardPort,
            close: async () => {
              forwardClosed += 1;
            },
          }),
          runAdb: async () => {
            throw new Error("collaborative mode must not extract APK kernel_blob.bin");
          },
          env: { PATH: "" },
          homeDir: dir,
        },
      },
    );

    expect(result).toEqual({ thread: "main", value: "android-host-dds-ok" });
    expect(forwardClosed).toBe(1);
    expect(hostDdsServer.getStats().wsPaths).toEqual(["/hostDdsTok=/ws", "/hostDdsTok=/ws"]);
    expect(hostDdsServer.getStats().registeredServices).toEqual([]);
    await expect.poll(() => hostDdsServer.getStats().activeConnections).toBe(0);
  });
});

describe("Flutter eval review regression checks (S1, S2, S3, S4, S8)", () => {
  it("only starts the idle timer when the final compiler user releases the process", async () => {
    const dir = makeTempDir("mobileuse-fs-lease-");
    const sdkDir = createFakeFrontendServerSdk(join(dir, "sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const sdk = discoverFlutterSdk(
      { vmVersion: "3.13.5 (stable)", kernelFormat: 127 },
      { env: { MOBILEUSE_FLUTTER_ROOT: sdkDir, PATH: "" }, homeDir: dir },
    );
    const artifact = {
      kernelBlobPath: join(dir, "kernel_blob.bin"),
      packageConfigPath: join(dir, "package_config.json"),
    };
    const pool = new FrontendServerPool(20);
    onTestFinished(() => pool.dispose());
    const first = pool.acquire(sdk, artifact);
    await first.proc.ensureInitialized("package:demo/main.dart", new AbortController().signal);
    const second = pool.acquire(sdk, artifact);
    expect(second.proc).toBe(first.proc);
    first.release();
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(second.proc.isAlive()).toBe(true);
    second.release();
    await expect.poll(() => second.proc.isAlive()).toBe(false);
  });

  it("S1: stops FrontendServerProcess on abort, accepts independent output boundary keys, handles mid-result exit and spawn error, and avoids stale output on next compile", async () => {
    const dir = makeTempDir("mobileuse-s1-frontend-");
    const sdkDir = createFakeFlutterSdk(join(dir, "sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const runtimePath = join(sdkDir, "bin", "cache", "dart-sdk", "bin", "dartaotruntime");
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--output-dill');
const outDill = outIdx >= 0 ? args[outIdx + 1] : '/tmp/out.dill';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = [];
let idx = 0;
let waiting = null;
let outSeq = 0;
function nextLine() {
  if (idx < lines.length) return Promise.resolve(lines[idx++]);
  return new Promise((r) => { waiting = r; });
}
rl.on('line', (line) => {
  if (waiting) { const w = waiting; waiting = null; w(line); }
  else lines.push(line);
});
(async () => {
  while (true) {
    const cmd = await nextLine();
    if (cmd === 'quit') process.exit(0);
    if (cmd === 'accept') continue;
    if (cmd.startsWith('compile ')) {
      const k = 'init-key';
      process.stdout.write('result ' + k + '\\n' + k + '\\n' + k + ' ' + outDill + ' 0\\n');
      continue;
    }
    if (cmd.startsWith('compile-expression ')) {
      const inputKey = cmd.slice('compile-expression '.length);
      const outKey = 'server-out-key-' + (++outSeq);
      const expr = await nextLine();
      for (let section = 0; section < 5; section++) {
        while ((await nextLine()) !== inputKey) {}
      }
      await nextLine();
      await nextLine();
      await nextLine();
      await nextLine();
      if (expr.includes('SLOW_ABORT')) {
        await new Promise((r) => setTimeout(r, 300));
        fs.writeFileSync(outDill, Buffer.from('STALE_RESULT', 'utf8'));
        process.stdout.write('result ' + outKey + '\\n' + outKey + ' ' + outDill + ' 0\\n');
        continue;
      }
      if (expr.includes('CRASH_MID_RESULT')) {
        process.stdout.write('result ' + outKey + '\\npartial diag\\n');
        process.exit(1);
      }
      fs.writeFileSync(outDill, Buffer.from('OK:' + expr, 'utf8'));
      process.stdout.write('result ' + outKey + '\\n' + outKey + ' ' + outDill + ' 0\\n');
    }
  }
})();
`;
    writeFileSync(runtimePath, script);
    chmodSync(runtimePath, 0o755);

    const kernelBlobPath = join(dir, "kernel_blob.bin");
    const pkgConfigPath = join(dir, "package_config.json");
    writeFileSync(kernelBlobPath, Buffer.from("kernel"));
    writeFileSync(pkgConfigPath, JSON.stringify({ configVersion: 2, packages: [] }));
    const sdkInfo = discoverFlutterSdk(
      { vmVersion: "3.13.5 (stable)", kernelFormat: 127 },
      { env: { MOBILEUSE_FLUTTER_ROOT: sdkDir, PATH: "" }, homeDir: dir },
    );

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const artifact = { kernelBlobPath, packageConfigPath: pkgConfigPath };
    const first = pool.acquire(sdkInfo, artifact);
    const proc1 = first.proc;
    await proc1.ensureInitialized("package:demo/main.dart", new AbortController().signal);
    expect(proc1.isAlive()).toBe(true);

    const abortController = new AbortController();
    const slowPromise = proc1.compileExpression(
      { expression: "SLOW_ABORT", libraryUri: "package:demo/main.dart" },
      abortController.signal,
    );
    setTimeout(() => abortController.abort(new RpcProtocolError("TIMEOUT", "aborted")), 40);
    await expect(slowPromise).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(proc1.isAlive()).toBe(false);

    first.release();
    const second = pool.acquire(sdkInfo, artifact);
    const proc2 = second.proc;
    expect(proc2).not.toBe(proc1);
    await proc2.ensureInitialized("package:demo/main.dart", new AbortController().signal);
    const freshB64 = await proc2.compileExpression(
      { expression: "FRESH_EXPR", libraryUri: "package:demo/main.dart" },
      new AbortController().signal,
    );
    expect(Buffer.from(freshB64, "base64").toString("utf8")).toBe("OK:FRESH_EXPR");

    await expect(
      proc2.compileExpression(
        { expression: "CRASH_MID_RESULT", libraryUri: "package:demo/main.dart" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "INTERNAL" });
    expect(proc2.isAlive()).toBe(false);
    second.release();

    const missingRuntimeProc = new FrontendServerProcess(
      { ...sdkInfo, dartaotruntime: join(dir, "nonexistent-dartaotruntime") },
      kernelBlobPath,
      pkgConfigPath,
    );
    await expect(
      missingRuntimeProc.ensureInitialized("package:demo/main.dart", new AbortController().signal),
    ).rejects.toMatchObject({ code: "INTERNAL" });
    expect(missingRuntimeProc.isAlive()).toBe(false);
  });

  it("scales pinTtlMs without sending a daemon-generated SDK session ID", async () => {
    const dir = makeTempDir("mobileuse-s2-s3-");
    const pendingPins = new Map<string, FakePinEntry>([
      [
        "pin_obj",
        {
          self: {
            id: "objects/repo",
            classId: "classes/custom/repo",
            libraryUri: "package:demo_app/main.dart",
          },
        },
      ],
    ]);
    const vmServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      pendingPins,
      initialServices: [{ service: "compileExpression", alias: "Flutter Tools" }],
      onEvaluate: async () => ({
        type: "@Instance",
        kind: "String",
        valueAsString: JSON.stringify({
          value: { handle: "obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", type: "Repo" },
          handles: ["obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
        }),
      }),
    });

    const recordedParams: FlutterEvalResolveRpcParams[] = [];

    const handleSdkRequest = (method: string, params: Record<string, unknown>): JsonValue => {
      if (method === SdkMethod.RUNTIME_FLUTTER_RELEASE) return { released: true };
      if (method !== SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
        throw new Error(`Unexpected SDK method: ${method}`);
      }
      assert(checkSchema(FlutterEvalResolveRpcParamsSchema, params));
      recordedParams.push(params);
      const { target } = params;
      return {
        vmServiceUri: `ws://127.0.0.1:${vmServer.port}/tok=/ws`,
        isolateId: "isolates/1",
        ...(target.kind === "object" ? { pinId: "pin_obj" } : {}),
      };
    };

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const makeHost = () => ({
      flutter: {
        cacheDir: join(dir, "cache"),
        frontendPool: pool,
        openAndroidTcpForward: async (_dev: string, port: number) => ({
          host: "127.0.0.1",
          port,
          close: async () => {},
        }),
        env: { PATH: "" },
        homeDir: dir,
      },
    });

    const h1 = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: handleSdkRequest,
    });
    const minted = await executeEval(
      h1.locks,
      h1.registry,
      h1.link,
      {
        lock: h1.lockId,
        device: h1.deviceId,
        code: "Repo.instance",
        deadlineMs: Date.now() + 30_000,
      },
      30_000,
      new AbortController().signal,
      makeHost(),
    );
    expect(minted).toEqual({
      thread: "main",
      value: { handle: "obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", type: "Repo" },
    });
    expect(recordedParams[0]?.pinTtlMs).toBeUndefined();

    await executeEval(
      h1.locks,
      h1.registry,
      h1.link,
      {
        lock: h1.lockId,
        device: h1.deviceId,
        target: "obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        code: "self.toString()",
        deadlineMs: Date.now() + 30_000,
      },
      30_000,
      new AbortController().signal,
      makeHost(),
    );
    expect(recordedParams[1]).not.toHaveProperty("session");
    expect(recordedParams[1]?.pinTtlMs).toBeGreaterThanOrEqual(30_000);

    await executeEval(
      h1.locks,
      h1.registry,
      h1.link,
      {
        lock: h1.lockId,
        device: h1.deviceId,
        target: "obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        code: "self.toString()",
        deadlineMs: Date.now() + 4_000,
      },
      4_000,
      new AbortController().signal,
      makeHost(),
    );
    expect(recordedParams[2]?.pinTtlMs).toBe(15_000);
  });

  it("S4: maps VmRpcError codes by execution stage instead of flattening to EVAL_FAILED", () => {
    const capture = (err: unknown): unknown => {
      try {
        mapVmEvaluateError(err);
      } catch (caught) {
        return caught;
      }
    };

    expect(
      capture(
        new VmRpcError(113, "Expression compilation error", { details: "Undefined name foo" }),
      ),
    ).toMatchObject({
      code: "COMPILE_ERROR",
      message: "Undefined name foo",
      data: { execution: "not_started" },
    });
    expect(capture(new VmRpcError(113, "Fallback compile msg"))).toMatchObject({
      code: "COMPILE_ERROR",
      message: "Fallback compile msg",
      data: { execution: "not_started" },
    });
    expect(capture(new VmRpcError(112, "Service disappeared"))).toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "unknown" },
    });
    expect(capture(new VmRpcError(-32601, "Method not found"))).toMatchObject({
      code: "UNSUPPORTED",
      data: { execution: "not_started" },
    });
    for (const code of [105, -32602, -32600]) {
      expect(capture(new VmRpcError(code, `precondition ${code}`))).toMatchObject({
        code: "INTERNAL",
        data: { execution: "not_started" },
      });
    }
    expect(capture(new VmRpcError(199, "Other VM error"))).toMatchObject({
      code: "INTERNAL",
      data: { execution: "unknown" },
    });
    const existing = new RpcProtocolError("EVAL_FAILED", "user threw", { execution: "failed" });
    expect(capture(existing)).toBe(existing);
  });

  it("S8: iOS Flutter eval fails fast with DISCONNECTED on unreachable VM Service without opening a second connection", async () => {
    const dir = makeTempDir("mobileuse-s8-ios-fastfail-");
    let tcpConnections = 0;
    const dropServer = createNetServer((socket) => {
      tcpConnections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => dropServer.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => dropServer.close(() => resolve())));
    const deadPort = (dropServer.address() as AddressInfo).port;

    const harness = setupEvalHarness({
      platform: "ios",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          return {
            vmServiceUri: `ws://127.0.0.1:${deadPort}/iosTok=/ws`,
            isolateId: "isolates/1",
          };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          code: "1 + 2",
          deadlineMs: Date.now() + 10_000,
        },
        10_000,
        new AbortController().signal,
        {
          flutter: {
            cacheDir: join(dir, "cache"),
            frontendPool: pool,
            env: { PATH: "" },
            homeDir: dir,
          },
        },
      ),
    ).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "not_started" },
    });
    expect(tcpConnections).toBe(1);
  });

  it("clears FrontendServerProcess stderr across compiles and wakes in-flight compile immediately on evict/stop", async () => {
    const dir = makeTempDir("mobileuse-fs-stderr-evict-");
    const sdkDir = createFakeFlutterSdk(join(dir, "sdk"), {
      dartVersion: "3.13.5",
      kernelFormat: 127,
    });
    const runtimePath = join(sdkDir, "bin", "cache", "dart-sdk", "bin", "dartaotruntime");
    const script = `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = [];
let idx = 0;
let waiting = null;
let seq = 0;
function nextLine() {
  if (idx < lines.length) return Promise.resolve(lines[idx++]);
  return new Promise((r) => { waiting = r; });
}
rl.on('line', (line) => {
  if (waiting) { const w = waiting; waiting = null; w(line); }
  else lines.push(line);
});
(async () => {
  while (true) {
    const cmd = await nextLine();
    if (cmd === 'quit') process.exit(0);
    if (cmd === 'accept') continue;
    if (cmd.startsWith('compile ')) {
      const k = 'init-key';
      process.stdout.write('result ' + k + '\\n' + k + '\\n' + k + ' /tmp/init.dill 0\\n');
      continue;
    }
    if (cmd.startsWith('compile-expression ')) {
      const inputKey = cmd.slice('compile-expression '.length);
      const outKey = 'out-' + (++seq);
      const expr = await nextLine();
      for (let section = 0; section < 5; section++) {
        while ((await nextLine()) !== inputKey) {}
      }
      await nextLine();
      await nextLine();
      await nextLine();
      await nextLine();
      if (expr.includes('FAIL_WITH_STDERR')) {
        process.stderr.write('STALE_STDERR_MARKER\\n');
        setTimeout(() => {
          process.stdout.write('result ' + outKey + '\\n' + outKey + ' 1\\n');
        }, 20);
        continue;
      }
      if (expr.includes('FAIL_SILENT')) {
        process.stdout.write('result ' + outKey + '\\n' + outKey + ' 1\\n');
        continue;
      }
      if (expr.includes('HANG_FOREVER')) {
        // Deliberately do not reply; evict()/stop() must wake the caller immediately.
        await new Promise(() => {});
      }
    }
  }
})();
`;
    writeFileSync(runtimePath, script);
    chmodSync(runtimePath, 0o755);

    const kernelBlobPath = join(dir, "kernel_blob.bin");
    const pkgConfigPath = join(dir, "package_config.json");
    writeFileSync(kernelBlobPath, Buffer.from("kernel"));
    writeFileSync(pkgConfigPath, JSON.stringify({ configVersion: 2, packages: [] }));
    const sdkInfo = discoverFlutterSdk(
      { vmVersion: "3.13.5 (stable)", kernelFormat: 127 },
      { env: { MOBILEUSE_FLUTTER_ROOT: sdkDir, PATH: "" }, homeDir: dir },
    );

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const { proc } = pool.acquire(sdkInfo, { kernelBlobPath, packageConfigPath: pkgConfigPath });
    await proc.ensureInitialized("package:demo/main.dart", new AbortController().signal);

    await expect(
      proc.compileExpression(
        { expression: "FAIL_WITH_STDERR", libraryUri: "package:demo/main.dart" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      message: expect.stringContaining("STALE_STDERR_MARKER"),
    });

    let secondErr: unknown;
    try {
      await proc.compileExpression(
        { expression: "FAIL_SILENT", libraryUri: "package:demo/main.dart" },
        new AbortController().signal,
      );
    } catch (err) {
      secondErr = err;
    }
    expect(secondErr).toBeInstanceOf(RpcProtocolError);
    expect((secondErr as RpcProtocolError).code).toBe("COMPILE_ERROR");
    expect((secondErr as RpcProtocolError).message).not.toContain("STALE_STDERR_MARKER");

    const startedAt = Date.now();
    const hanging = proc.compileExpression(
      { expression: "HANG_FOREVER", libraryUri: "package:demo/main.dart" },
      AbortSignal.timeout(10_000),
    );
    setTimeout(() => pool.dispose(), 40);
    await expect(hanging).rejects.toMatchObject({ code: "INTERNAL" });
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(proc.isAlive()).toBe(false);
  });

  it("skips getVM in DDS mode and skips primary.class.id lookup when --library is explicitly provided", async () => {
    const dir = makeTempDir("mobileuse-dds-skip-rtts-");
    const pendingPins = new Map<string, FakePinEntry>([
      [
        "pin_lib",
        {
          self: {
            id: "objects/btn",
            classId: "classes/custom/btn",
            libraryUri: "package:demo_app/button.dart",
          },
        },
      ],
    ]);
    const vmServer = await startLocalVmServiceServer({
      vmVersion: "3.13.5 (stable)",
      pendingPins,
      libraries: [
        { id: "libraries/explicit", uri: "package:demo_app/explicit.dart" },
        { id: "libraries/button", uri: "package:demo_app/button.dart" },
      ],
      initialServices: [{ service: "compileExpression", alias: "Flutter Tools" }],
      onEvaluate: async (params) => ({
        type: "@Instance",
        kind: "String",
        valueAsString: JSON.stringify({ value: String(params.targetId), handles: [] }),
      }),
    });

    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          return {
            vmServiceUri: `ws://127.0.0.1:${vmServer.port}/tok=/ws`,
            isolateId: "isolates/1",
            pinId: "pin_lib",
          };
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    const pool = new FrontendServerPool(60_000);
    onTestFinished(() => pool.dispose());

    const result = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: "obj_11111111111111111111111111111111",
        runtime: "flutter",
        library: "explicit.dart",
        code: "self",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      {
        flutter: {
          cacheDir: join(dir, "cache"),
          frontendPool: pool,
          openAndroidTcpForward: async (_dev: string, port: number) => ({
            host: "127.0.0.1",
            port,
            close: async () => {},
          }),
          env: { PATH: "" },
          homeDir: dir,
        },
      },
    );

    expect(result).toEqual({
      target: "obj_11111111111111111111111111111111",
      thread: "main",
      value: "libraries/explicit",
    });
    expect(vmServer.getStats().getVmCalls).toBe(0);
    expect(vmServer.getStats().requestedObjectIds).not.toContain("classes/custom/btn");
  });

  it("fails immediately without sending RUNTIME_FLUTTER_RESOLVE when Flutter eval host is unconfigured", async () => {
    let resolveCalls = 0;
    const harness = setupEvalHarness({
      platform: "android",
      hasFlutterModule: true,
      onRequest: (method): JsonValue => {
        if (method === SdkMethod.RUNTIME_FLUTTER_RESOLVE) {
          resolveCalls += 1;
        }
        throw new Error(`Unexpected SDK method: ${method}`);
      },
    });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "INTERNAL",
      message: "Flutter eval host is not configured",
      data: { execution: "not_started" },
    });
    expect(resolveCalls).toBe(0);
  });
});
