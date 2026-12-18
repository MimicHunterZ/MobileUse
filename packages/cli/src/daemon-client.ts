import { spawn } from "node:child_process";
import { closeSync, openSync, statSync, unlinkSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import {
  ensureMuseHome,
  type MusePaths,
  resolveMusePaths,
} from "@mimichunterz/mobileuse-mused/client";
import { DaemonMethod, PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { bindDaemon, type CallDaemon } from "./call-daemon.ts";

const START_LOCK_STALE_MS = 15_000;
const START_WAIT_TIMEOUT_MS = 5_000;

function connectUnixSocket(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const onError = (err: Error) => {
      socket.off("connect", onConnect);
      reject(err);
    };
    const onConnect = () => {
      socket.off("error", onError);
      resolve(socket);
    };
    socket.once("error", onError);
    socket.once("connect", onConnect);
  });
}

function resolveDaemonBinPath(): string {
  const url = import.meta.resolve("@mimichunterz/mobileuse-mused/daemon-bin");
  return fileURLToPath(url);
}

function tryAcquireStartLock(lockPath: string): number | null {
  try {
    return openSync(lockPath, "wx", 0o600);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EEXIST") {
      throw err;
    }
    // Check if an older crashed starter left a stale lockfile
    try {
      const st = statSync(lockPath);
      if (Date.now() - st.mtimeMs > START_LOCK_STALE_MS) {
        unlinkSync(lockPath);
        return openSync(lockPath, "wx", 0o600);
      }
    } catch {
      // Another process is actively racing; fall through to wait
    }
    return null;
  }
}

async function waitForSocket(socketPath: string, timeoutMs: number): Promise<Socket> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await connectUnixSocket(socketPath);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new RpcProtocolError(
    "DISCONNECTED",
    `Failed to connect to mused at ${socketPath}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

export async function connectToDaemon(options: {
  paths?: MusePaths;
  autoStart: boolean;
  daemonBinPath?: string;
}): Promise<{ call: CallDaemon; close(): void } | null> {
  const paths = options.paths ?? resolveMusePaths();
  let socket: Socket | null = null;

  try {
    socket = await connectUnixSocket(paths.socketPath);
  } catch {
    if (!options.autoStart) {
      return null;
    }

    ensureMuseHome(paths);
    const lockFd = tryAcquireStartLock(paths.startLockPath);
    if (lockFd !== null) {
      try {
        // Double-check in case daemon finished starting right before we took the lock
        try {
          socket = await connectUnixSocket(paths.socketPath);
        } catch {
          const binPath = options.daemonBinPath ?? resolveDaemonBinPath();
          const child = spawn(process.execPath, [binPath], {
            detached: true,
            stdio: "ignore",
            env: {
              ...process.env,
              MUSE_HOME: paths.homeDir,
            },
          });
          child.unref();
          socket = await waitForSocket(paths.socketPath, START_WAIT_TIMEOUT_MS);
        }
      } finally {
        try {
          closeSync(lockFd);
        } catch {
          // Ignore
        }
        try {
          unlinkSync(paths.startLockPath);
        } catch {
          // Ignore
        }
      }
    } else {
      socket = await waitForSocket(paths.socketPath, START_WAIT_TIMEOUT_MS);
    }
  }

  const rpc = new RpcConnection(socket);
  const call = bindDaemon(rpc);
  try {
    await call(DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION }, 3000);
  } catch (err) {
    rpc.close();
    throw err;
  }
  return { call, close: () => rpc.close() };
}
