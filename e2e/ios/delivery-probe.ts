import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runDirectory } from "../shared/run.ts";
import { device, sim } from "./host.ts";
import type { Json } from "./nodes.ts";

const { IOS_RUNTIME } = process.env;
export const variants =
  IOS_RUNTIME === "18-5"
    ? ["swipe", "gesture"]
    : [
        "swipe",
        "gesture",
        ...["swipe", "gesture"].flatMap((name) =>
          [0, 25, 65, 110, 175, 300].map((ms) => `${name}+${ms}`),
        ),
      ];
export const firstTap = (kind: string) => kind.includes("+");
export function markRecovery(kind: string, pid: number, callbacks: string) {
  if (kind === "reset") rmSync(join(dirname(callbacks), `backlog-${pid}`), { force: true });
  const ms = Number(kind.split("+")[1]);
  if (ms > 0) writeFileSync(join(dirname(callbacks), `backlog-${pid}`), String(ms));
  return Date.now();
}
export function record(step: Json, callbacks: string, failed: boolean) {
  const file = join(dirname(callbacks), `delivery-${step.pid}`);
  console.log("recovery", JSON.stringify({ ...step, index: 0, offset: 0, collected: Date.now() }));
  if (failed) {
    try {
      sim("io", device, "screenshot", join(runDirectory(), `miss-${step.pid}.png`));
    } catch (error) {
      console.log("screenshot failure", error);
    }
  }
  if (failed || (firstTap(step.kind) ? step.action === "cancel" : step.action === "disconnect")) {
    console.log(
      failed ? "incident" : "delivery",
      step.pid,
      existsSync(file) ? readFileSync(file, "utf8") : "no-delivery",
    );
  }
}
