import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "vitest";
import { one, run } from "./fixture.ts";

test("the same simulator app and reference survive an idle heartbeat timeout window", async () => {
  await run("Demo", ["-scenario", "uikit"], async ({ mobileuse, query }) => {
    const before = mobileuse("daemon", "status");
    const button = one<{ ref: string }>(query("find", "--id", "save").matches);
    await sleep(16_000);
    expect(mobileuse("daemon", "status")).toMatchObject({ pid: before.pid, apps: before.apps });
    expect(before.apps).toBeGreaterThan(0);
    expect(query("tree", button.ref, "--format", "json").tree).toMatchObject([
      { id: Number(button.ref.slice(1)), testId: "save" },
    ]);
  });
});
