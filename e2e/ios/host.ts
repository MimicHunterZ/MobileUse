import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import type { MobileUse } from "../shared/cli.ts";
import { oncePerRun, runDirectory, selectedDevice } from "../shared/run.ts";
import { measure, startPhase } from "../shared/timing.ts";
import { build, output } from "./build.ts";

export { build, output };

const { MOBILEUSE_E2E_IOS_SETUP } = process.env;
export const device = selectedDevice();
export function sim(...args: string[]) {
  return output("xcrun", "simctl", ...args);
}
export function install(device: string, host: string) {
  const product = build(host);
  // Only Geometry spans the input and reboot batches on the same simulator.
  oncePerRun(
    `install-${device}-${host}`,
    () => sim("install", device, product.app),
    host === "Geometry" ? MOBILEUSE_E2E_IOS_SETUP : undefined,
  );
  return product;
}
export function launch(device: string, bundle: string, args: string[], mask?: number) {
  const env = { ...process.env, SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG: mask?.toString() };
  const result = measure(runDirectory(), `launch ${bundle}`, () =>
    execFileSync(
      "xcrun",
      ["simctl", "launch", "--terminate-running-process", device, bundle, ...args],
      { env, encoding: "utf8" },
    ).trim(),
  );
  const [id, pid] = result.split(": ");
  assert.equal(id, bundle);
  assert(Number(pid) > 0);
  return Number(pid);
}
export interface AppEntry {
  target: string;
  deviceId: string;
  appId: string;
  name: string;
  version: string;
  pid: number;
  platform: string;
  foreground: boolean;
  modules: string[];
}

export async function waitApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: number,
  foreground?: boolean,
): Promise<AppEntry>;
export async function waitApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: null,
  foreground?: boolean,
): Promise<undefined>;
export async function waitApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: number | null,
  foreground = true,
): Promise<AppEntry | undefined> {
  const finished = startPhase(runDirectory(), pid === null ? "wait for exit" : "wait for app");
  try {
    const entry = await discoverApp(mobileuse, device, bundle, pid, foreground);
    finished(true);
    return entry;
  } catch (error) {
    finished(false);
    throw error;
  }
}
async function discoverApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: number | null,
  foreground: boolean,
) {
  for (const deadline = Date.now() + 60000; ; ) {
    const result = mobileuse.raw("apps", "-d", device, "--timeout", "30s");
    let apps: AppEntry[] = [];
    if (result.code === 0) {
      const body = JSON.parse(result.stdout) as { ok: boolean; data: { apps: AppEntry[] } };
      assert.equal(body.ok, true, result.stdout);
      apps = body.data.apps.filter((a) => a.appId === bundle);
      if (pid === null && !apps.length) return;
      if (pid !== null && apps.length) {
        assert.equal(apps.length, 1);
        const [app] = apps;
        assert(app);
        assert.equal(app.pid, pid);
        assert.equal(app.deviceId, device);
        assert.equal(app.platform, "ios");
        assert.equal(app.target, `${device}/${bundle}`);
        if (app.foreground === foreground) return app;
      }
    } else {
      const body =
        result.code === 7
          ? (JSON.parse(result.stdout) as { error?: { code?: string } })
          : undefined;
      if (body?.error?.code !== "TIMEOUT") {
        throw new Error(
          `mobileuse apps -d ${device} exited ${result.code}, expected 0\n${result.stderr}\n${result.stdout}`,
        );
      }
    }
    assert(
      Date.now() < deadline,
      JSON.stringify({ device, bundle, pid, foreground, apps, code: result.code }),
    );
    await sleep(250);
  }
}
