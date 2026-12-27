import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AdbExecutor } from "../discovery/adb-backend.ts";

const execFileAsync = promisify(execFile);

const KERNEL_MAGIC = 0x90abcdef;
const KERNEL_BLOB_APK_ENTRY = "assets/flutter_assets/kernel_blob.bin";
const KERNEL_BLOB_IOS_RELATIVE = join(
  "Frameworks",
  "App.framework",
  "flutter_assets",
  "kernel_blob.bin",
);

export interface KernelHeader {
  readonly formatVersion: number;
}

export interface SynthesizedPackageConfig {
  path: string;
  packageCount: number;
}

export interface CachedKernelArtifact {
  kernelBlobPath: string;
  packageConfigPath: string;
  fingerprint: string;
  formatVersion: number;
}

export type IosAppContainerResolver = (
  udid: string,
  bundleId: string,
  signal?: AbortSignal,
) => Promise<string>;

export function readKernelHeader(filePath: string): KernelHeader {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch (error) {
    throw new RpcProtocolError("INTERNAL", `Cannot read kernel binary ${filePath}: ${error}`);
  }
  try {
    const header = Buffer.alloc(8);
    const bytesRead = readSync(fd, header, 0, 8, 0);
    if (bytesRead < 8) {
      throw new RpcProtocolError("INTERNAL", `Truncated Dart kernel binary: ${filePath}`);
    }
    const magic = header.readUInt32BE(0);
    if (magic !== KERNEL_MAGIC) {
      throw new RpcProtocolError(
        "INTERNAL",
        `Invalid Dart kernel magic 0x${magic.toString(16)} in ${filePath}`,
      );
    }
    return { formatVersion: header.readUInt32BE(4) };
  } finally {
    closeSync(fd);
  }
}

function readU30(buf: Buffer, pos: number, limit: number): [number, number] {
  if (pos >= limit) throw new RpcProtocolError("INTERNAL", "Missing Dart Kernel U30");
  const first = buf.readUInt8(pos);
  if (first < 0x80) return [first, pos + 1];
  const size = first < 0xc0 ? 2 : 4;
  if (pos + size > limit) throw new RpcProtocolError("INTERNAL", "Truncated Dart Kernel U30");
  return [
    size === 2 ? buf.readUInt16BE(pos) & 0x3fff : buf.readUInt32BE(pos) & 0x3fffffff,
    pos + size,
  ];
}

function splitKernelComponents(raw: Buffer): Array<[number, number]> {
  if (!raw.length) throw new RpcProtocolError("INTERNAL", "Empty Dart kernel blob");
  const components: Array<[number, number]> = [];
  let pos = raw.length;
  while (pos > 0) {
    if (pos < 12) {
      throw new RpcProtocolError("INTERNAL", "Truncated Dart kernel component trailer");
    }
    const size = raw.readUInt32BE(pos - 4);
    if (size < 12 || size > pos) {
      throw new RpcProtocolError(
        "INTERNAL",
        `Invalid Dart kernel component size ${size} at offset ${pos}`,
      );
    }
    const start = pos - size;
    if (raw.readUInt32BE(start) !== KERNEL_MAGIC) {
      throw new RpcProtocolError(
        "INTERNAL",
        `Invalid Dart kernel component magic at offset ${start}`,
      );
    }
    components.push([start, pos]);
    pos = start;
  }
  components.reverse();
  return components;
}

interface PackageConfigEntry {
  name: string;
  rootUri: string;
  packageUri: string;
  languageVersion: string;
}

function* componentPackages(
  raw: Buffer,
  start: number,
  componentEnd: number,
): Generator<PackageConfigEntry> {
  const libCount = raw.readUInt32BE(componentEnd - 8);
  const libOffsStart = componentEnd - 8 - (libCount + 1) * 4;
  const indexFixedBytes = 36;
  if (libOffsStart < start + 8 + indexFixedBytes) {
    throw new RpcProtocolError("INTERNAL", "Truncated Dart Kernel component index");
  }

  const srcTableRel = raw.readUInt32BE(libOffsStart - indexFixedBytes);
  const constTableRel = raw.readUInt32BE(libOffsStart - indexFixedBytes + 4);
  const lastLibEnd = raw.readUInt32BE(libOffsStart + libCount * 4);
  const indexStartRel = libOffsStart - indexFixedBytes - start;

  if (
    srcTableRel < 8 ||
    srcTableRel !== lastLibEnd ||
    srcTableRel + 4 > constTableRel ||
    constTableRel > indexStartRel
  ) {
    throw new RpcProtocolError("INTERNAL", "Invalid Dart Kernel source table");
  }

  const srcTableAbs = start + srcTableRel;
  const constTableAbs = start + constTableRel;
  const count = raw.readUInt32BE(srcTableAbs);
  const sourceIndexAbs = constTableAbs - count * 4;
  if (
    (count === 0 && (libCount !== 0 || sourceIndexAbs !== srcTableAbs + 4)) ||
    sourceIndexAbs < srcTableAbs + 4 ||
    (count > 0 && raw.readUInt32BE(sourceIndexAbs) !== srcTableRel + 4)
  ) {
    throw new RpcProtocolError("INTERNAL", "Invalid Dart Kernel source index");
  }

  // Library.fileUri indexes UriSource, which also contains parts and non-package sources.
  // A single component can contain libraries from packages with different Dart versions.
  for (let i = 0; i < libCount; i++) {
    const offset = start + raw.readUInt32BE(libOffsStart + i * 4);
    const end = start + raw.readUInt32BE(libOffsStart + (i + 1) * 4);
    if (offset < start + 8 || end > srcTableAbs || offset >= end) {
      throw new RpcProtocolError("INTERNAL", "Invalid Dart Kernel library offset");
    }
    const [major, minorPos] = readU30(raw, offset + 1, end); // Skip flags.
    const [minor, canonicalNamePos] = readU30(raw, minorPos, end);
    const [, namePos] = readU30(raw, canonicalNamePos, end);
    const [, fileUriPos] = readU30(raw, namePos, end);
    const [source] = readU30(raw, fileUriPos, end);
    if (source >= count)
      throw new RpcProtocolError("INTERNAL", "Invalid Dart Kernel fileUri index");

    const index = sourceIndexAbs + source * 4;
    const pos = start + raw.readUInt32BE(index);
    const limit = source + 1 === count ? sourceIndexAbs : start + raw.readUInt32BE(index + 4);
    if (pos < srcTableAbs + 4 || pos >= limit || limit > sourceIndexAbs) {
      throw new RpcProtocolError("INTERNAL", "Invalid Dart Kernel source offset");
    }
    const [uriLen, uriPos] = readU30(raw, pos, limit);
    const [srcLen, srcPos] = readU30(raw, uriPos + uriLen, limit);
    const [lineCount, linesPos] = readU30(raw, srcPos + srcLen, limit);
    let cursor = linesPos;
    for (let j = 0; j < lineCount; j++) [, cursor] = readU30(raw, cursor, limit);
    const [importLen, importPos] = readU30(raw, cursor, limit);
    if (importPos + importLen > limit)
      throw new RpcProtocolError("INTERNAL", "Invalid Dart Kernel import URI");
    const importUri = raw.toString("utf8", importPos, importPos + importLen);
    if (!importUri.startsWith("package:")) continue;
    const rest = importUri.slice("package:".length);
    const slash = rest.indexOf("/");
    if (slash <= 0 || slash === rest.length - 1) continue;
    const fileUri = raw.toString("utf8", uriPos, uriPos + uriLen);
    const subpath = rest.slice(slash + 1);
    if (!fileUri.startsWith("file:///") || !fileUri.endsWith(`/${subpath}`)) continue;
    const prefix = fileUri.slice(0, -subpath.length);
    const hasLib = prefix.endsWith("/lib/");
    yield {
      name: rest.slice(0, slash),
      rootUri: hasLib ? prefix.slice(0, -"/lib/".length) : prefix,
      packageUri: hasLib ? "lib/" : "",
      languageVersion: `${major}.${minor}`,
    };
  }
}

export function synthesizePackageConfig(
  kernelBlobPath: string,
  outPath: string,
): SynthesizedPackageConfig {
  const raw = readFileSync(kernelBlobPath);
  const pkgInfo = new Map<string, PackageConfigEntry>();

  for (const [start, end] of splitKernelComponents(raw)) {
    for (const entry of componentPackages(raw, start, end)) {
      if (!pkgInfo.has(entry.name)) pkgInfo.set(entry.name, entry);
    }
  }

  const packages = [...pkgInfo.values()];
  writeFileSync(outPath, JSON.stringify({ configVersion: 2, packages }, null, 2));
  return { path: outPath, packageCount: packages.length };
}

interface KernelRequest {
  deviceId: string;
  appId: string;
  cacheRoot: string;
  signal: AbortSignal;
}

interface KernelEntry {
  dir: string;
  fingerprint: string;
}

function kernelEntry(
  platform: "android" | "ios",
  { deviceId, appId, cacheRoot }: KernelRequest,
  identity: string,
): KernelEntry {
  const scope = createHash("sha256")
    .update(JSON.stringify([platform, deviceId, appId]))
    .digest("hex");
  // Invalidate synthesized package_config.json when the extraction algorithm changes.
  const fingerprint = createHash("sha256")
    .update("package-config-v2\0")
    .update(identity)
    .digest("hex")
    .slice(0, 24);
  return { dir: join(cacheRoot, scope, fingerprint), fingerprint };
}

export function pruneKernelCache(
  current: CachedKernelArtifact,
  retireIdle: (packageConfigPath: string) => boolean,
): void {
  const scopeDir = dirname(dirname(current.packageConfigPath));
  for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !/^[0-9a-f]{24}$/.test(entry.name) ||
      entry.name === current.fingerprint
    )
      continue;
    const dir = join(scopeDir, entry.name);
    const config = join(dir, "package_config.json");
    if (!retireIdle(config)) continue;
    try {
      rmSync(config, { force: true });
      rmSync(join(dir, "kernel_blob.bin"), { force: true });
      rmdirSync(dir);
    } catch {
      // Keep unrelated files and retry stale cache cleanup on the next lookup.
    }
  }
}

function fileSize(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function finalizeCachedArtifact(
  { dir, fingerprint }: KernelEntry,
  kernelBlobPath: string,
  extractedPath: string | undefined,
): CachedKernelArtifact {
  const { formatVersion } = readKernelHeader(extractedPath ?? kernelBlobPath);
  if (extractedPath) renameSync(extractedPath, kernelBlobPath);

  const packageConfigPath = join(dir, "package_config.json");
  if (!fileSize(packageConfigPath)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpOut = `${packageConfigPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      synthesizePackageConfig(kernelBlobPath, tmpOut);
      renameSync(tmpOut, packageConfigPath);
    } finally {
      rmSync(tmpOut, { force: true });
    }
  }
  return { kernelBlobPath, packageConfigPath, fingerprint, formatVersion };
}

export async function unzipKernelBlob(
  apk: string,
  workDir: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    await execFileAsync("unzip", ["-o", "-j", apk, KERNEL_BLOB_APK_ENTRY, "-d", workDir], {
      timeout: timeoutMs,
      signal,
    });
  } catch (error) {
    signal.throwIfAborted();
    // Info-ZIP exits with 11 if this split contains no matching entry.
    if (error instanceof Error && "code" in error && error.code === 11) return undefined;
    throw new RpcProtocolError("INTERNAL", `Cannot extract ${KERNEL_BLOB_APK_ENTRY}: ${error}`);
  }
  const path = join(workDir, "kernel_blob.bin");
  if (!fileSize(path))
    throw new RpcProtocolError("INTERNAL", `Empty ${KERNEL_BLOB_APK_ENTRY} in ${apk}`);
  return path;
}

export async function extractAndroidKernelBlob(
  options: KernelRequest & { adb: AdbExecutor; timeoutMs: number },
): Promise<CachedKernelArtifact> {
  const { adb, deviceId, appId, timeoutMs, signal } = options;
  // adb shell passes the arguments to a remote shell even when spawned without a local shell.
  if (!/^[A-Za-z0-9_.]+$/.test(appId))
    throw new RpcProtocolError("INVALID_ARGS", "Invalid Android package name");
  const { stdout: pmOut } = await adb(
    ["-s", deviceId, "shell", "pm", "path", appId],
    timeoutMs,
    signal,
  );
  const apkPaths = pmOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("package:"))
    .map((line) => line.slice("package:".length).trim())
    .filter(Boolean);
  if (apkPaths.length === 0) {
    throw new RpcProtocolError("NOT_FOUND", `Cannot locate installed APK for ${appId}`);
  }

  const apks: { path: string; bytes: number }[] = [];
  const statLines: string[] = [];
  for (const apkPath of apkPaths) {
    signal.throwIfAborted();
    if (!/^\/[A-Za-z0-9_./+=~-]+\.apk$/.test(apkPath) || apkPath.split("/").includes("..")) {
      throw new RpcProtocolError("INTERNAL", "Unexpected APK path from Android package manager");
    }
    const stat = await adb(
      ["-s", deviceId, "shell", "stat", "-c", "%s:%Y", apkPath],
      timeoutMs,
      signal,
    ).catch((cause) => {
      signal.throwIfAborted();
      throw new RpcProtocolError("INTERNAL", `Cannot stat installed APK ${apkPath}`, undefined, {
        cause,
      });
    });
    const statOut = stat.stdout.trim();
    const bytes = Number(/^(\d+):-?\d+$/.exec(statOut)?.[1]);
    if (!Number.isSafeInteger(bytes) || bytes <= 0) {
      throw new RpcProtocolError("INTERNAL", `Invalid APK stat output for ${apkPath}`);
    }
    apks.push({ path: apkPath, bytes });
    statLines.push(`${apkPath}|${statOut}`);
  }
  const entry = kernelEntry("android", options, statLines.join("\n"));
  const kernelBlobPath = join(entry.dir, "kernel_blob.bin");
  if (fileSize(kernelBlobPath) > 0) {
    return finalizeCachedArtifact(entry, kernelBlobPath, undefined);
  }

  mkdirSync(entry.dir, { recursive: true, mode: 0o700 });
  // Keep workDir inside the cache entry so renameSync stays on the same filesystem without EXDEV.
  const workDir = await mkdtemp(join(entry.dir, ".extract-"));
  try {
    for (const [i, apk] of apks.entries()) {
      signal.throwIfAborted();
      const localApk = join(workDir, `apk_${i}.apk`);
      // On Android 7, adbd's sync service can reject APKs readable by the shell user.
      await adb(["-s", deviceId, "shell", "-T", "cat", apk.path], timeoutMs, signal, {
        path: localApk,
        bytes: apk.bytes,
      });
      let extractedPath: string | undefined;
      try {
        extractedPath = await unzipKernelBlob(localApk, workDir, timeoutMs, signal);
      } finally {
        rmSync(localApk, { force: true });
      }
      if (extractedPath) return finalizeCachedArtifact(entry, kernelBlobPath, extractedPath);
    }
    throw new RpcProtocolError(
      "UNSUPPORTED",
      `Installed APK for ${appId} does not contain ${KERNEL_BLOB_APK_ENTRY} (Debug build required)`,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function resolveIosKernelBlob(
  options: KernelRequest & { getAppContainer: IosAppContainerResolver },
): Promise<CachedKernelArtifact> {
  const { getAppContainer, deviceId, appId, signal } = options;
  signal.throwIfAborted();
  let appContainer: string;
  try {
    appContainer = (await getAppContainer(deviceId, appId, signal)).trim();
  } catch (error) {
    signal.throwIfAborted();
    throw new RpcProtocolError(
      "NOT_FOUND",
      `Cannot locate installed iOS app container for ${appId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!appContainer) {
    throw new RpcProtocolError(
      "NOT_FOUND",
      `Cannot locate installed iOS app container for ${appId}`,
    );
  }

  const kernelBlobPath = join(appContainer, KERNEL_BLOB_IOS_RELATIVE);
  const st = statSync(kernelBlobPath, { throwIfNoEntry: false });
  if (!st) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      `Installed iOS app ${appId} does not contain ${KERNEL_BLOB_IOS_RELATIVE} (Debug build required)`,
    );
  }
  if (st.size <= 0) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      `Installed iOS app ${appId} has an empty ${KERNEL_BLOB_IOS_RELATIVE} (Debug build required)`,
    );
  }

  const entry = kernelEntry(
    "ios",
    options,
    `${kernelBlobPath}|${st.size}:${Math.trunc(st.mtimeMs)}`,
  );
  return finalizeCachedArtifact(entry, kernelBlobPath, undefined);
}
