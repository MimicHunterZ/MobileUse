import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface MobileUsePaths {
  homeDir: string;
  socketPath: string;
  pidPath: string;
  startLockPath: string;
  artifactsDir: string;
}

export function resolveMobileUsePaths(overrideHome?: string): MobileUsePaths {
  const { MOBILEUSE_HOME } = process.env;
  const homeDir = overrideHome ?? MOBILEUSE_HOME ?? join(homedir(), ".mobileuse");
  return {
    homeDir,
    socketPath: join(homeDir, "daemon.sock"),
    pidPath: join(homeDir, "daemon.pid"),
    startLockPath: join(homeDir, "daemon.start.lock"),
    artifactsDir: join(homeDir, "artifacts"),
  };
}

export function ensureMobileUseHome(paths: MobileUsePaths): void {
  mkdirSync(paths.homeDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(paths.homeDir, 0o700);
  } catch {
    // Ignore on platforms/filesystems that do not support POSIX chmod
  }
}
