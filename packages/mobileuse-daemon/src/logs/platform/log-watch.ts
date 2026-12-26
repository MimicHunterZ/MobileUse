import { spawn } from "node:child_process";

const [platform, command, ...args] = process.argv.slice(2);
if (!command || !process.connected) throw new Error("Expected a log command and daemon IPC");

const tool = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"] });
const simulator = platform === "ios";
let started = false;
let stopping = false;
let timer: NodeJS.Timeout | undefined;

function terminate() {
  clearTimeout(timer);
  tool.kill(simulator ? "SIGINT" : "SIGTERM");
  timer = setTimeout(() => tool.kill("SIGKILL"), 2000).unref();
}

function stop() {
  if (stopping) return;
  stopping = true;
  tool.stdout.unpipe(process.stdout);
  tool.stdout.resume();
  // An interrupt before simctl installs signal forwarding can orphan log inside the simulator.
  if (simulator && !started) timer = setTimeout(terminate, 5000).unref();
  else terminate();
}

// Daemon SIGKILL closes the IPC channel even if the tool has no output.
process.once("disconnect", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.stdout.on("error", stop);
tool.stdout.once("error", stop);
tool.stdout.once("data", () => {
  started = true;
  if (stopping) terminate();
});
tool.stdout.pipe(process.stdout);
tool.once("error", (error) => {
  process.stderr.write(error.message);
});
tool.once("close", (code) => {
  clearTimeout(timer);
  process.off("disconnect", stop);
  if (process.connected) process.disconnect?.();
  process.exitCode = code ?? 1;
});
