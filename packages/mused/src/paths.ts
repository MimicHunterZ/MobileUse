import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface MusePaths {
  homeDir: string;
  socketPath: string;
  pidPath: string;
  startLockPath: string;
  artifactsDir: string;
}

export function resolveMusePaths(overrideHome?: string): MusePaths {
  const { MUSE_HOME } = process.env;
  const homeDir = overrideHome ?? MUSE_HOME ?? join(homedir(), ".mobileuse");
  return {
    homeDir,
    socketPath: join(homeDir, "mused.sock"),
    pidPath: join(homeDir, "mused.pid"),
    startLockPath: join(homeDir, "mused.start.lock"),
    artifactsDir: join(homeDir, "artifacts"),
  };
}

export function ensureMuseHome(paths: MusePaths): void {
  mkdirSync(paths.homeDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(paths.homeDir, 0o700);
  } catch {
    // Ignore on platforms/filesystems that do not support POSIX chmod
  }
}
