import type { LogsResult } from "@mimichunterz/mobileuse-protocol";
import { assert, expect, onTestFinished } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { APP_ID, adb, device } from "./demo.ts";
import { startActivity } from "./device.ts";

export const secondaryProcess = `${APP_ID}:logs`;
export const target = ["--app", APP_ID];
export const callbacks = ["--tag", "TapCase", "--text", "call submit:"];

export async function launch(cli: MobileUse) {
  adb(device, "shell", "am", "force-stop", APP_ID);
  await startActivity(cli, APP_ID, ".debug.TapAreaActivity", "--es", "scene", "keys");
  return Number(adb(device, "shell", "pidof", APP_ID));
}

export function launchSecondary() {
  adb(
    device,
    "shell",
    "am",
    "start",
    "-W",
    "-n",
    `${APP_ID}/.debug.SecondaryTapActivity`,
    "--es",
    "scene",
    "keys",
  );
  return Number(adb(device, "shell", "pidof", secondaryProcess));
}

export async function setup(...options: string[]) {
  const cli = createMobileUse({ android: { device, app: [APP_ID, secondaryProcess] } });
  onTestFinished(() => cli.close());
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device, ...options).lockId;
  onTestFinished(() => {
    adb(device, "shell", "am", "force-stop", APP_ID);
  });
  const pid = await launch(cli);
  return { cli, pid };
}

export function submitDraft(cli: MobileUse, pid: number) {
  const app = `${APP_ID}:${pid}`;
  const ready = cli("logs", "--mark", "--app", app);
  expect(ready.state).toBe("active");
  const after = ["--after", ready.endCursor];
  const sessionId = ready.sources[0].sessionId;
  cli("key", "ENTER", "--app", app);
  const { entries } = cli("logs", ...after, ...callbacks, "--wait", "5s");
  expect(entries).toMatchObject([
    { source: "app", appId: APP_ID, pid, sessionId, message: "call submit:Draft" },
  ]);
  return { app, after, sessionId, entries };
}

export function stopDemoAndCheckSystem(
  cli: MobileUse,
  pid: number,
  command: "force-stop" | "crash",
) {
  const server = Number(adb(device, "shell", "pidof", "system_server"));
  const { state, endCursor } = cli("logs", "--mark", "--app", `${APP_ID}:${pid}`);
  expect(state).toBe("active");
  adb(device, "shell", "am", command, APP_ID);

  const event =
    command === "force-stop"
      ? `Killing ${pid}:${APP_ID}/`
      : `Process ${APP_ID} (pid ${pid}) has died`;
  const page: LogsResult = cli(
    "logs",
    "--after",
    endCursor,
    "--scope",
    "system",
    "--tag",
    "ActivityManager",
    "--text",
    event,
    "--wait",
    "5s",
  );
  const record = page.entries.find((row) => row.source === "system" && row.pid === server);
  assert(record, `Missing system_server event: ${event}`);
  const raw = adb(
    device,
    "logcat",
    "-b",
    "system",
    "-b",
    "main",
    "-d",
    "-v",
    "raw",
    `--pid=${server}`,
    "-s",
    "ActivityManager:V",
  );
  expect(raw.split(/\r?\n/)).toContain(record.message);
  return endCursor;
}
