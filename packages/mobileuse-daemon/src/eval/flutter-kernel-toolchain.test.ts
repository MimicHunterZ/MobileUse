import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { describe, expect, it, onTestFinished } from "vitest";
import { buildKernelComponent } from "../../test/flutter-kernel.ts";
import { readKernelHeader, synthesizePackageConfig } from "./flutter-kernel.ts";
import { discoverFlutterSdk, parseVmDartVersion } from "./flutter-toolchain.ts";

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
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

describe("flutter-kernel readKernelHeader and synthesizePackageConfig", () => {
  it("returns only formatVersion for valid kernel headers and rejects bad magic, truncated, or missing files", () => {
    const dir = makeTempDir("mobileuse-kernel-hdr-");
    const validPath = join(dir, "valid.dill");
    writeFileSync(
      validPath,
      buildKernelComponent({
        formatVersion: 129,
        languageMajor: 3,
        languageMinor: 11,
        sources: [],
      }),
    );

    const header = readKernelHeader(validPath);
    expect(header).toEqual({ formatVersion: 129 });
    expect(Object.keys(header)).toEqual(["formatVersion"]);

    const badMagicPath = join(dir, "bad-magic.dill");
    const badMagic = Buffer.alloc(8);
    badMagic.writeUInt32BE(0xdeadbeef, 0);
    badMagic.writeUInt32BE(129, 4);
    writeFileSync(badMagicPath, badMagic);
    expect(() => readKernelHeader(badMagicPath)).toThrow(RpcProtocolError);

    const truncatedPath = join(dir, "truncated.dill");
    writeFileSync(truncatedPath, Buffer.from([0x90, 0xab, 0xcd, 0xef]));
    expect(() => readKernelHeader(truncatedPath)).toThrow(RpcProtocolError);

    expect(() => readKernelHeader(join(dir, "does-not-exist.dill"))).toThrow(RpcProtocolError);
  });

  it("matches exact directory suffixes with multi-byte source indices and colliding basenames", () => {
    const dir = makeTempDir("mobileuse-kernel-index-");
    const blobPath = join(dir, "kernel_blob.bin");
    const outPath = join(dir, "package_config.json");

    const sources = Array.from({ length: 200 }, (_, i) => ({
      fileUri: `file:///workspace/noise/pkg_${i}/lib/shared.dart`,
      importUri: `dart:noise${i}`,
    }));
    sources.push(
      {
        fileUri: "file:///workspace/alpha/lib/shared.dart",
        importUri: "package:alpha/shared.dart",
      },
      {
        fileUri: "file:///workspace/alpha/lib/features/auth/index.dart",
        importUri: "package:alpha/features/auth/index.dart",
      },
      {
        fileUri: "file:///workspace/beta/src/features/billing/index.dart",
        importUri: "package:beta/features/billing/index.dart",
      },
      {
        fileUri: "file:///workspace/orphan/src/other.dart",
        importUri: "package:orphan/missing.dart",
      },
    );
    writeFileSync(
      blobPath,
      buildKernelComponent({ formatVersion: 127, languageMajor: 3, languageMinor: 9, sources }),
    );

    const result = synthesizePackageConfig(blobPath, outPath);
    expect(result.packageCount).toBe(2);

    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as {
      configVersion: number;
      packages: Array<{
        name: string;
        rootUri: string;
        packageUri: string;
        languageVersion: string;
      }>;
    };
    expect(parsed.configVersion).toBe(2);
    expect(parsed.packages).toEqual([
      {
        name: "alpha",
        rootUri: "file:///workspace/alpha",
        packageUri: "lib/",
        languageVersion: "3.9",
      },
      {
        name: "beta",
        rootUri: "file:///workspace/beta/src/",
        packageUri: "",
        languageVersion: "3.9",
      },
    ]);
  });

  it("joins each library's language version to its source index across packages and parts", () => {
    const dir = makeTempDir("mobileuse-kernel-versions-");
    const blob = join(dir, "kernel_blob.bin");
    const out = join(dir, "package_config.json");
    const component = buildKernelComponent({
      formatVersion: 141,
      languageMajor: 3,
      languageMinor: 13,
      sources: [
        { fileUri: "file:///src/b/lib/part.dart", importUri: "package:b/b.dart" },
        { fileUri: "file:///src/b/lib/b.dart", importUri: "package:b/b.dart" },
        { fileUri: "file:///src/a/lib/a.dart", importUri: "package:a/a.dart" },
      ],
      libraries: [
        { source: 2, minor: 13 },
        { source: 1, minor: 10 },
      ],
    });
    writeFileSync(blob, component);
    synthesizePackageConfig(blob, out);
    expect(JSON.parse(readFileSync(out, "utf8")).packages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "a", languageVersion: "3.13" }),
        expect.objectContaining({ name: "b", languageVersion: "3.10" }),
      ]),
    );
    // Corrupt the second library's source index, then truncate its U30 at the source table.
    for (const invalid of [3, 0x80]) {
      component[component.readUInt32BE(component.length - 12) - 1] = invalid;
      writeFileSync(blob, component);
      expect(() => synthesizePackageConfig(blob, out)).toThrow(RpcProtocolError);
    }
  });

  it("rejects malformed component indices before writing a partial package config", () => {
    const dir = makeTempDir("mobileuse-kernel-index-");
    const blob = join(dir, "kernel_blob.bin");
    const out = join(dir, "package_config.json");
    const valid = buildKernelComponent({
      formatVersion: 125,
      languageMajor: 3,
      languageMinor: 9,
      sources: [{ fileUri: "file:///src/demo/lib/main.dart", importUri: "package:demo/main.dart" }],
    });
    writeFileSync(out, "unchanged");
    writeFileSync(blob, Buffer.alloc(0));
    expect(() => synthesizePackageConfig(blob, out)).toThrow(RpcProtocolError);
    // Offsets from the component end: library count, first library, source and constant tables.
    for (const [back, value] of [
      [8, 0xffffffff],
      [8, 0],
      [16, 1],
      [52, 0],
      [48, valid.length],
    ] as const) {
      const corrupt = Buffer.from(valid);
      corrupt.writeUInt32BE(value, corrupt.length - back);
      writeFileSync(blob, Buffer.concat([valid, corrupt]));
      expect(() => synthesizePackageConfig(blob, out)).toThrow(RpcProtocolError);
      expect(readFileSync(out, "utf8")).toBe("unchanged");
    }
  });

  it("keeps offsets local to each component and takes the first package definition", () => {
    const dir = makeTempDir("mobileuse-kernel-components-");
    const blob = join(dir, "kernel_blob.bin");
    const out = join(dir, "package_config.json");
    function component(name: string, minor: number) {
      return buildKernelComponent({
        formatVersion: 129,
        languageMajor: 3,
        languageMinor: minor,
        sources: ["shared", name].map((pkg) => ({
          importUri: `package:${pkg}/登录.dart`,
          fileUri: `file:///${name}/${pkg}/lib/登录.dart`,
        })),
      });
    }
    const first = component("alpha", 9);
    const second = component("beta", 13);
    writeFileSync(blob, Buffer.concat([first, second]));
    synthesizePackageConfig(blob, out);
    const before = readFileSync(out, "utf8");
    expect(JSON.parse(before).packages).toEqual([
      {
        name: "shared",
        rootUri: "file:///alpha/shared",
        packageUri: "lib/",
        languageVersion: "3.9",
      },
      { name: "alpha", rootUri: "file:///alpha/alpha", packageUri: "lib/", languageVersion: "3.9" },
      { name: "beta", rootUri: "file:///beta/beta", packageUri: "lib/", languageVersion: "3.13" },
    ]);

    // A library offset valid in the file must still fit in the second component.
    second.writeUInt32BE(first.length + 8, second.length - 20);
    writeFileSync(blob, Buffer.concat([first, second]));
    expect(() => synthesizePackageConfig(blob, out)).toThrow("Invalid Dart Kernel library offset");
    expect(readFileSync(out, "utf8")).toBe(before);
  });

  it("maps federated plugins with colliding relative subpaths to distinct rootUris via SourceTable", () => {
    const dir = makeTempDir("mobileuse-kernel-federated-");

    // SourceTable layout (including a part file whose importUri points to the parent library)
    const sourceTableBlob = join(dir, "source_table_kernel_blob.bin");
    const sourceTableOut = join(dir, "source_table_package_config.json");
    writeFileSync(
      sourceTableBlob,
      buildKernelComponent({
        formatVersion: 138,
        languageMajor: 3,
        languageMinor: 11,
        sources: [
          {
            fileUri:
              "file:///pub-cache/flutter_inappwebview-6.1.5/lib/src/types/web_view_settings.dart",
            importUri: "package:flutter_inappwebview/src/types/web_view_settings.dart",
          },
          {
            fileUri:
              "file:///pub-cache/flutter_inappwebview_platform_interface-1.3.0+1/lib/src/types/web_view_settings.part.dart",
            importUri:
              "package:flutter_inappwebview_platform_interface/src/types/web_view_settings.dart",
          },
          {
            fileUri:
              "file:///pub-cache/flutter_inappwebview_platform_interface-1.3.0+1/lib/src/types/web_view_settings.dart",
            importUri:
              "package:flutter_inappwebview_platform_interface/src/types/web_view_settings.dart",
          },
          {
            fileUri: "file:///pub-cache/url_launcher-6.3.2/lib/src/types/link_options.dart",
            importUri: "package:url_launcher/src/types/link_options.dart",
          },
          {
            fileUri:
              "file:///pub-cache/url_launcher_platform_interface-2.3.2/lib/src/types/link_options.dart",
            importUri: "package:url_launcher_platform_interface/src/types/link_options.dart",
          },
          {
            fileUri: "org-dartlang-sdk:///sdk/lib/core/core.dart",
            importUri: "dart:core",
          },
        ],
      }),
    );

    const exactResult = synthesizePackageConfig(sourceTableBlob, sourceTableOut);
    expect(exactResult.packageCount).toBe(4);
    const exactParsed = JSON.parse(readFileSync(sourceTableOut, "utf8")) as {
      packages: Array<{ name: string; rootUri: string; packageUri: string }>;
    };
    expect(exactParsed.packages).toEqual([
      {
        name: "flutter_inappwebview",
        rootUri: "file:///pub-cache/flutter_inappwebview-6.1.5",
        packageUri: "lib/",
        languageVersion: "3.11",
      },
      {
        name: "flutter_inappwebview_platform_interface",
        rootUri: "file:///pub-cache/flutter_inappwebview_platform_interface-1.3.0+1",
        packageUri: "lib/",
        languageVersion: "3.11",
      },
      {
        name: "url_launcher",
        rootUri: "file:///pub-cache/url_launcher-6.3.2",
        packageUri: "lib/",
        languageVersion: "3.11",
      },
      {
        name: "url_launcher_platform_interface",
        rootUri: "file:///pub-cache/url_launcher_platform_interface-2.3.2",
        packageUri: "lib/",
        languageVersion: "3.11",
      },
    ]);
  });
});

describe("flutter-toolchain semver parsing and multi-SDK priority", () => {
  it("parses stable, prerelease, and malformed Dart VM versions", () => {
    expect(parseVmDartVersion("3.13.5 (stable) (Mon Jan 1) on macos_arm64")).toBe("3.13.5");
    expect(parseVmDartVersion("  3.13.0-12.0.dev (dev) (Tue Jan 2) on macos_arm64  ")).toBe(
      "3.13.0-12.0.dev",
    );
    expect(parseVmDartVersion("3.14.0-0.1.beta (beta)")).toBe("3.14.0-0.1.beta");
    expect(parseVmDartVersion("3.15.0-edge.abc-123")).toBe("3.15.0-edge.abc-123");
    expect(parseVmDartVersion("")).toBeNull();
    expect(parseVmDartVersion("   ")).toBeNull();
    expect(parseVmDartVersion("3.13")).toBeNull();
    expect(parseVmDartVersion("Dart 3.13.5")).toBeNull();
  });

  it("prioritizes exact > base > majorMinor within matching kernelFormat and rejects cross-minor same-format SDKs", () => {
    const dir = makeTempDir("mobileuse-sdk-priority-");
    const fvmCache = join(dir, "fvm");

    const wrongFormatExact = createFakeFlutterSdk(join(fvmCache, "versions", "1-wrong-fmt"), {
      dartVersion: "3.13.0-5.0.beta",
      kernelFormat: 126,
    });
    const sdkMinor = createFakeFlutterSdk(join(fvmCache, "versions", "2-minor"), {
      dartVersion: "3.13.8",
      kernelFormat: 127,
    });
    const sdkBase = createFakeFlutterSdk(join(fvmCache, "versions", "3-base"), {
      dartVersion: "3.13.0 (stable)",
      kernelFormat: 127,
    });
    const sdkExact = createFakeFlutterSdk(join(fvmCache, "versions", "4-exact"), {
      dartVersion: "3.13.0-5.0.beta (beta)",
      kernelFormat: 127,
    });
    const sdkOtherMinorSameFormat = createFakeFlutterSdk(join(dir, "other-minor-same-fmt"), {
      dartVersion: "3.12.9",
      kernelFormat: 127,
    });

    const exact = discoverFlutterSdk(
      { vmVersion: "3.13.0-5.0.beta (beta)", kernelFormat: 127 },
      {
        env: {
          MOBILEUSE_FLUTTER_ROOT: join(dir, "nonexistent-root"),
          FLUTTER_ROOT: wrongFormatExact,
          FVM_CACHE_PATH: fvmCache,
          PATH: "",
        },
        homeDir: dir,
      },
    );
    expect(exact.sdkDir).toBe(sdkExact);

    const base = discoverFlutterSdk(
      { vmVersion: "3.13.0-99.0.dev (dev)", kernelFormat: 127 },
      { env: { FVM_CACHE_PATH: fvmCache, PATH: "" }, homeDir: dir },
    );
    expect(base.sdkDir).toBe(sdkBase);

    const minor = discoverFlutterSdk(
      { vmVersion: "3.13.2 (stable)", kernelFormat: 127 },
      { env: { FVM_CACHE_PATH: fvmCache, PATH: "" }, homeDir: dir },
    );
    expect(minor.sdkDir).toBe(sdkMinor);

    expect(() =>
      discoverFlutterSdk(
        { vmVersion: "3.14.0 (stable)", kernelFormat: 127 },
        { env: { FLUTTER_ROOT: sdkOtherMinorSameFormat, PATH: "" }, homeDir: dir },
      ),
    ).toThrow(RpcProtocolError);
  });
});
