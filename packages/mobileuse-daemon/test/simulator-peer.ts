import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { TouchPlan } from "../src/input/touch-plan.ts";

const [, , log, via, scenario] = process.argv;
if (!log) throw Error("Missing protocol journal");
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
async function read() {
  const line = await lines.next();
  if (line.done) return;
  appendFileSync(log as string, `${line.value}\n`);
  return line.value;
}

let plan: TouchPlan | undefined;
for (;;) {
  const line = await read();
  if (!line) break;
  if (line === "screen") console.log("100 200 90");
  else if (line.startsWith("release tracks ")) console.log("released");
  else if (line.startsWith("plan ")) {
    plan = JSON.parse(line.slice(5));
    console.log(`ready ${via}`);
  } else if (plan && /^gesture 100 200 90 \d+$/.test(line)) {
    for (const [index, frame] of plan.frames.entries()) {
      if (plan.action === "doubletap" && index === 2) {
        console.log("ready");
        if ((await read()) !== "continue") process.exit(0);
      }
      if (frame.segments.length) {
        console.log(
          via === "dtuhid" ? "contacts dtuhid" : "contacts tracks 12345 0 [[0,0.125,0.25]]",
        );
        if (scenario === "crash") {
          input.close();
          process.stdin.unref();
          break;
        }
      }
      if (frame.up.length) console.log("idle");
      console.log(`frame ${index} ${frame.time}`);
      if (scenario === "hold") {
        if ((await read()) !== undefined) throw Error("Expected EOF");
        console.log("released");
        break;
      }
    }
    if (scenario === "crash" || scenario === "hold") break;
    console.log("sent");
    plan = undefined;
  } else throw Error(`Unexpected command ${line}`);
}
