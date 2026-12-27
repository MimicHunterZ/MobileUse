import { afterAll, beforeAll, expect, it } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { checkCleanup, checkHistory, history, listen } from "../shared/logs.ts";
import { build, device, launch, output, sim } from "./host.ts";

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

it("delivers the HOME background callback after readiness without replaying startup", async () => {
  const pid = launch(device, app, []);
  try {
    const token = `Console-${pid}`;
    await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`${token} notice`);
    const trial = listen(cli, "--app", app, "--tag", "Login", "--text", token);
    await trial.ready();
    expect(cli("key", "HOME")).toMatchObject({ delivery: "sent" });
    await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`${token} background`);
    await expect
      .poll(() => trial.records, { timeout: 5000 })
      .toMatchObject([{ app, pid, tag: "Login", message: `${token} background` }]);
  } finally {
    sim("terminate", device, app);
  }
});

it("reaps log stream for busy or idle timeouts, cancellation, pipe closure and unlock", async () => {
  await checkCleanup(cli, device, () =>
    output("ps", "-axo", "pid,command")
      .split("\n")
      .flatMap((line) =>
        line.includes("log stream --style ndjson") ? (line.trim().split(" ")[0] ?? []) : [],
      ),
  );
});

it("honors the command deadline when a downstream reader does not drain stdout", async () => {
  const child = cli.start("logs", "--timeout", "2s");
  let received = false;
  child.stdout.once("readable", () => {
    received = child.stdout.readableLength > 0;
  });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors += chunk;
  });
  try {
    await expect.poll(() => child.exitCode, { timeout: 5000 }).toBe(7);
    expect(errors).toContain('"TIMEOUT"');
    expect(received).toBe(true);
  } finally {
    child.stdout.destroy();
    child.kill();
  }
});
