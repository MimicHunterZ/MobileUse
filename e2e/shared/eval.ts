import { once } from "node:events";
import { expect, onTestFinished, vi } from "vitest";
import type { MobileUse } from "./cli.ts";

export async function observeSuspendedEval(
  child: ReturnType<MobileUse["start"]>,
  started: () => boolean,
  timeout = 30_000,
) {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const closed = once(child, "close");
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  onTestFinished(async () => {
    if (!exited()) child.kill();
    await closed;
  });

  const state = await vi.waitUntil(() => (started() ? "started" : exited() && "closed"), {
    timeout,
  });
  if (state === "closed") {
    await closed;
    throw new Error(`Eval exited before the application signalled execution: ${stdout} ${stderr}`);
  }
  return {
    async expectInterrupted(reason: string) {
      await closed;
      expect(JSON.parse(stdout).error).toMatchObject({
        code: reason,
        data: { execution: "unknown" },
      });
    },
  };
}

export function relock(cli: MobileUse, device: string) {
  cli("unlock");
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
}
