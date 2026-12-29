import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { expect } from "vitest";
import {
  type AndroidDevice,
  type IosDevice,
  MobileUseDaemonServer,
  resolveMobileUsePaths,
  SimctlBackend,
} from "../src/index.ts";

const run = promisify(execFile);
export const cli = join(import.meta.dirname, "../../cli/dist/bin.mjs");

export function rawLogInput(name: string, sha256: string) {
  const bytes = gunzipSync(readFileSync(join(import.meta.dirname, "fixtures", name)));
  expect(hash("sha256", bytes), name).toBe(sha256);
  return bytes;
}

// Both log demos intentionally have no SDK. Only the recorded device is
// discoverable. Use the production lock, RPC, streaming consumer and CLI.
export async function withLogCli(
  device: AndroidDevice | IosDevice,
  verify: (
    logs: (...args: string[]) => Promise<string>,
    session: { home: string; lock: string; run: (script: string) => Promise<string> },
  ) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), "mu-logs-"));
  class Simulator extends SimctlBackend {
    override ports() {
      return [];
    }
    override async listDevices() {
      return device.platform === "ios" ? [device] : [];
    }
    override async listRunningApps() {
      return new Map<number, string>();
    }
  }
  const daemon = new MobileUseDaemonServer({
    paths: resolveMobileUsePaths(home),
    ...(device.platform === "ios" && { simulators: new Simulator() }),
    backend: {
      watchDevices(publish) {
        publish(device.platform === "android" ? [device] : []);
        return { close() {} };
      },
      async listAppSockets() {
        return [];
      },
      async openForward() {
        throw new Error("Unexpected SDK connection");
      },
      async drainForwards() {},
    },
  });
  const base = { MOBILEUSE_HOME: home, PATH: "" } as const;
  async function invoke(env: NodeJS.ProcessEnv, ...args: string[]) {
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], {
      env,
      timeout: 5000,
    });
    expect(stderr).toBe("");
    return stdout;
  }
  try {
    await daemon.start();
    expect(JSON.parse(await invoke(base, "daemon", "status")).data.pid).toBe(process.pid);
    const lock = JSON.parse(await invoke(base, "lock", "-d", device.id)).data.lockId;
    try {
      await verify((...args) => invoke(base, "logs", "--lock", lock, ...args), {
        home,
        lock,
        run: (script) => invoke({ ...base, MOBILEUSE_LOCK: lock }, "run", script),
      });
    } finally {
      if (daemon.locks.getLockForDevice(device.id)) await invoke(base, "unlock", "--lock", lock);
    }
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
}
