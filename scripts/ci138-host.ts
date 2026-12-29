import { execFile, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { record } from "../packages/mobileuse-daemon/src/ci138.ts";
import { resolveLldbDap } from "../packages/mobileuse-daemon/src/eval/lldb-dap.ts";

const [phase, file] = process.argv.slice(2);
if (!phase || !file) throw new Error("Missing observation phase");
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
async function probe(override: string | undefined) {
  const start = Date.now();
  try {
    const path = await resolveLldbDap(override, new AbortController().signal);
    const resolved = Date.now();
    await promisify(execFile)(path, ["--help"]);
    record("verified", {
      phase,
      override: !!override,
      start,
      resolved,
      elapsed: Date.now() - start,
    });
    return path;
  } catch (err) {
    record("lookup-failed", { phase, override: !!override, start, error: String(err) });
    throw err;
  }
}
if (phase === "preboot") {
  writeFileSync(file, await probe(undefined));
} else {
  const path = readFileSync(file, "utf8");
  const results = await Promise.allSettled([probe(undefined), probe(path)]);
  for (const r of results) {
    if (r.status === "rejected") throw r.reason;
    if (r.value !== path) throw new Error("Different developer tool");
  }
}
