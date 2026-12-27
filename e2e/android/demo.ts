import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { afterAll, beforeAll, expect } from "vitest";
import {
  createMobileUse,
  jsonInputArgs,
  type MobileUse,
  parseMobileUseJson,
  ROOT,
} from "../shared/cli.ts";
import { oncePerRun } from "../shared/run.ts";
import { adb, device, startActivity } from "./device.ts";

export { adb, device, flatten, requireNode, sleep } from "./device.ts";

const { MOBILEUSE_E2E_APK } = process.env;
const APK =
  MOBILEUSE_E2E_APK ?? join(ROOT, "demos/android/build/outputs/apk/debug/demo-app-debug.apk");
export const APP_ID = "io.github.mimichunterz.mobileuse.demo";
export function tapNode(node: RawNode): void {
  const x = Math.round(node.bounds.x + node.bounds.width / 2);
  const y = Math.round(node.bounds.y + node.bounds.height / 2);
  expect(cli("tap", `${x},${y}`, "--app", APP_ID)).toMatchObject({
    delivery: "sent",
    point: { x, y },
  });
}

export let cli: MobileUse;
export function mobileuse(...args: string[]) {
  return cli.raw(...args);
}
export function mobileuseJson(...args: string[]) {
  const res = mobileuse(...jsonInputArgs(args));
  if (!res.stdout) throw new Error(`mobileuse ${args.join(" ")} exited ${res.code}: ${res.stderr}`);
  return { code: res.code, ...parseMobileUseJson(res.stdout, args) };
}
export function demoApp() {
  return mobileuseJson("apps", "-d", device).body.data.apps.find(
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
    if (!MOBILEUSE_E2E_APK)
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
    cli = createMobileUse({ android: { device, app: APP_ID } });
    cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device, "--note", "android e2e").lockId;
  }, 600_000);
  afterAll(() => {
    if (!cli) return;
    try {
      if (cli.env.MOBILEUSE_LOCK) cli("unlock");
    } finally {
      cli.close();
    }
  });
}
