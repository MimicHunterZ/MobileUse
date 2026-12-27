import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { history, listen } from "../shared/logs.ts";
import { shell, simctl } from "./build.ts";
import { app, catalog, device, ios, launch, mobileuse, target } from "./fixture.ts";

afterAll(() => mobileuse?.close());

it("reads a Flutter host through the same platform history", async () => {
  const scene = catalog.find((entry) => entry.id === "hybrid");
  if (!scene) throw new Error("Missing hybrid scene");
  const pid = await launch(scene);
  const text = randomUUID();
  const stream = listen(mobileuse, ...target, "--text", text, "--timeout", "45s");
  await stream.ready();
  const expression = ios ? `NSLog("${text}")` : `android.util.Log.i("FlutterHost", "${text}")`;
  mobileuse("eval", ...target, "--runtime", "native", "--timeout", "30s", expression);
  await expect
    .poll(() => stream.records, { timeout: 5000 })
    .toContainEqual(expect.objectContaining({ pid, app, message: text }));
  stream.child.kill();
  await stream.closed;
  const sample = () =>
    ios
      ? simctl(
          "spawn",
          device,
          "log",
          "show",
          "--last",
          "2m",
          "--style",
          "ndjson",
          "--predicate",
          `processID == ${pid} AND eventMessage CONTAINS "${text}"`,
        )
      : shell("logcat", "-d", "-v", "raw", "-s", "FlutterHost:I");
  await expect.poll(sample, { timeout: 15000 }).toContain(text);
  expect(history(mobileuse, ...target, "--since", "2m", "--text", text)).toContainEqual(
    expect.objectContaining({ source: ios ? "oslog" : "logcat", pid, app, message: text }),
  );
});
