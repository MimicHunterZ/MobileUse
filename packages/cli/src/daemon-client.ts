import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, closeSync, openSync, statSync, unlinkSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { setTimeout } from "node:timers/promises";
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

async function connectUnixSocket(socketPath: string, signal?: AbortSignal) {
  const socket = createConnection(socketPath);
  try {
    await once(socket, "connect", signal && { signal });
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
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

async function waitForSocket(socketPath: string, signal: AbortSignal): Promise<Socket> {
  const deadline = Date.now() + START_WAIT_TIMEOUT_MS;
  let lastError: unknown;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      return await connectUnixSocket(socketPath, signal);
    } catch (err) {
      lastError = err;
      await setTimeout(50, undefined, { signal });
    }
  }
  throw new RpcProtocolError(
    "DISCONNECTED",
    `Failed to connect to mobileuse-daemon at ${socketPath}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function handshake(socket: Socket, signal?: AbortSignal): Promise<DaemonClient> {
  const rpc = new RpcConnection(socket);
  const call = bindDaemon(rpc);
  const close = () => rpc.close();
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    await call(DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION }, 3000);
  } catch (err) {
    close();
    throw err;
  }
  return { call, close };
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
  signal: AbortSignal,
): Promise<DaemonClient> {
  const paths = options.paths ?? resolveMobileUsePaths();
  let socket: Socket;

  try {
    socket = await connectUnixSocket(paths.socketPath, signal);
  } catch {
    signal.throwIfAborted();
    ensureMobileUseHome(paths);
    const lockFd = tryAcquireStartLock(paths.startLockPath);
    if (lockFd !== null) {
      try {
        // Double-check in case daemon finished starting right before we took the lock
        try {
          socket = await connectUnixSocket(paths.socketPath, signal);
        } catch {
          signal.throwIfAborted();
          const binPath = options.daemonBinPath ?? resolveDaemonBinPath();
          const trace = process.env["CI138_TRACE"];
          const started = Date.now();
          const child = spawn(process.execPath, [binPath], {
            detached: true,
            stdio: "ignore",
            env: {
              ...process.env,
              MOBILEUSE_HOME: paths.homeDir,
            },
          });
          child.unref();
          if (trace)
            appendFileSync(
              trace,
              JSON.stringify({
                source: "spawn",
                command: process.argv[2],
                pid: child.pid,
                at: Date.now(),
                started,
              }) + "\n",
            );
          socket = await waitForSocket(paths.socketPath, signal);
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
      socket = await waitForSocket(paths.socketPath, signal);
    }
  }

  return handshake(socket, signal);
}
