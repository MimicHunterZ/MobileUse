import { spawn } from "node:child_process";

const adb = process.argv[2];
if (!adb || !process.connected) throw new Error("Expected mobileuse-daemon IPC and adb executable");

// A dead mobileuse-daemon closes the IPC channel even when SIGKILL bypasses its normal shutdown.
const tracker = spawn(adb, ["track-devices", "-l"], { stdio: ["ignore", "inherit", "ignore"] });
const stop = () => tracker.kill();
process.once("disconnect", stop);
tracker.once("error", stopTracking);
tracker.once("close", stopTracking);
function stopTracking() {
  process.off("disconnect", stop);
  if (process.connected) process.disconnect?.();
}
