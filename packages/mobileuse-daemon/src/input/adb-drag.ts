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

function launch(
  adbPath: string,
  device: AndroidDevice,
  entry: string,
  data: string,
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
  if (data) child.stdin?.write(`${data}\n`);
  return submission;
}

async function runHelper(
  adbPath: string,
  device: AndroidDevice,
  entry: string,
  data: string,
  { signal, revalidate, onSubmit, deadlineMs }: GestureSubmission,
  start?: (active: ActiveInput) => TrackProgress,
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
  let progress: TrackProgress | undefined;
  let terminal: string | undefined;
  let elapsed: number | undefined;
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
        const remaining = deadlineMs - Date.now();
        if (remaining <= 0)
          throw new RpcProtocolError("TIMEOUT", "Android touch deadline exceeded");
        active = onSubmit();
        progress = start?.(active);
        stdin.write(progress ? `continue ${remaining}\n` : "continue\n");
        continue;
      }
      if (!active || terminal)
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected Android touch receipt");
      if (progress) {
        if (progress.receive(line) === "progress") continue;
        // The receipt can precede app_process exit by more than the cancellation grace period.
        elapsed = progress.finish(line, signal);
      } else if (line === "sent" || line === "released") {
        active.report({ delivery: "unknown", release: "confirmed" });
      }
      terminal = line;
    }
    const failure = await exited;
    if (!active && start && failure?.code !== "DISCONNECTED") {
      signal.throwIfAborted();
      throw new RpcProtocolError("UNSUPPORTED", "Cannot prepare Android gesture helper");
    }
    signal.throwIfAborted();
    if (progress && !terminal)
      throw new RpcProtocolError(
        "DISCONNECTED",
        "Android gesture helper exited before the receipt",
      );
    if (failure) throw failure;
    if (terminal !== "sent")
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Incomplete Android touch receipt");
    return elapsed;
  } finally {
    stdin.end();
    await exited;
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
  const entry = `MobileUseDrag ${point.x} ${point.y} ${end.x} ${end.y} ${holdMs} ${durationMs} ${pauseMs}`;
  await runHelper(adbPath, device, entry, "", options);
  return "adb";
}

export async function sendTracks(
  adbPath: string,
  device: AndroidDevice,
  gesture: PreparedTracks,
  options: GestureSubmission,
) {
  let progress: TrackProgress | undefined;
  try {
    const actualDurationMs = await runHelper(
      adbPath,
      device,
      "MobileUseGesture",
      JSON.stringify(gesture.frames),
      options,
      (active) => {
        progress = new TrackProgress(gesture, active);
        return progress;
      },
    );
    if (actualDurationMs === undefined)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing gesture duration");
    return { via: "adb" as const, actualDurationMs };
  } catch (error) {
    if (!progress) throw error;
    return progress.recover(error, options.deadlineMs, async (contacts, timeout) => {
      const cleanup = launch(adbPath, device, "MobileUseGesture cancel", contacts, timeout);
      cleanup.child.stdin?.end();
      return (await cleanup).stdout.trim() === "released";
    });
  }
}
