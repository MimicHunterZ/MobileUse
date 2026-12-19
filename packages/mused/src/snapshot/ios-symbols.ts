import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { LocateResult } from "@mimichunterz/mobileuse-protocol";

const exec = promisify(execFile);

export async function symbolizeCreation(
  pid: number,
  addresses: string[],
  signal: AbortSignal,
): Promise<LocateResult["location"]> {
  let output: string;
  try {
    // Resolve against the connected process, including its loaded .debug.dylib and frameworks.
    const result = await exec("xcrun", ["atos", "-p", String(pid), "-fullPath", ...addresses], {
      signal,
      maxBuffer: Number.POSITIVE_INFINITY,
    });
    output = result.stdout;
  } catch {
    signal.throwIfAborted();
    return { kind: "unavailable", reason: "Could not symbolicate the simulator process with atos" };
  }
  const calls = [];
  for (const frame of output.split("\n")) {
    const match = /^(.+) \(in .+?\) \((.+):(\d+)\)$/.exec(frame);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    const line = Number(match[3]);
    if (Number.isSafeInteger(line) && line > 0)
      calls.push({ sourcePath: match[2], line, symbol: match[1] });
  }
  return calls.length
    ? { kind: "uiKit", resolution: "live", calls }
    : {
        kind: "unavailable",
        reason: "No source lines in the UIKit creation stack. Check Debug symbols.",
      };
}
