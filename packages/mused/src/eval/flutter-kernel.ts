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

const execFileAsync = promisify(execFile);

const KERNEL_MAGIC = 0x90abcdef;
const DART_URI_CHARS = "[!#$%&()*+,\\-./0-9:;=?@A-Z[\\]^_`a-z{|}~]";
const FILE_DART_URI_RE = new RegExp(`file:///${DART_URI_CHARS}+?\\.dart`, "g");
const PKG_DART_URI_RE = new RegExp(`package:[a-zA-Z0-9_]+/${DART_URI_CHARS}+?\\.dart`, "g");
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

export type AdbExecutor = (
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<{ stdout: string; stderr: string }>;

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

function readU30(buf: Buffer, pos: number): [number, number] {
  if (pos >= buf.length) {
    throw new RpcProtocolError("INTERNAL", "Unexpected EOF while decoding Dart Kernel U30");
  }
  const b = buf.readUInt8(pos);
  if ((b & 0x80) === 0) return [b, pos + 1];
  if ((b & 0x40) === 0) {
    if (pos + 1 >= buf.length) {
      throw new RpcProtocolError("INTERNAL", "Truncated 2-byte Dart Kernel U30");
    }
    return [((b & 0x3f) << 8) | buf.readUInt8(pos + 1), pos + 2];
  }
  if (pos + 3 >= buf.length) {
    throw new RpcProtocolError("INTERNAL", "Truncated 4-byte Dart Kernel U30");
  }
  return [
    (((b & 0x3f) << 24) |
      (buf.readUInt8(pos + 1) << 16) |
      (buf.readUInt8(pos + 2) << 8) |
      buf.readUInt8(pos + 3)) >>>
      0,
    pos + 4,
  ];
}

function splitKernelComponents(raw: Buffer): Array<[number, number]> {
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

function readU30Checked(buf: Buffer, pos: number, limit: number): [number, number] {
  if (pos >= limit) return [0, -1];
  const b = buf.readUInt8(pos);
  if ((b & 0x80) === 0) return [b, pos + 1];
  if ((b & 0x40) === 0) {
    if (pos + 1 >= limit) return [0, -1];
    return [((b & 0x3f) << 8) | buf.readUInt8(pos + 1), pos + 2];
  }
  if (pos + 3 >= limit) return [0, -1];
  return [
    (((b & 0x3f) << 24) |
      (buf.readUInt8(pos + 1) << 16) |
      (buf.readUInt8(pos + 2) << 8) |
      buf.readUInt8(pos + 3)) >>>
      0,
    pos + 4,
  ];
}

interface PackageConfigEntry {
  name: string;
  rootUri: string;
  packageUri: string;
  languageVersion: string;
}

function parsePackageUri(importUri: string): { name: string; sub: string } | null {
  if (!importUri.startsWith("package:")) return null;
  const rest = importUri.slice("package:".length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash === rest.length - 1) return null;
  return { name: rest.slice(0, slash), sub: rest.slice(slash + 1) };
}

function prefixToRootUri(prefix: string): { rootUri: string; packageUri: string } {
  const hasLib = prefix.endsWith("/lib/");
  return {
    rootUri: hasLib ? prefix.slice(0, -"/lib/".length) : prefix,
    packageUri: hasLib ? "lib/" : "",
  };
}

function matchesSegmentName(segment: string, pkgName: string): boolean {
  return segment === pkgName || segment.startsWith(`${pkgName}-`);
}

function scoreRootDirMatch(rootUri: string, hasLib: boolean, pkgName: string): number {
  const trimmed = rootUri.endsWith("/") ? rootUri.slice(0, -1) : rootUri;
  const lastSlash = trimmed.lastIndexOf("/");
  if (lastSlash < 0) return 0;
  if (matchesSegmentName(trimmed.slice(lastSlash + 1), pkgName)) return 2;
  if (hasLib) return 0;
  const parentSlash = trimmed.lastIndexOf("/", lastSlash - 1);
  if (parentSlash < 0) return 0;
  return matchesSegmentName(trimmed.slice(parentSlash + 1, lastSlash), pkgName) ? 1 : 0;
}

// Parse Dart Kernel Component SourceTable for exact (importUri, fileUri) pairs.
// Returns null for minimal synthetic buffers or unrecognized ComponentIndex layouts.
function extractSourceTablePairs(
  raw: Buffer,
  start: number,
  libOffsStart: number,
  libCount: number,
): Array<{ importUri: string; fileUri: string }> | null {
  const indexFixedBytes = 36;
  if (libOffsStart < start + indexFixedBytes) return null;

  const srcTableRel = raw.readUInt32BE(libOffsStart - indexFixedBytes);
  const constTableRel = raw.readUInt32BE(libOffsStart - indexFixedBytes + 4);
  const lastLibEnd = raw.readUInt32BE(libOffsStart + libCount * 4);
  const indexStartRel = libOffsStart - indexFixedBytes - start;

  if (
    srcTableRel !== lastLibEnd ||
    srcTableRel + 4 > constTableRel ||
    constTableRel > indexStartRel
  ) {
    return null;
  }

  const srcTableAbs = start + srcTableRel;
  const constTableAbs = start + constTableRel;
  const count = raw.readUInt32BE(srcTableAbs);
  const sourceIndexAbs = constTableAbs - count * 4;
  if (sourceIndexAbs < srcTableAbs + 4) return null;

  if (count === 0) {
    return sourceIndexAbs === srcTableAbs + 4 ? [] : null;
  }
  if (raw.readUInt32BE(sourceIndexAbs) !== srcTableRel + 4) return null;

  const pairs: Array<{ importUri: string; fileUri: string }> = [];
  for (let i = 0; i < count; i++) {
    const entryRel = raw.readUInt32BE(sourceIndexAbs + i * 4);
    let pos = start + entryRel;
    if (pos < srcTableAbs + 4 || pos >= sourceIndexAbs) return null;

    const [uriLen, p1] = readU30Checked(raw, pos, sourceIndexAbs);
    if (p1 < 0 || p1 + uriLen > sourceIndexAbs) return null;
    const fileUri = raw.subarray(p1, p1 + uriLen).toString("utf8");
    pos = p1 + uriLen;

    const [srcLen, p2] = readU30Checked(raw, pos, sourceIndexAbs);
    if (p2 < 0 || p2 + srcLen > sourceIndexAbs) return null;
    pos = p2 + srcLen;

    const [lineCount, p3] = readU30Checked(raw, pos, sourceIndexAbs);
    if (p3 < 0) return null;
    pos = p3;
    for (let j = 0; j < lineCount; j++) {
      const [, next] = readU30Checked(raw, pos, sourceIndexAbs);
      if (next < 0) return null;
      pos = next;
    }

    const [importUriLen, p4] = readU30Checked(raw, pos, sourceIndexAbs);
    if (p4 < 0 || p4 + importUriLen > sourceIndexAbs) return null;
    const importUri = raw.subarray(p4, p4 + importUriLen).toString("utf8");

    if (importUri.startsWith("package:") && fileUri.startsWith("file:///")) {
      pairs.push({ importUri, fileUri });
    }
  }

  return pairs;
}

function collectPackagesFromRegexFallback(
  raw: Buffer,
  start: number,
  end: number,
  compLang: string,
  pkgInfo: Map<string, PackageConfigEntry>,
  usedRootUris: Set<string>,
): void {
  const sliceStr = raw.subarray(start, end).toString("latin1");
  const fileUrisByBase = new Map<string, string[]>();
  for (const fu of new Set(sliceStr.match(FILE_DART_URI_RE) ?? [])) {
    const base = fu.slice(fu.lastIndexOf("/") + 1);
    const list = fileUrisByBase.get(base);
    if (list) list.push(fu);
    else fileUrisByBase.set(base, [fu]);
  }
  const pkgUris = new Set(sliceStr.match(PKG_DART_URI_RE) ?? []);

  const byPkg = new Map<string, string[]>();
  for (const pu of pkgUris) {
    const parsed = parsePackageUri(pu);
    if (!parsed) continue;
    const list = byPkg.get(parsed.name);
    if (list) list.push(parsed.sub);
    else byPkg.set(parsed.name, [parsed.sub]);
  }

  for (const [name, subs] of byPkg.entries()) {
    if (pkgInfo.has(name)) continue;

    const candidates = new Map<
      string,
      {
        rootUri: string;
        packageUri: string;
        matchedCount: number;
        maxSubLen: number;
        dirScore: number;
      }
    >();

    for (const sub of subs) {
      const suffix = `/${sub}`;
      const matches = fileUrisByBase.get(sub.slice(sub.lastIndexOf("/") + 1));
      if (!matches) continue;
      for (const fu of matches) {
        if (!fu.endsWith(suffix)) continue;
        const prefix = fu.slice(0, fu.length - sub.length);
        const existing = candidates.get(prefix);
        if (existing) {
          existing.matchedCount += 1;
          if (sub.length > existing.maxSubLen) existing.maxSubLen = sub.length;
        } else {
          const { rootUri, packageUri } = prefixToRootUri(prefix);
          candidates.set(prefix, {
            rootUri,
            packageUri,
            matchedCount: 1,
            maxSubLen: sub.length,
            dirScore: scoreRootDirMatch(rootUri, packageUri === "lib/", name),
          });
        }
      }
    }

    let best: {
      rootUri: string;
      packageUri: string;
      matchedCount: number;
      maxSubLen: number;
      dirScore: number;
      unclaimed: number;
    } | null = null;

    for (const cand of candidates.values()) {
      const unclaimed = usedRootUris.has(cand.rootUri) ? 0 : 1;
      if (
        !best ||
        unclaimed > best.unclaimed ||
        (unclaimed === best.unclaimed &&
          (cand.matchedCount > best.matchedCount ||
            (cand.matchedCount === best.matchedCount &&
              (cand.dirScore > best.dirScore ||
                (cand.dirScore === best.dirScore && cand.maxSubLen > best.maxSubLen)))))
      ) {
        best = { ...cand, unclaimed };
      }
    }

    if (!best) continue;
    pkgInfo.set(name, {
      name,
      rootUri: best.rootUri,
      packageUri: best.packageUri,
      languageVersion: compLang,
    });
    usedRootUris.add(best.rootUri);
  }
}

export function synthesizePackageConfig(
  kernelBlobPath: string,
  outPath: string,
  fallbackMajorMinor: string,
): SynthesizedPackageConfig {
  const raw = readFileSync(kernelBlobPath);
  const components = splitKernelComponents(raw);

  const pkgInfo = new Map<string, PackageConfigEntry>();
  const usedRootUris = new Set<string>();

  for (const [start, end] of components) {
    const libCount = raw.readUInt32BE(end - 8);
    if (libCount === 0) continue;
    const libOffsStart = end - 8 - (libCount + 1) * 4;
    if (libOffsStart < start) continue;

    let compLang = fallbackMajorMinor;
    const l0 = start + raw.readUInt32BE(libOffsStart);
    if (l0 + 1 < end) {
      const [maj, p1] = readU30(raw, l0 + 1);
      const [min] = readU30(raw, p1);
      if (maj > 0 && maj < 100 && min < 100) {
        compLang = `${maj}.${min}`;
      }
    }

    const sourcePairs = extractSourceTablePairs(raw, start, libOffsStart, libCount);
    if (sourcePairs !== null) {
      for (const { importUri, fileUri } of sourcePairs) {
        const parsed = parsePackageUri(importUri);
        if (!parsed || pkgInfo.has(parsed.name)) continue;
        if (!fileUri.endsWith(`/${parsed.sub}`)) continue;
        const prefix = fileUri.slice(0, fileUri.length - parsed.sub.length);
        const { rootUri, packageUri } = prefixToRootUri(prefix);
        pkgInfo.set(parsed.name, {
          name: parsed.name,
          rootUri,
          packageUri,
          languageVersion: compLang,
        });
        usedRootUris.add(rootUri);
      }
      continue;
    }

    collectPackagesFromRegexFallback(raw, start, end, compLang, pkgInfo, usedRootUris);
  }

  const packages = [...pkgInfo.values()];
  writeFileSync(outPath, JSON.stringify({ configVersion: 2, packages }, null, 2));
  return { path: outPath, packageCount: packages.length };
}

function cacheScope(platform: "android" | "ios", deviceId: string, appId: string): string {
  return createHash("sha256")
    .update(JSON.stringify([platform, deviceId, appId]))
    .digest("hex");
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

function ensurePackageConfig(
  kernelBlobPath: string,
  packageConfigPath: string,
  fallbackMajorMinor: string,
): void {
  if (fileSize(packageConfigPath) > 0) return;
  const tmpOut = `${packageConfigPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    synthesizePackageConfig(kernelBlobPath, tmpOut, fallbackMajorMinor);
    renameSync(tmpOut, packageConfigPath);
  } finally {
    rmSync(tmpOut, { force: true });
  }
}

function finalizeCachedArtifact(
  kernelBlobPath: string,
  packageConfigPath: string,
  fingerprint: string,
  formatVersion: number,
  fallbackMajorMinor: string,
): CachedKernelArtifact {
  ensurePackageConfig(kernelBlobPath, packageConfigPath, fallbackMajorMinor);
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

export async function extractAndroidKernelBlob(options: {
  adb: AdbExecutor;
  deviceId: string;
  appId: string;
  cacheRoot: string;
  fallbackMajorMinor: string;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<CachedKernelArtifact> {
  const { adb, deviceId, appId, cacheRoot, fallbackMajorMinor, timeoutMs, signal } = options;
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

  const statLines: string[] = [];
  for (const apkPath of apkPaths) {
    signal.throwIfAborted();
    let statOut: string;
    try {
      statOut = (
        await adb(["-s", deviceId, "shell", "stat", "-c", "%s:%Y", apkPath], timeoutMs, signal)
      ).stdout.trim();
    } catch (statErr) {
      if (signal.aborted) throw statErr;
      try {
        statOut = (
          await adb(["-s", deviceId, "shell", "ls", "-l", apkPath], timeoutMs, signal)
        ).stdout.trim();
      } catch (lsErr) {
        if (signal.aborted) throw lsErr;
        throw new RpcProtocolError(
          "INTERNAL",
          `Failed to fingerprint installed APK ${apkPath} for ${appId}: ${lsErr instanceof Error ? lsErr.message : String(lsErr)}`,
        );
      }
    }
    if (!statOut) {
      throw new RpcProtocolError("INTERNAL", `Empty APK stat output for ${apkPath} (${appId})`);
    }
    statLines.push(`${apkPath}|${statOut}`);
  }
  const fingerprint = createHash("sha256").update(statLines.join("\n")).digest("hex").slice(0, 24);

  const entryDir = join(cacheRoot, cacheScope("android", deviceId, appId), fingerprint);
  const kernelBlobPath = join(entryDir, "kernel_blob.bin");
  const packageConfigPath = join(entryDir, "package_config.json");

  if (fileSize(kernelBlobPath) > 0) {
    const header = readKernelHeader(kernelBlobPath);
    return finalizeCachedArtifact(
      kernelBlobPath,
      packageConfigPath,
      fingerprint,
      header.formatVersion,
      fallbackMajorMinor,
    );
  }

  mkdirSync(entryDir, { recursive: true, mode: 0o700 });
  // Keep workDir inside entryDir so renameSync stays on the same filesystem without EXDEV.
  const workDir = await mkdtemp(join(entryDir, ".extract-"));
  try {
    let extractedPath: string | undefined;
    for (const [i, apkPath] of apkPaths.entries()) {
      signal.throwIfAborted();
      const localApk = join(workDir, `apk_${i}.apk`);
      await adb(["-s", deviceId, "pull", apkPath, localApk], timeoutMs, signal);
      try {
        extractedPath = await unzipKernelBlob(localApk, workDir, timeoutMs, signal);
        if (extractedPath) break;
      } finally {
        rmSync(localApk, { force: true });
      }
    }
    if (!extractedPath) {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        `Installed APK for ${appId} does not contain ${KERNEL_BLOB_APK_ENTRY} (Debug build required)`,
      );
    }
    const header = readKernelHeader(extractedPath);
    renameSync(extractedPath, kernelBlobPath);
    return finalizeCachedArtifact(
      kernelBlobPath,
      packageConfigPath,
      fingerprint,
      header.formatVersion,
      fallbackMajorMinor,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function resolveIosKernelBlob(options: {
  getAppContainer: IosAppContainerResolver;
  deviceId: string;
  appId: string;
  cacheRoot: string;
  fallbackMajorMinor: string;
  signal: AbortSignal;
}): Promise<CachedKernelArtifact> {
  const { getAppContainer, deviceId, appId, cacheRoot, fallbackMajorMinor, signal } = options;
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

  const header = readKernelHeader(kernelBlobPath);
  const fingerprint = createHash("sha256")
    .update(`${kernelBlobPath}|${st.size}:${Math.trunc(st.mtimeMs)}`)
    .digest("hex")
    .slice(0, 24);
  const entryDir = join(cacheRoot, cacheScope("ios", deviceId, appId), fingerprint);
  mkdirSync(entryDir, { recursive: true, mode: 0o700 });
  return finalizeCachedArtifact(
    kernelBlobPath,
    join(entryDir, "package_config.json"),
    fingerprint,
    header.formatVersion,
    fallbackMajorMinor,
  );
}
