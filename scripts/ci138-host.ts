import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { record } from "../packages/mobileuse-daemon/src/ci138.ts";

const [phase, stop] = process.argv.slice(2);
if (!phase) throw new Error("Missing observation phase");
if (phase === "preboot") {
  for (const language of ["swift", "dart"]) {
    const start = Date.now();
    execFileSync(
      process.execPath,
      ["packages/mobileuse-daemon/src/eval/check-snippets.ts", language],
      { stdio: "inherit" },
    );
    record("compiler", { language, start, ms: Date.now() - start });
  }
}
for (let n = 1; stop ? !existsSync(stop) : n <= 12; n++) {
  const { resolveLldbDap } = await import(
    `../packages/mobileuse-daemon/src/eval/lldb-dap.ts?fresh=${n}`
  );
  const start = Date.now();
  try {
    const path = await resolveLldbDap(undefined, new AbortController().signal);
    if (n === 1) execFileSync(path, ["--help"]);
  } catch (err) {
    record("lookup-failed", { phase, n, start, error: String(err) });
    throw err;
  }
  if (stop) await wait(1500);
}
record("lookup-finished", { phase });
