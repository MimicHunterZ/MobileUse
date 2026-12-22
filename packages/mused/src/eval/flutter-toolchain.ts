import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { readKernelHeader } from "./flutter-kernel.ts";

export interface FlutterSdkInfo {
  sdkDir: string;
  dartVersion: string;
  platformFormat: number;
  dartaotruntime: string;
  frontendServerSnapshot: string;
  patchedSdkRoot: string;
}

export interface MatchedFlutterSdk extends FlutterSdkInfo {
  matchKind: "exact" | "compatible";
}

export interface DiscoverFlutterSdkTarget {
  vmVersion: string;
  kernelFormat: number;
}

export interface DiscoverFlutterSdkOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

interface DartSemver {
  readonly full: string;
  readonly base: string;
  readonly majorMinor: string;
}

function parseDartSemver(raw: string): DartSemver | null {
  const match = /^((\d+\.\d+)\.\d+)(?:-[0-9A-Za-z.-]+)?/.exec(raw.trim());
  if (!match?.[1] || !match[2]) return null;
  return { full: match[0], base: match[1], majorMinor: match[2] };
}

export function parseVmDartVersion(vmVersion: string): string | null {
  return parseDartSemver(vmVersion)?.full ?? null;
}

function addCandidate(out: Set<string>, dir: string | undefined): void {
  if (!dir) return;
  try {
    out.add(realpathSync(dir));
  } catch {
    // Ignore unreadable candidate directories.
  }
}

function addSubdirs(out: Set<string>, parentDir: string, suffix = ""): void {
  try {
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      addCandidate(out, suffix ? join(parentDir, entry.name, suffix) : join(parentDir, entry.name));
    }
  } catch {
    // Ignore inaccessible version manager roots.
  }
}

function collectCandidateSdkDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const dirs = new Set<string>();

  addCandidate(dirs, env.MUSE_FLUTTER_ROOT);
  addCandidate(dirs, env.FLUTTER_ROOT);

  const launcherName = process.platform === "win32" ? "flutter.bat" : "flutter";
  for (const dir of env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(dir)) continue;
    const launcher = join(dir, launcherName);
    if (!existsSync(launcher)) continue;
    try {
      const realLauncher = realpathSync(launcher);
      addCandidate(dirs, dirname(dirname(realLauncher)));
    } catch {
      // Ignore broken PATH symlinks.
    }
  }

  const fvmCache = env.FVM_CACHE_PATH || join(home, "fvm");
  addSubdirs(dirs, join(fvmCache, "versions"));
  addSubdirs(dirs, join(home, ".asdf", "installs", "flutter"));
  addSubdirs(dirs, join(home, ".local", "share", "mise", "installs", "flutter"));
  addSubdirs(dirs, join(home, ".puro", "envs"), "flutter");
  addCandidate(dirs, join(home, "flutter"));

  return [...dirs];
}

function inspectFlutterSdk(sdkDir: string): FlutterSdkInfo | null {
  const dartSdkDir = join(sdkDir, "bin", "cache", "dart-sdk");
  const versionFile = join(dartSdkDir, "version");
  const runtimeName = process.platform === "win32" ? "dartaotruntime.exe" : "dartaotruntime";
  const dartaotruntime = join(dartSdkDir, "bin", runtimeName);
  const frontendServerSnapshot = join(
    dartSdkDir,
    "bin",
    "snapshots",
    "frontend_server_aot.dart.snapshot",
  );
  const patchedSdkRoot = join(
    sdkDir,
    "bin",
    "cache",
    "artifacts",
    "engine",
    "common",
    "flutter_patched_sdk",
  );
  const platformDill = join(patchedSdkRoot, "platform_strong.dill");

  if (
    !existsSync(versionFile) ||
    !existsSync(dartaotruntime) ||
    !existsSync(frontendServerSnapshot) ||
    !existsSync(platformDill)
  ) {
    return null;
  }

  try {
    const rawVersion = readFileSync(versionFile, "utf8").trim();
    const dartVersion = parseVmDartVersion(rawVersion) ?? rawVersion;
    const { formatVersion } = readKernelHeader(platformDill);
    return {
      sdkDir,
      dartVersion,
      platformFormat: formatVersion,
      dartaotruntime,
      frontendServerSnapshot,
      patchedSdkRoot,
    };
  } catch {
    return null;
  }
}

export function discoverFlutterSdk(
  target: DiscoverFlutterSdkTarget,
  options?: DiscoverFlutterSdkOptions,
): MatchedFlutterSdk {
  const env = options?.env ?? process.env;
  const home = options?.homeDir ?? homedir();
  const targetSemver = parseDartSemver(target.vmVersion);

  const candidates: FlutterSdkInfo[] = [];
  for (const dir of collectCandidateSdkDirs(env, home)) {
    const info = inspectFlutterSdk(dir);
    if (info) candidates.push(info);
  }

  const formatMatched = candidates.filter((c) => c.platformFormat === target.kernelFormat);
  if (targetSemver) {
    const exact = formatMatched.find((c) => c.dartVersion === targetSemver.full);
    if (exact) return { ...exact, matchKind: "exact" };

    const sameBase = formatMatched.find(
      (c) => parseDartSemver(c.dartVersion)?.base === targetSemver.base,
    );
    if (sameBase) return { ...sameBase, matchKind: "compatible" };

    const sameMinor = formatMatched.find(
      (c) => parseDartSemver(c.dartVersion)?.majorMinor === targetSemver.majorMinor,
    );
    if (sameMinor) return { ...sameMinor, matchKind: "compatible" };
  }

  const foundSummary =
    candidates.length > 0
      ? candidates
          .map((c) => `${c.sdkDir} (Dart ${c.dartVersion}, kernel v${c.platformFormat})`)
          .join("; ")
      : "none";
  throw new RpcProtocolError(
    "UNSUPPORTED",
    `No compatible Flutter SDK found for target Dart ${targetSemver?.full ?? target.vmVersion} (kernel format v${target.kernelFormat}). Scanned candidates: ${foundSummary}. Set MUSE_FLUTTER_ROOT / FLUTTER_ROOT to a matching Flutter SDK or attach a flutter run / flutter attach session.`,
  );
}
