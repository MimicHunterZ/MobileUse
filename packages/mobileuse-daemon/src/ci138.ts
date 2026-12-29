import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";

const { CI138_TRACE: trace } = process.env;

export function record(stage: string, fields: Record<string, unknown>) {
  if (trace)
    appendFileSync(
      trace,
      `${JSON.stringify({ source: stage, at: Date.now(), daemon: process.pid, ...fields })}\n`,
    );
}

if (trace) {
  const time = performance.now();
  let previous = time;
  setInterval(() => {
    const now = performance.now();
    if (now - previous > 250) record("loop", { gap: Math.round(now - previous) });
    previous = now;
  }, 100).unref();
  subscribe("child_process", (event) => {
    const { process: child } = event as { process: ChildProcess };
    const start = Date.now();
    const begin = performance.now();
    child.once("spawn", () => {
      const [exe, tool, verb] = child.spawnargs;
      if (!exe || !/(^|\/)xcrun$/.test(exe)) return;
      if (tool !== "--find" && tool !== "simctl") return;
      const spawnMs = performance.now() - begin;
      const proc = { start, pid: child.pid, tool, verb, spawnMs };
      if (tool === "--find") record("start", proc);
      child.once("exit", (code, signal) => {
        record("xcrun", {
          ...proc,
          ms: Math.round(performance.now() - begin),
          code,
          signal,
          killed: child.killed,
        });
      });
    });
  });
}
