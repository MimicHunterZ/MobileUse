import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { InputResult, Point, Rect } from "@mimichunterz/mobileuse-protocol";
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

export function keyboardRegions(dump: string): Rect[] {
  const regions: Rect[] = [];
  for (const window of dump.split(/^\s*Window #\d+ Window\{/m).slice(1)) {
    if (
      !/\bmDisplayId=0\b/.test(window) ||
      !/\bmIsImWindow=true\b/.test(window) ||
      !/\bmHasSurface=true\b/.test(window) ||
      !/\bshown=true\b/.test(window)
    )
      continue;
    const raw = /touchable region=SkRegion\((.*)\)/.exec(window)?.[1];
    if (raw === undefined) {
      throw new RpcProtocolError("UNSUPPORTED", "Missing input method touch region");
    }
    if (raw === "") continue;
    const rect = /\((-?\d+),(-?\d+),(-?\d+),(-?\d+)\)/g;
    if (raw.replace(rect, "").trim()) {
      throw new RpcProtocolError("UNSUPPORTED", "Cannot resolve the input method touch region");
    }
    for (const match of raw.matchAll(rect)) {
      const x = Number(match[1]);
      const y = Number(match[2]);
      const width = Number(match[3]) - x;
      const height = Number(match[4]) - y;
      if (width <= 0 || height <= 0) {
        throw new RpcProtocolError("UNSUPPORTED", "Invalid input method bounds");
      }
      regions.push({ x, y, width, height });
    }
  }
  return regions;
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
    readKeyboard: boolean,
  ): Promise<InputScreen> {
    const command = readKeyboard
      ? "dumpsys window -a && dumpsys display"
      : app
        ? "dumpsys window && dumpsys display"
        : "dumpsys display";
    const { stdout } = await exec(this.adbPath, [...selector(device), "shell", command], {
      signal,
      maxBuffer: Infinity,
    }).catch((err) => {
      signal.throwIfAborted();
      throw adbError(err);
    });
    if (app) checkFocus(stdout, app);
    return { ...viewport(stdout), ...(readKeyboard && { imeRegions: keyboardRegions(stdout) }) };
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
