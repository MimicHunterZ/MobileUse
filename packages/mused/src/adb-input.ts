import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { InputResult, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { InputBackend, InputScreen } from "./input-router.ts";
import type { ConnectedApp } from "./registry.ts";

const exec = promisify(execFile);

function selector(device: DiscoveredDevice) {
  return device.transportId ? ["-t", device.transportId] : ["-s", device.id];
}

function viewport(dump: string): InputScreen {
  const match =
    /DisplayViewport\{[^}]*\bvalid=true,[^}]*\bdisplayId=0,[^}]*\borientation=(\d+),[^}]*\blogicalFrame=Rect\(0, 0 - (\d+), (\d+)\)/.exec(
      dump,
    );
  if (!match || !Number(match[2]) || !Number(match[3])) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "Cannot determine the Android default display viewport",
    );
  }
  return { rotation: Number(match[1]) * 90, width: Number(match[2]), height: Number(match[3]) };
}

function checkFocus(dump: string, app: ConnectedApp): void {
  const focus = /^\s*mCurrentFocus=Window\{(\w+)\b/m.exec(dump)?.[1];
  const window =
    focus &&
    dump
      .split(/^\s*Window #\d+ Window\{/m)
      .slice(1)
      .find((entry) => entry.startsWith(`${focus} `));
  if (
    !window ||
    !/\bmDisplayId=0\b/.test(window) ||
    Number(/\bmSession=Session\{\w+ (\d+):/.exec(window)?.[1]) !== app.pid ||
    /\bmOwnerUid=\d+ .*?\bpackage=(\S+)/.exec(window)?.[1] !== app.appId
  ) {
    throw new RpcProtocolError(
      "APP_NOT_FOREGROUND",
      `No focused window for ${app.appId}:${app.pid}`,
    );
  }
}

function adbError(err: NodeJS.ErrnoException): RpcProtocolError {
  if (err.code === "ENOENT") return new RpcProtocolError("UNSUPPORTED", "adb is unavailable");
  const code = /device .*not found|device offline|unauthorized|closed/.test(err.message)
    ? "DISCONNECTED"
    : "INTERNAL";
  return new RpcProtocolError(code, err.message);
}

export class AdbInput implements InputBackend {
  public readonly platform = "android";

  constructor(private readonly adbPath: string) {}

  public async screen(
    device: DiscoveredDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
  ): Promise<InputScreen> {
    const command = app ? "dumpsys window && dumpsys display" : "dumpsys display";
    const { stdout } = await exec(this.adbPath, [...selector(device), "shell", command], {
      signal,
      maxBuffer: Infinity,
    }).catch((err) => {
      signal.throwIfAborted();
      throw adbError(err);
    });
    if (app) checkFocus(stdout, app);
    return viewport(stdout);
  }

  public tap(
    device: DiscoveredDevice,
    target: Point,
    { width, height }: InputScreen,
    timeout: number,
    onSubmit: () => void,
  ): Promise<InputResult> {
    // Android's input command parses the coordinates as floats.
    const x = Math.fround(target.x);
    const y = Math.fround(target.y);
    if (x >= width || y >= height) {
      throw new RpcProtocolError("INVALID_ARGS", `Tap outside ${width}x${height} display`);
    }
    const args = [...selector(device), "shell", "input", "tap", String(x), String(y)];
    const submission = exec(this.adbPath, args, { timeout });
    if (submission.child.pid !== undefined) onSubmit();
    return submission.then(
      ({ stderr }) => {
        if (stderr.trim()) throw new RpcProtocolError("INTERNAL", stderr.trim());
        return { deviceId: device.id, via: "adb", delivery: "sent", point: { x, y } };
      },
      (error) => {
        if (error.killed) throw new RpcProtocolError("TIMEOUT", "adb tap timed out");
        throw adbError(error);
      },
    );
  }
}
