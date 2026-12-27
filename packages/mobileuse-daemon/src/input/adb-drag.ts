import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice } from "../discovery/device.ts";
import { adbError, adbShell } from "./adb-shell.ts";
import type { GestureSubmission } from "./input-backend.ts";
import type { ActiveInput } from "./input-execution.ts";
import type { PointGesture } from "./input-gesture.ts";
import { TrackProgress } from "./track-progress.ts";
import type { PreparedTracks } from "./tracks.ts";

const helper = new URL("./mobileuse-drag.jar", import.meta.url);

type TouchCommand =
  | { entry: `MobileUseDrag ${string}`; data?: never; progress?: never }
  | { entry: "MobileUseGesture"; data: string; progress: TrackProgress };

function launch(
  adbPath: string,
  device: AndroidDevice,
  entry: string,
  data: string | undefined,
  timeout?: number,
) {
  let payload: Buffer;
  try {
    payload = readFileSync(helper);
  } catch {
    throw new RpcProtocolError("UNSUPPORTED", "Missing Android touch helper");
  }
  const command = `file=$(mktemp /data/local/tmp/mobileuse-drag.XXXXXX) || exit 1
    trap 'rm -f "$file"' EXIT
    dd bs=1 count=${payload.length} of="$file" 2>/dev/null && chmod 400 "$file" || exit 1
    CLASSPATH="$file" app_process / ${entry}`;
  const submission = adbShell(adbPath, device, command, {
    maxBuffer: Infinity,
    ...(timeout && { timeout }),
  });
  const { child } = submission;
  child.stdin?.on("error", () => child.stdin?.end());
  child.stdin?.write(payload);
  if (data !== undefined) child.stdin?.write(`${data}\n`);
  return submission;
}

async function runHelper(
  adbPath: string,
  device: AndroidDevice,
  { entry, data, progress }: TouchCommand,
  { signal, revalidate, onSubmit, deadlineMs }: GestureSubmission,
) {
  const submission = launch(adbPath, device, entry, data);
  const { child } = submission;
  const { stdin, stdout } = child;
  const exited = submission.then(
    ({ stderr }) => (stderr.trim() ? new RpcProtocolError("INTERNAL", stderr.trim()) : undefined),
    adbError,
  );
  if (!stdin || !stdout)
    throw (await exited) ?? new RpcProtocolError("UNSUPPORTED", "Missing adb pipes");
  let active: ActiveInput | undefined;
  let terminal: string | undefined;
  let confirmed = false;
  const interrupt = () => {
    stdin.end();
    // After continue, only the device can confirm release. Keep the queue until adb exits.
    if (!active) child.kill();
  };
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    const lines = createInterface({ input: stdout });
    for await (const line of lines) {
      if (!active && line === "ready") {
        const budget = deadlineMs - Date.now();
        signal.throwIfAborted();
        await revalidate();
        signal.throwIfAborted();
        if (
          !stdin.writable ||
          child.exitCode !== null ||
          child.signalCode !== null ||
          stdout.readableEnded
        )
          throw new RpcProtocolError(
            "DISCONNECTED",
            "Android touch helper exited before submission",
          );
        if (Date.now() >= deadlineMs)
          throw new RpcProtocolError("TIMEOUT", "Android touch deadline exceeded");
        active = onSubmit();
        progress?.start(active);
        stdin.write(progress ? `continue ${budget}\n` : "continue\n");
        continue;
      }
      if (!active || terminal)
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected Android touch receipt");
      if (progress) {
        if (progress.receive(line) === "progress") continue;
        const elapsed = progress.finish(line, signal, exited);
        confirmed = true;
        return elapsed;
      }
      if (line === "sent" || line === "released") {
        active.report({ delivery: "unknown", release: "confirmed" });
      }
      terminal = line;
    }
    const failure = await exited;
    if (!active && progress && failure?.code !== "DISCONNECTED") {
      signal.throwIfAborted();
      throw new RpcProtocolError("UNSUPPORTED", "Cannot prepare Android gesture helper");
    }
    signal.throwIfAborted();
    if (progress)
      throw new RpcProtocolError(
        "DISCONNECTED",
        "Android gesture helper exited before the receipt",
      );
    if (failure) throw failure;
    if (terminal !== "sent")
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Incomplete Android touch receipt");
    return undefined;
  } finally {
    stdin.end();
    if (!confirmed) await exited;
    signal.removeEventListener("abort", interrupt);
  }
}

export async function sendDrag(
  adbPath: string,
  device: AndroidDevice,
  gesture: Extract<PointGesture, { action: "drag" }>,
  options: GestureSubmission,
): Promise<"adb"> {
  const { point, end, holdMs, durationMs, pauseMs } = gesture;
  const entry =
    `MobileUseDrag ${point.x} ${point.y} ${end.x} ${end.y} ${holdMs} ${durationMs} ${pauseMs}` as const;
  await runHelper(adbPath, device, { entry }, options);
  return "adb";
}

export async function sendTracks(
  adbPath: string,
  device: AndroidDevice,
  gesture: PreparedTracks,
  options: GestureSubmission,
) {
  const progress = new TrackProgress(gesture);
  try {
    const actualDurationMs = await runHelper(
      adbPath,
      device,
      { entry: "MobileUseGesture", data: JSON.stringify(gesture.frames), progress },
      options,
    );
    if (actualDurationMs === undefined)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing gesture duration");
    return { via: "adb" as const, actualDurationMs };
  } catch (error) {
    return progress.recover(error, options.deadlineMs, async (contacts, timeout) => {
      const cleanup = launch(adbPath, device, "MobileUseGesture cancel", contacts, timeout);
      cleanup.child.stdin?.end();
      return (await cleanup).stdout.trim() === "released";
    });
  }
}
