import { randomUUID } from "node:crypto";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { APP_ID, adb, installDemo } from "../android/demo.ts";
import { device, startActivity } from "../android/device.ts";
import { sim, waitApp } from "../ios/host.ts";
import { createMobileUse } from "../shared/cli.ts";
import { app, install, ios, shell } from "./build.ts";

beforeAll(() => {
  install();
  if (!ios) installDemo();
}, 600_000);

it("reads host logs, iOS standard streams and Android device records from Flutter", async () => {
  const cli = createMobileUse(ios ? {} : { android: { device, app: [app, APP_ID] } });
  onTestFinished(() => cli.close());
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
  let pid: number;
  if (ios) {
    pid = cli("logs", "--launch", app).launched.pid;
    onTestFinished(() => {
      sim("terminate", device, app);
    });
    await waitApp(cli, device, app, pid);
  } else {
    shell("am", "force-stop", app);
    onTestFinished(() => {
      shell("am", "force-stop", app);
    });
    await startActivity(cli, app, ".MainActivity", "--es", "scene", "hybrid");
    pid = Number(shell("pidof", app));
  }

  const target = ["--app", app];
  const ready = cli("logs", "--mark", ...target);
  expect(ready.state).toBe("active");
  const text = randomUUID();
  const expression = ios ? `NSLog("${text}")` : `android.util.Log.i("FlutterHost", "${text}")`;
  cli("eval", ...target, "--runtime", "native", "--timeout", "30s", expression);
  const after = ["--after", ready.endCursor];
  const native = ios ? ["--filter", "type:notice"] : [];
  const page = cli("logs", ...after, ...native, "--text", text, "--wait", "5s");
  expect(page.entries).toMatchObject([
    {
      source: "app",
      pid,
      appId: app,
      sessionId: ready.sources[0].sessionId,
      message: text,
    },
  ]);
  if (ios) {
    const id = randomUUID();
    cli(
      "eval",
      ...target,
      "--runtime",
      "flutter",
      "--library",
      "main.dart",
      "--timeout",
      "30s",
      `stdout.writeln("out-${id}"); stderr.writeln("err-${id}"); return true;`,
    );
    for (const [stdio, label] of [
      ["stdout", "out"],
      ["stderr", "err"],
    ]) {
      const result = cli(
        "logs",
        ...after,
        "--filter",
        `type:stdio category:${stdio}`,
        "--text",
        id,
        "--wait",
        "5s",
      );
      expect(result.entries).toMatchObject([
        {
          appId: app,
          pid,
          sessionId: ready.sources[0].sessionId,
          stdio,
          message: `${label}-${id}`,
        },
      ]);
    }
    return;
  }

  shell("am", "force-stop", APP_ID);
  onTestFinished(() => {
    shell("am", "force-stop", APP_ID);
  });
  await startActivity(cli, APP_ID, ".debug.TapAreaActivity", "--es", "scene", "keys");
  const otherPid = shell("pidof", APP_ID);
  expect(cli("key", "ENTER")).not.toHaveProperty("logs");
  await expect
    .poll(() => adb(device, "logcat", "-d", "-v", "raw", `--pid=${otherPid}`, "-s", "TapCase:I"))
    .toContain("call submit:Draft");
  const callbacks = ["--tag", "TapCase", "--text", "call submit:"];
  const before = cli(
    "logs",
    ...after,
    ...callbacks,
    "--scope",
    "all",
    "--filter",
    `package=:${APP_ID}`,
    "--wait",
    "5s",
  );
  expect(before.entries).toMatchObject([
    { pid: Number(otherPid), appId: APP_ID, message: "call submit:Draft" },
  ]);
  expect(before.entries[0]).not.toHaveProperty("sessionId");
  const other = ["--app", APP_ID];
  expect(cli("logs", "--mark", ...other).state).toBe("active");
  cli("key", "DELETE", ...other);
  cli("key", "ENTER", ...other);
  const all = cli(
    "logs",
    "--after",
    before.endCursor,
    ...callbacks,
    "--scope",
    "all",
    "--wait",
    "5s",
  );
  expect(all.entries).toMatchObject([
    {
      source: "app",
      pid: Number(otherPid),
      appId: APP_ID,
      message: "call submit:Draf",
    },
  ]);
  expect(cli("logs", ...after, ...callbacks).entries).toEqual([]);
  expect(cli("logs", ...after, "--text", text).entries).toEqual(page.entries);
}, 120_000);
