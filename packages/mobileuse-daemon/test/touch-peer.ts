import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { TouchPlan } from "../src/input/touch-plan.ts";

const [, , transport, id] = process.argv;
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const log = (event: string) => appendFileSync("events", `${event}\n`);
let sequence = 0;
log("start");
for (;;) {
  const next = await lines.next();
  if (next.done) break;
  const plan: TouchPlan & { id: number } = JSON.parse(next.value);
  if (plan.id !== ++sequence) throw Error("Invalid plan ID");
  const reply = (value: string) => console.log(`${sequence} ${value}`);
  log("ready");
  if (existsSync("wrong-id")) {
    console.log(`${sequence + 1} ready`);
    continue;
  }
  process.stdout.write(`${sequence} rea`);
  await sleep(1);
  console.log("dy");
  const go = await lines.next();
  if (go.done) break;
  if (!go.value.startsWith(`${sequence} continue `)) throw Error("Missing permission");
  appendFileSync("transports", `${transport} ${id}\n`);
  appendFileSync("submissions", `${JSON.stringify(plan)}\0`);
  log("continue");
  for (const [index, frame] of plan.frames.entries()) {
    if (plan.action === "doubletap" && index === 2) {
      reply("next");
      if ((await lines.next()).value !== `${sequence} next`) {
        while (existsSync("exit")) await sleep(10);
        process.exit(0);
      }
      log("next");
      if (existsSync("lost-second")) process.exit(0);
    }
    if (frame.segments.length) {
      const segment = frame.segments[0];
      reply(`contacts ${JSON.stringify([100 + index, segment?.slice(0, 3)])}`);
      if (existsSync("swipe")) {
        writeFileSync("waiting", "");
        while (existsSync("swipe")) await sleep(10);
        reply("released");
        process.exit(0);
      }
    }
    if (frame.up.length) reply("idle");
    reply(`frame ${index} ${frame.time}`);
  }
  if (existsSync("duplicate")) console.log(`${sequence} sent\n${sequence} sent`);
  else reply("sent");
}
