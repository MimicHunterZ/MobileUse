import { afterAll, beforeAll, expect, it } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { checkHistory, history } from "../shared/logs.ts";
import { build, device, launch, sim } from "./host.ts";

let app: string;
let cli: MobileUse;
beforeAll(() => {
  const host = build("Console", "control");
  app = host.bundle;
  sim("install", device, host.app);
  cli = createMobileUse();
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
});
afterAll(() => cli?.close());

function platform(pid: number) {
  return sim(
    "spawn",
    device,
    "log",
    "show",
    "--style",
    "ndjson",
    "--last",
    "2m",
    "--predicate",
    `processID == ${pid} AND subsystem == "org.example.console"`,
  );
}

it("maps a terminated no-SDK host by executable path and preserves its category and sender", async () => {
  const pid = launch(device, app, []);
  await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`Console-${pid} error`);
  sim("terminate", device, app);
  const row = checkHistory(cli, app, pid);
  expect(row).toMatchObject({
    source: "oslog",
    nativeLevel: "Error",
    category: "Auth",
    subsystem: "org.example.console",
    process: "Host",
    library: "Host",
  });
  expect(platform(pid)).toContain(JSON.stringify(row?.message));
  expect(history(cli, "--app", "org.example.console", "--text", `Console-${pid}`)).toEqual([]);
  expect(history(cli, "--since", "30s", "--process", "SpringBoard").length).toBeGreaterThan(0);
});
