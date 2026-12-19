import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";
import { adbError, adbShell } from "./adb-shell.ts";
import type { GestureSubmission } from "./input-backend.ts";
import type { ActiveInput } from "./input-execution.ts";
import type { PreparedGesture } from "./input-gesture.ts";

const helper = new URL("./muse-drag.jar", import.meta.url);

export async function sendDrag(
  adbPath: string,
  device: DiscoveredDevice,
  gesture: Extract<PreparedGesture, { action: "drag" }>,
  { signal, revalidate, onSubmit }: GestureSubmission,
): Promise<"adb"> {
  const { point, end, holdMs, durationMs, pauseMs } = gesture;
  const payload = readFileSync(helper);
  const command = `file=$(mktemp /data/local/tmp/muse-drag.XXXXXX) || exit 1
    trap 'rm -f "$file"' EXIT
    dd bs=1 count=${payload.length} of="$file" 2>/dev/null && chmod 400 "$file" || exit 1
    CLASSPATH="$file" app_process / MuseDrag ${point.x} ${point.y} ${end.x} ${end.y} ${holdMs} ${durationMs} ${pauseMs}`;
  const submission = adbShell(adbPath, device, command, { maxBuffer: Infinity });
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
  const interrupt = () => {
    stdin.end();
    // After continue, only the device can confirm release. Keep the queue until adb exits.
    if (!active) child.kill();
  };
  stdin.on("error", interrupt);
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    const lines = createInterface({ input: stdout });
    stdin.write(payload);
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
            "Android drag helper exited before submission",
          );
        active = onSubmit();
        stdin.write("continue\n");
        continue;
      }
      if (!active || terminal || (line !== "sent" && line !== "released"))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected Android drag receipt");
      active.report({ release: "confirmed" });
      terminal = line;
    }
    const failure = await exited;
    signal.throwIfAborted();
    if (failure) throw failure;
    if (terminal !== "sent")
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Incomplete Android drag receipt");
    return "adb";
  } finally {
    stdin.end();
    await exited;
    signal.removeEventListener("abort", interrupt);
  }
}
