import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "vitest";
import { build, device, sim } from "./host.ts";

async function check(host: string, bundle: string, override?: string) {
  const child = spawn(
    "xcrun",
    ["simctl", "launch", "--terminate-running-process", "--console", device, bundle],
    { env: { ...process.env, SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG: override }, timeout: 120_000 },
  );
  let data = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const read = (chunk: Buffer) => {
        data += chunk.toString();
        if (/startup mask=\S+ roots=\d+\r?\n/.test(data)) resolve();
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("error", reject);
      child.once("close", (code, signal) =>
        reject(
          new Error(`${host} exited before startup (code ${code}, signal ${signal})\n${data}`),
        ),
      );
    });
    const result = /startup mask=(\S+) roots=(\d+)/.exec(data);
    assert(result);
    assert.equal(result[1], override ?? "511");
    assert.equal(Number(result[2]) > 0, host !== "UIKit" && override !== "0");
  } finally {
    sim("terminate", device, bundle);
  }
}
test.each(["UIKit", "SwiftUI", "Mixed"])(
  "%s link and startup",
  async (host) => {
    build(host, "control");
    build(host, "release");
    const { app, bundle } = build(host, "debug", true);
    sim("install", device, app);
    await check(host, bundle);
    if (host === "SwiftUI") {
      await check(host, bundle, "0");
      await check(host, bundle, "63");
    }
  },
  600000,
);
