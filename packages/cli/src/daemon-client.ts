import { spawn } from "node:child_process";
import { closeSync, openSync, statSync, unlinkSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import {
  ensureMobileUseHome,
  type MobileUsePaths,
  resolveMobileUsePaths,
} from "@mimichunterz/mobileuse-daemon/client";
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
  return fileURLToPath(new URL("../dist/daemon-bin.mjs", import.meta.url));
}

export interface DaemonClient {
  call: CallDaemon;
  close(): void;
}

function hasErrorCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

function tryAcquireStartLock(lockPath: string): number | null {
  try {
    return openSync(lockPath, "wx", 0o600);
  } catch (err) {
    if (!hasErrorCode(err, "EEXIST")) {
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

async function waitForSocket(socketPath: string, assertOpen: () => void): Promise<Socket> {
  const deadline = Date.now() + START_WAIT_TIMEOUT_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    assertOpen();
    try {
      return await connectUnixSocket(socketPath);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new RpcProtocolError(
    "DISCONNECTED",
    `Failed to connect to mobileuse-daemon at ${socketPath}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function handshake(socket: Socket, assertOpen?: () => void): Promise<DaemonClient> {
  const rpc = new RpcConnection(socket);
  const call = bindDaemon(rpc);
  try {
    assertOpen?.();
    await call(DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION }, 3000);
  } catch (err) {
    rpc.close();
    throw err;
  }
  return { call, close: () => rpc.close() };
}

export async function connectExistingDaemon(paths?: MobileUsePaths): Promise<DaemonClient | null> {
  const resolved = paths ?? resolveMobileUsePaths();
  let socket: Socket;
  try {
    socket = await connectUnixSocket(resolved.socketPath);
  } catch {
    return null;
  }
  return handshake(socket);
}

export async function connectOrStartDaemon(
  options: { paths?: MobileUsePaths; daemonBinPath?: string },
  assertOpen: () => void,
): Promise<DaemonClient> {
  const paths = options.paths ?? resolveMobileUsePaths();
  let socket: Socket;

  try {
    socket = await connectUnixSocket(paths.socketPath);
  } catch {
    assertOpen();
    ensureMobileUseHome(paths);
    const lockFd = tryAcquireStartLock(paths.startLockPath);
    if (lockFd !== null) {
      try {
        // Double-check in case daemon finished starting right before we took the lock
        try {
          socket = await connectUnixSocket(paths.socketPath);
        } catch {
          assertOpen();
          const binPath = options.daemonBinPath ?? resolveDaemonBinPath();
          const child = spawn(process.execPath, [binPath], {
            detached: true,
            stdio: "ignore",
            env: {
              ...process.env,
              MOBILEUSE_HOME: paths.homeDir,
            },
          });
          child.unref();
          socket = await waitForSocket(paths.socketPath, assertOpen);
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
      socket = await waitForSocket(paths.socketPath, assertOpen);
    }
  }

  return handshake(socket, assertOpen);
}
