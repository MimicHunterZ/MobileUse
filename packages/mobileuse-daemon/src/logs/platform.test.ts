import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { lineBatches, output, readChunks } from "./platform.ts";

it.runIf(process.platform === "darwin")(
  "preserves cancellation while writing a large plist",
  async () => {
    const controller = new AbortController();
    const reason = new Error("Query cancelled");
    const input = JSON.stringify({ value: "a".repeat(1024 * 1024) });
    const convert = () =>
      output("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], controller.signal, input);
    expect(JSON.parse(await convert())).toEqual(JSON.parse(input));
    const pending = convert();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  },
);

async function collect(batches: AsyncIterable<string[]>) {
  const lines: string[] = [];
  for await (const batch of batches) lines.push(...batch);
  return lines;
}

it("preserves a leading U+FEFF in both application streams, including a long first line", async () => {
  const script = String.raw`
    for (const stream of [process.stdout, process.stderr]) {
      stream.write("\uFEFF" + "x".repeat(2_100_000) + "\n\uFEFFtail");
    }
  `;
  const child = spawn(process.execPath, ["-e", script]);
  const [closed, stdout, stderr] = await Promise.all([
    once(child, "close"),
    collect(lineBatches(child.stdout, "console")),
    collect(lineBatches(child.stderr, "console")),
  ]);
  expect(closed).toEqual([0, null]);
  const expected = [`\uFEFF${"x".repeat(2_100_000)}`, "\uFEFFtail"];
  expect(stdout).toEqual(expected);
  expect(stderr).toEqual(expected);
});

it("removes the UTF-8 byte order mark before the first system log object", async () => {
  const script = String.raw`process.stdout.write('\uFEFF{"eventType":"logEvent"}\n')`;
  const child = readChunks(process.execPath, ["-e", script], new AbortController().signal);
  const rows = await collect(lineBatches(child, "ndjson"));
  expect(rows).toEqual(['{"eventType":"logEvent"}']);
});
