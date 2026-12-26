import { execFile, spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { SimctlBackend } from "../../discovery/simctl-backend.ts";
import { utf8Lines } from "./ios-lines.ts";
import type { ConsoleSession, ConsoleSink } from "./types.ts";

const execute = promisify(execFile);
const relay = fileURLToPath(new URL("./mobileuse-console", import.meta.url));

function runningApp(appId: string, pid: number) {
  return new RpcProtocolError("DEVICE_BUSY", "Cannot attach standard streams to a running app", {
    appId,
    pid,
  });
}

async function verifyConsole(appId: string, pid: number, terminals: string[]) {
  // simctl can return another launcher's PID even after the initial running-app check.
  const result = await execute("/usr/sbin/lsof", [
    "-nP",
    "-a",
    "-p",
    String(pid),
    "-d",
    "1,2",
    "-Fn",
  ]).catch((error) => {
    // A short-lived process may already have closed both streams.
    if (error.code === 1 && !error.stdout && !error.stderr) return;
    throw new RpcProtocolError("DISCONNECTED", "Cannot verify simulator console", { appId, pid });
  });
  if (!result) return;
  const files = result.stdout.split("\n");
  if (!terminals.some((name) => files.includes(`n${name}`))) throw runningApp(appId, pid);
}

export async function consoleExecutable(
  device: string,
  appId: string,
  simulator: SimctlBackend,
  signal: AbortSignal,
) {
  const running = await simulator.listRunningApps(device, signal);
  for (const [pid, bundle] of running) {
    if (appId === bundle) throw runningApp(appId, pid);
  }
  const container = await simulator.getAppContainer(device, appId, signal).catch(() => {
    signal.throwIfAborted();
    throw new RpcProtocolError("NOT_FOUND", "Simulator application not found", { appId });
  });
  const { stdout } = await execute(
    "/usr/bin/plutil",
    ["-extract", "CFBundleExecutable", "raw", "-o", "-", join(container, "Info.plist")],
    { signal },
  );
  return join(container, stdout.trim());
}

export async function launchConsole(
  target: { device: string; appId: string; path: string; subscription: AbortSignal },
  sink: ConsoleSink,
  signal: AbortSignal,
): Promise<ConsoleSession> {
  signal.throwIfAborted();
  const { device, appId, path } = target;
  const child = spawn(relay, [], { stdio: ["pipe", "pipe", "pipe", "pipe"] });
  // The relay owns the PTYs for the app's lifetime. EOF stops delivery even on daemon exit.
  child.unref();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    child.stdin.end();
    child.stdout.resume();
    child.stderr.resume();
  };
  using _cancel = addAbortListener(signal, stop);
  let failure: string | undefined;
  let pid: number | undefined;
  const handlers = new Map<Readable, ReturnType<typeof utf8Lines>>();
  function failed(error: Error) {
    failure = error.message;
    stop();
  }
  child.once("error", failed);
  child.stdin.once("error", failed);
  const closed = Promise.all(
    [child.stdout, child.stderr].map(async (input) => {
      await finished(input, { cleanup: true, writable: false }).catch(failed);
      const lines = handlers.get(input);
      if (!lines) return;
      input.off("data", lines.push);
      if (!stopped) lines.finish();
      handlers.delete(input);
    }),
  ).then(() => {
    child.off("error", failed);
    child.stdin.off("error", failed);
    if (pid && (failure || (!stopped && (child.signalCode || child.exitCode))))
      sink.loss(failure ?? "Simulator console relay stopped", pid);
  });
  try {
    const control = child.stdio[3];
    if (!(control instanceof Readable)) throw new Error("Missing simulator console control pipe");
    const terminals = (await text(control)).trim().split("\n");
    signal.throwIfAborted();
    if (terminals.length !== 2 || !terminals.every((name) => name.startsWith("/dev/tty")))
      throw new RpcProtocolError("UNSUPPORTED", failure ?? "Cannot allocate simulator console");
    if (target.subscription.aborted)
      throw new RpcProtocolError("DISCONNECTED", "Simulator log stream ended before launch");
    const { stdout } = await execute(
      "xcrun",
      ["simctl", "launch", `--stdout=${terminals[0]}`, `--stderr=${terminals[1]}`, device, appId],
      { signal },
    );
    const [bundle, processId] = stdout.trim().split(": ");
    if (bundle !== appId || !Number.isSafeInteger(Number(processId)) || Number(processId) <= 0)
      throw new RpcProtocolError("DISCONNECTED", "Cannot confirm launched simulator process", {
        appId,
      });
    pid = Number(processId);
    const identity = { pid, appId, path, process: basename(path) };
    for (const stdio of ["stdout", "stderr"] as const) {
      const lines = utf8Lines(
        (message) =>
          !stopped &&
          sink.emit({
            ...identity,
            stdio,
            tag: stdio,
            category: stdio,
            level: "info",
            nativeLevel: stdio,
            deviceTime: new Date().toISOString(),
            message,
          }),
        (reason) => {
          if (!stopped) sink.loss(reason, identity.pid);
        },
        sink.maxBytes,
      );
      handlers.set(child[stdio], lines);
      child[stdio].on("data", lines.push);
    }
    child.stdin.write("+");
    await verifyConsole(appId, pid, terminals);
    return {
      pid,
      closed,
      close: stop,
      clear() {
        for (const lines of handlers.values()) lines.clear();
      },
    };
  } catch (error) {
    stop();
    await closed;
    throw error;
  }
}
