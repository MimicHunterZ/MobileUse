import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { checkSnapshot } from "@mimichunterz/mobileuse-snapshot-test";
import { afterAll, beforeAll, expect } from "vitest";
import { createMuse, type Muse, ROOT } from "../shared/cli.ts";
import { oncePerRun } from "../shared/run.ts";
import { adb, device, startActivity } from "./device.ts";

export { adb, device, flatten, requireNode, sleep } from "./device.ts";

const APK =
  process.env.MUSE_E2E_APK ??
  join(ROOT, "demos/android/build/outputs/apk/debug/demo-app-debug.apk");
export const APP_ID = "io.github.mimichunterz.mobileuse.demo";
export function tapNode(node: RawNode): void {
  const x = Math.round(node.bounds.x + node.bounds.width / 2);
  const y = Math.round(node.bounds.y + node.bounds.height / 2);
  expect(cli("tap", `${x},${y}`, "--app", APP_ID)).toMatchObject({
    delivery: "sent",
    point: { x, y },
  });
}

let cli: Muse;
export function muse(...args: string[]) {
  return cli.raw(...args);
}
export function museJson(...args: string[]) {
  const res = muse(...args);
  if (!res.stdout) throw new Error(`muse ${args.join(" ")} exited ${res.code}: ${res.stderr}`);
  const body = JSON.parse(res.stdout);
  if (body.ok && (args[0] === "tree" || args[0] === "find")) checkSnapshot(body.data, args);
  return { code: res.code, body };
}
export function demoApp() {
  return museJson("apps", "-d", device).body.data.apps.find(
    (app: { appId: string }) => app.appId === APP_ID,
  );
}
export function tree(...args: string[]): string {
  return cli("tree", "--format", "yaml", ...args);
}
export function fullSnapshot() {
  return cli("tree", "--full", "--format", "json");
}
export function launch(extraArgs: string[] = [], activity = ".MainActivity") {
  adb(device, "shell", "am", "force-stop", APP_ID);
  return startActivity(cli, APP_ID, activity, ...extraArgs);
}
export function openScene(id: string) {
  return startActivity(
    cli,
    APP_ID,
    ".debug.CaseScenarioActivity",
    "--activity-no-animation",
    "--es",
    "scene",
    id,
  );
}
export function installDemo() {
  oncePerRun("android-installed", () => {
    if (!process.env.MUSE_E2E_APK)
      execFileSync("./gradlew", [":demo-app:assembleDebug"], {
        cwd: join(ROOT, "sdk/android"),
        stdio: "inherit",
      });
    adb(device, "shell", "am", "force-stop", APP_ID);
    adb(device, "install", "-r", APK);
  });
}

export function setupDemo() {
  beforeAll(() => {
    installDemo();
    cli = createMuse({ android: { device, app: APP_ID } });
    cli.env.MUSE_LOCK = cli("lock", "-d", device, "--note", "android e2e").lockId;
  }, 600_000);
  afterAll(() => {
    if (!cli) return;
    try {
      if (cli.env.MUSE_LOCK) cli("unlock");
    } finally {
      cli.close();
    }
  });
}
