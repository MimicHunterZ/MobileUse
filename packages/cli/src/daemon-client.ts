import { spawn } from "node:child_process";
import { once } from "node:events";
import { statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  ensureMobileUseHome,
  type MobileUsePaths,
  resolveMobileUsePaths,
} from "@mimichunterz/mobileuse-daemon/client";
import { DaemonMethod, LOGS_DELIVER, PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { bindDaemon } from "./call-daemon.ts";
import { bindLogs } from "./commands/logs/client.ts";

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

export type DaemonClient = Awaited<ReturnType<typeof handshake>>;

function hasErrorCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

function tryAcquireStartLock(lockPath: string): boolean {
  // Exclusivity comes from creating the path, not from keeping a descriptor open.
  const create = () => writeFileSync(lockPath, "", { flag: "wx", mode: 0o600 });
  try {
    create();
  } catch (err) {
    if (!hasErrorCode(err, "EEXIST")) throw err;
    try {
      if (Date.now() - statSync(lockPath).mtimeMs <= START_LOCK_STALE_MS) return false;
      unlinkSync(lockPath);
      create();
    } catch {
      // Another starter may have replaced the stale lock.
      return false;
    }
  }
  return true;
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

async function handshake(socket: Socket, signal?: AbortSignal) {
  const rpc = new RpcConnection(socket);
  const { call, start } = bindDaemon(rpc);
  const logs = bindLogs(start);
  rpc.onRequest(({ method, params }, signal) => {
    if (method === LOGS_DELIVER) return logs.deliver(params, signal);
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected mobileuse-daemon request");
  });
  const close = () => rpc.close();
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    await call(DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION }, { timeoutMs: 3000 });
  } catch (err) {
    close();
    throw err;
  }
  return { call, logs: logs.request, close };
}

export async function connectExistingDaemon(
  paths = resolveMobileUsePaths(),
): Promise<DaemonClient | null> {
  const socket = await connectUnixSocket(paths.socketPath).catch(() => null);
  return socket && handshake(socket);
}

async function startOrWait(
  paths: MobileUsePaths,
  daemonBinPath: string | undefined,
  signal: AbortSignal,
): Promise<Socket> {
  signal.throwIfAborted();
  ensureMobileUseHome(paths);
  if (!tryAcquireStartLock(paths.startLockPath)) return waitForSocket(paths.socketPath, signal);
  try {
    // A peer may have started the daemon between our failed connection and acquiring the lock.
    const existing = await connectUnixSocket(paths.socketPath, signal).catch(() => null);
    if (existing) return existing;
    signal.throwIfAborted();
    const binPath =
      daemonBinPath ?? fileURLToPath(new URL("../dist/daemon-bin.mjs", import.meta.url));
    spawn(process.execPath, [binPath], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, MOBILEUSE_HOME: paths.homeDir },
    }).unref();
    return await waitForSocket(paths.socketPath, signal);
  } finally {
    try {
      unlinkSync(paths.startLockPath);
    } catch {
      // An abandoned lock expires.
    }
  }
}

export async function connectOrStartDaemon(
  options: { paths?: MobileUsePaths; daemonBinPath?: string },
  signal: AbortSignal,
): Promise<DaemonClient> {
  const paths = options.paths ?? resolveMobileUsePaths();
  const socket = await connectUnixSocket(paths.socketPath, signal).catch(() =>
    startOrWait(paths, options.daemonBinPath, signal),
  );
  return handshake(socket, signal);
}
