import { spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { parseRunningApps } from "../discovery/simulator-processes.ts";
import { lineBatches, output } from "./platform.ts";
import type { LogQuery } from "./query.ts";

const relay = fileURLToPath(new URL("./mobileuse-console", import.meta.url));

function running(app: string, pid: number) {
  return new RpcProtocolError("DEVICE_BUSY", "Application is already running", { app, pid });
}

export async function assertStopped(device: string, app: string, signal: AbortSignal) {
  const list = await output("xcrun", ["simctl", "spawn", device, "launchctl", "list"], signal);
  for (const [pid, bundle] of parseRunningApps(list)) {
    if (bundle === app) throw running(app, pid);
  }
}

async function verifyConsole(app: string, pid: number, terminals: string[], signal: AbortSignal) {
  // simctl can return the PID of a process started by another caller during launch.
  const listing = await output(
    "/usr/sbin/lsof",
    ["-nP", "-a", "-p", String(pid), "-d", "1,2", "-Fn"],
    signal,
  ).catch((error) => {
    signal.throwIfAborted();
    if (error.code === 1 && !error.stdout && !error.stderr) return;
    throw new RpcProtocolError("DISCONNECTED", "Could not verify simulator console", { app, pid });
  });
  if (!listing) return;
  const lines = listing.split("\n");
  if (!terminals.some((terminal) => lines.includes(`n${terminal}`))) throw running(app, pid);
}

export async function launchConsole(
  device: string,
  app: string,
  executable: string,
  query: LogQuery,
) {
  const { signal } = query;
  query.checkActive();
  const child = spawn(relay, [], { stdio: ["pipe", "pipe", "pipe", "pipe"] });
  child.unref();
  const ended = Promise.withResolvers<void>();
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    // Closing the control pipe stops delivery. The relay drains the PTYs until the app exits.
    child.stdin.end();
    child.stdout.resume();
    child.stderr.resume();
    ended.resolve();
  }
  function failed(error: Error) {
    if (!stopping) query.abort(new RpcProtocolError("DISCONNECTED", error.message));
  }
  child.once("error", failed);
  child.stdin.once("error", failed);
  child.once("exit", (code, reason) => {
    if (code !== 0) failed(new Error(`Simulator console exited: ${reason ?? code}`));
    ended.resolve();
  });
  using _abort = addAbortListener(signal, stop);
  try {
    const control = child.stdio[3];
    if (!(control instanceof Readable)) throw new Error("Missing console control channel");
    const terminals = (await text(control)).trim().split("\n");
    signal.throwIfAborted();
    if (terminals.length !== 2 || !terminals.every((path) => path.startsWith("/dev/tty")))
      throw new RpcProtocolError("UNSUPPORTED", "Cannot allocate simulator console");
    await assertStopped(device, app, signal);
    query.checkActive();
    const result = await output(
      "xcrun",
      ["simctl", "launch", `--stdout=${terminals[0]}`, `--stderr=${terminals[1]}`, device, app],
      signal,
    );
    const [bundle, id] = result.trim().split(": ");
    const pid = Number(id);
    if (bundle !== app || !Number.isSafeInteger(pid) || pid <= 0)
      throw new RpcProtocolError("DISCONNECTED", "Cannot confirm simulator launch", { app });
    await verifyConsole(app, pid, terminals, signal);
    query.checkActive();
    const process = basename(executable);
    async function read(source: "stdout" | "stderr") {
      for await (const lines of lineBatches(child[source], "console")) {
        signal.throwIfAborted();
        const receivedAt = new Date().toISOString();
        await query.send(
          lines.map((message) => ({ source, app, process, pid, receivedAt, message })),
          undefined,
        );
      }
    }
    const reading = Promise.all([read("stdout"), read("stderr"), ended.promise]);
    // Keep the relay alive until both pipes have readers, even if the app already exited.
    child.stdin.write("+");
    await reading;
    signal.throwIfAborted();
  } finally {
    stop();
  }
}
