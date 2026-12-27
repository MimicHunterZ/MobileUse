import { expect, it } from "vitest";
import { output } from "./platform.ts";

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
