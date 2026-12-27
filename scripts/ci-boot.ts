import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

// Track a specific stalled phase. Migration and SpringBoard have their own,
// sometimes long, progress reports and must retain the normal boot deadline.
export function watchBackBoard(stalled: () => void) {
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    waiting = false;
    clearTimeout(timer);
    timer = undefined;
  }
  function line(text: string) {
    if (/\bStatus=/.test(text)) {
      if (/\bStatus=1,\s*isTerminal=NO\b/.test(text)) waiting = true;
      else stop();
    } else if (waiting && text.trim() === "Waiting on BackBoard") {
      timer ??= setTimeout(stalled, 60_000);
    } else if (text.trim().startsWith("Waiting on ")) stop();
  }
  return { line, stop };
}

// Preserve the full timeout for the last attempt and unmeasured runtimes.
export function recoverBackBoard(runtime: string | undefined, attempt: string) {
  return runtime === "26-0" && (attempt === "1" || attempt === "2");
}

if (import.meta.main) {
  const [udid, attempt] = process.argv.slice(2);
  assert(udid && attempt);
  const start = performance.now();
  const child = spawn("xcrun", ["simctl", "bootstatus", udid, "-b"], {
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 150_000,
    killSignal: "SIGKILL",
  });
  const lines = createInterface({ input: child.stdout });
  const watcher = watchBackBoard(() => {
    const { IOS_RUNTIME } = process.env;
    const recover = recoverBackBoard(IOS_RUNTIME, attempt);
    console.log(
      `[ci] boot ${attempt}: no BackBoard progress for 60 s, ${recover ? "resetting" : "waiting"}`,
    );
    if (recover && child.exitCode === null && !child.killed) child.kill("SIGKILL");
  });
  lines.on("line", (text) => {
    console.log(text);
    watcher.line(text);
  });
  try {
    const [code, signal] = await once(child, "close");
    const elapsed = Math.round(performance.now() - start);
    console.log(`[ci] boot ${attempt}: ${elapsed} ms (exit ${code ?? signal})`);
    if (code !== 0) process.exitCode = 1;
  } finally {
    watcher.stop();
    lines.close();
  }
}
