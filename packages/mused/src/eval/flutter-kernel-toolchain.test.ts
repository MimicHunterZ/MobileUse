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
import { readKernelHeader, synthesizePackageConfig } from "./flutter-kernel.ts";
import { discoverFlutterSdk, parseVmDartVersion } from "./flutter-toolchain.ts";

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function encodeU30(value: number): Buffer {
  if (value < 0x80) return Buffer.from([value]);
  if (value < 0x4000) return Buffer.from([(value >> 8) | 0x80, value & 0xff]);
  return Buffer.from([
    ((value >> 24) & 0x3f) | 0xc0,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ]);
}

function buildKernelComponent(opts: {
  formatVersion: number;
  languageMajor: number;
  languageMinor: number;
  strings: string[];
}): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(0x90abcdef, 0);
  header.writeUInt32BE(opts.formatVersion, 4);

  const libStart = header.length;
  const libHeader = Buffer.concat([
    Buffer.from([0]),
    encodeU30(opts.languageMajor),
    encodeU30(opts.languageMinor),
  ]);
  const payload = Buffer.from(opts.strings.join("\0"), "latin1");
  const libEnd = libStart + libHeader.length + payload.length;

  const trailer = Buffer.alloc(16);
  trailer.writeUInt32BE(libStart, 0);
  trailer.writeUInt32BE(libEnd, 4);
  trailer.writeUInt32BE(1, 8);
  trailer.writeUInt32BE(libEnd + trailer.length, 12);

  return Buffer.concat([header, libHeader, payload, trailer]);
}

function encodeUtf8String(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([encodeU30(bytes.length), bytes]);
}

function buildKernelComponentWithSourceTable(opts: {
  formatVersion: number;
  languageMajor: number;
  languageMinor: number;
  sources: Array<{ fileUri: string; importUri: string }>;
}): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(0x90abcdef, 0);
  header.writeUInt32BE(opts.formatVersion, 4);

  const libStart = header.length;
  const libBody = Buffer.concat([
    Buffer.from([0]),
    encodeU30(opts.languageMajor),
    encodeU30(opts.languageMinor),
  ]);
  const srcTableRel = libStart + libBody.length;

  const entryBuffers: Buffer[] = [];
  const entryOffsets: number[] = [];
  let cursor = srcTableRel + 4;
  for (const src of opts.sources) {
    entryOffsets.push(cursor);
    const entry = Buffer.concat([
      encodeUtf8String(src.fileUri),
      encodeU30(0),
      encodeU30(0),
      encodeUtf8String(src.importUri),
      encodeU30(0),
    ]);
    entryBuffers.push(entry);
    cursor += entry.length;
  }

  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32BE(opts.sources.length, 0);
  const indexBuf = Buffer.alloc(opts.sources.length * 4);
  for (const [i, off] of entryOffsets.entries()) {
    indexBuf.writeUInt32BE(off, i * 4);
  }
  const sourceTable = Buffer.concat([countBuf, ...entryBuffers, indexBuf]);
  const constTableRel = srcTableRel + sourceTable.length;

  const componentIndex = Buffer.alloc(36 + 16);
  componentIndex.writeUInt32BE(srcTableRel, 0);
  componentIndex.writeUInt32BE(constTableRel, 4);
  componentIndex.writeUInt32BE(constTableRel, 8);
  componentIndex.writeUInt32BE(constTableRel, 12);
  componentIndex.writeUInt32BE(constTableRel, 16);
  componentIndex.writeUInt32BE(constTableRel, 20);
  componentIndex.writeUInt32BE(constTableRel, 24);
  componentIndex.writeUInt32BE(constTableRel, 28);
  componentIndex.writeUInt32BE(0, 32);
  componentIndex.writeUInt32BE(libStart, 36);
  componentIndex.writeUInt32BE(srcTableRel, 40);
  componentIndex.writeUInt32BE(1, 44);
  componentIndex.writeUInt32BE(constTableRel + componentIndex.length, 48);

  return Buffer.concat([header, libBody, sourceTable, componentIndex]);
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
    const dir = makeTempDir("muse-kernel-hdr-");
    const validPath = join(dir, "valid.dill");
    writeFileSync(
      validPath,
      buildKernelComponent({
        formatVersion: 129,
        languageMajor: 3,
        languageMinor: 11,
        strings: [],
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

  it("matches exact directory suffixes via basename index across many fileUris with colliding basenames", () => {
    const dir = makeTempDir("muse-kernel-index-");
    const blobPath = join(dir, "kernel_blob.bin");
    const outPath = join(dir, "package_config.json");

    const strings: string[] = [];
    for (let i = 0; i < 200; i++) {
      strings.push(`file:///workspace/noise/pkg_${i}/lib/shared.dart`);
      strings.push(`file:///workspace/noise/pkg_${i}/lib/nested/index.dart`);
    }
    strings.push(
      "file:///workspace/alpha/lib/shared.dart",
      "file:///workspace/alpha/lib/features/auth/index.dart",
      "package:alpha/shared.dart",
      "package:alpha/features/auth/index.dart",
      "file:///workspace/beta/src/features/billing/index.dart",
      "package:beta/features/billing/index.dart",
      "package:orphan/missing.dart",
    );

    writeFileSync(
      blobPath,
      buildKernelComponent({
        formatVersion: 127,
        languageMajor: 3,
        languageMinor: 9,
        strings,
      }),
    );

    const result = synthesizePackageConfig(blobPath, outPath, "3.0");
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

  it("maps federated plugins with colliding relative subpaths to distinct rootUris via SourceTable and fallback", () => {
    const dir = makeTempDir("muse-kernel-federated-");

    // 1. Real SourceTable layout (including a part file whose importUri points to the parent library)
    const sourceTableBlob = join(dir, "source_table_kernel_blob.bin");
    const sourceTableOut = join(dir, "source_table_package_config.json");
    writeFileSync(
      sourceTableBlob,
      buildKernelComponentWithSourceTable({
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

    const exactResult = synthesizePackageConfig(sourceTableBlob, sourceTableOut, "3.0");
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

    // 2. Fallback path without SourceTable: main plugin fileUri appears first with identical longest subpath
    const fallbackBlob = join(dir, "fallback_kernel_blob.bin");
    const fallbackOut = join(dir, "fallback_package_config.json");
    writeFileSync(
      fallbackBlob,
      buildKernelComponent({
        formatVersion: 138,
        languageMajor: 3,
        languageMinor: 11,
        strings: [
          "file:///pub-cache/url_launcher-6.3.2/lib/src/types/very_long_shared_subpath.dart",
          "file:///pub-cache/url_launcher-6.3.2/lib/url_launcher.dart",
          "file:///pub-cache/url_launcher_platform_interface-2.3.2/lib/src/types/very_long_shared_subpath.dart",
          "file:///pub-cache/url_launcher_platform_interface-2.3.2/lib/url_launcher_platform_interface.dart",
          "package:url_launcher/src/types/very_long_shared_subpath.dart",
          "package:url_launcher/url_launcher.dart",
          "package:url_launcher_platform_interface/src/types/very_long_shared_subpath.dart",
          "package:url_launcher_platform_interface/url_launcher_platform_interface.dart",
        ],
      }),
    );

    const fallbackResult = synthesizePackageConfig(fallbackBlob, fallbackOut, "3.0");
    expect(fallbackResult.packageCount).toBe(2);
    const fallbackParsed = JSON.parse(readFileSync(fallbackOut, "utf8")) as {
      packages: Array<{ name: string; rootUri: string; packageUri: string }>;
    };
    expect(fallbackParsed.packages).toEqual([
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
    const dir = makeTempDir("muse-sdk-priority-");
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
          MUSE_FLUTTER_ROOT: join(dir, "nonexistent-root"),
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
