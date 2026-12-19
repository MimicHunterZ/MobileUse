import { spawn } from "node:child_process";

const adb = process.argv[2];
if (!adb || !process.connected) throw new Error("Expected mused IPC and adb executable");

// A dead mused closes the IPC channel even when SIGKILL bypasses its normal shutdown.
const tracker = spawn(adb, ["track-devices", "-l"], { stdio: ["ignore", "inherit", "ignore"] });
const stop = () => tracker.kill();
process.once("disconnect", stop);
tracker.once("error", (error: NodeJS.ErrnoException) => {
  if (process.connected) process.send?.(error.code);
});
tracker.once("close", () => {
  process.off("disconnect", stop);
  if (process.connected) process.disconnect?.();
});
