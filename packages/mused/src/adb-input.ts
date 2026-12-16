import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { InputResult, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { InputBackend, InputScreen, InputWindow } from "./input-router.ts";
import type { ConnectedApp } from "./registry.ts";

const exec = promisify(execFile);
const FLAG_NOT_FOCUSABLE = 0x8;
const FLAG_NOT_TOUCHABLE = 0x10;
const FLAG_NOT_TOUCH_MODAL = 0x20;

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

function inputRects(raw: string): Rect[] {
  if (raw === "<empty>") return [];
  const rect = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/g;
  if (!raw || raw.replace(rect, "").replace(/[ ,|]/g, "")) {
    throw new RpcProtocolError("UNSUPPORTED", "Cannot resolve Android input region");
  }
  return Array.from(raw.matchAll(rect), (m) => {
    const x = Number(m[1]);
    const y = Number(m[2]);
    return { x, y, width: Number(m[3]) - x, height: Number(m[4]) - y };
  });
}

function focusedModal(window: string): boolean {
  // Older InputDispatcher dumps add FLAG_NOT_TOUCH_MODAL after expanding the touch region.
  const flags = /\bfl=#([\da-f]+)/i.exec(window)?.[1];
  if (flags) {
    const blocking = FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCHABLE | FLAG_NOT_TOUCH_MODAL;
    return (Number.parseInt(flags, 16) & blocking) === 0;
  }
  const declared = /^\s*fl=(.*)$/m.exec(window)?.[1];
  return (
    declared !== undefined && !/\b(?:NOT_TOUCH_MODAL|NOT_FOCUSABLE|NOT_TOUCHABLE)\b/.test(declared)
  );
}

function focusedWindow(dump: string) {
  const id = /^\s*mCurrentFocus=Window\{(\w+)\b/m.exec(dump)?.[1];
  const window =
    id === undefined
      ? undefined
      : dump
          .split(/^\s*Window #\d+ Window\{/m)
          .slice(1)
          .find((entry) => entry.startsWith(`${id} `));
  return { id, window };
}

export function inputWindows(dump: string, pid: number) {
  const systemRegions: Rect[] = [];
  const appWindows: InputWindow[] = [];
  const { id: focus, window: focused } = focusedWindow(dump);
  for (const line of dump.split("\n")) {
    if (
      !/\bdisplayId=0,/.test(line) ||
      /visible=false|NOT_VISIBLE|NO_INPUT_CHANNEL|\bSPY\b/.test(line)
    )
      continue;
    const name = /^\s*\d+: name=(?:'Window\{)?([\da-f]+) (?:u\d+ )?([^,}]+)/.exec(line);
    if (!name) continue;
    const flags = Number(/\bflags=(0x[\da-f]+)/.exec(line)?.[1] ?? 0);
    const bar = /^(?:StatusBar|NavigationBar\d*)$/.test(name[2] ?? "");
    if (!bar && Number(/\bownerPid=(\d+)/.exec(line)?.[1]) !== pid) continue;
    const disabled = (flags & FLAG_NOT_TOUCHABLE) !== 0 || /\bNOT_TOUCHABLE\b/.test(line);
    const regions = disabled
      ? []
      : inputRects(/touchableRegion=(.*?), (?:ownerPid|inputFeatures)=/.exec(line)?.[1] ?? "");
    if (bar) {
      systemRegions.push(...regions);
      continue;
    }
    const frame = inputRects(/ frame=(.*?), (?:scale|globalScale)=/.exec(line)?.[1] ?? "")[0];
    if (!frame || !name[1]) throw new RpcProtocolError("UNSUPPORTED", "Missing input window frame");
    const modal = focus === name[1] && !disabled && focusedModal(focused ?? "");
    appWindows.push({ id: name[1], frame, regions, modal });
  }
  return { systemRegions, appWindows };
}

function checkFocus(dump: string, app: ConnectedApp): void {
  const { window } = focusedWindow(dump);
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
    readRegions: boolean,
  ): Promise<InputScreen> {
    const command = readRegions
      ? "dumpsys window -a && dumpsys display && dumpsys input"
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
    return {
      ...viewport(stdout),
      ...(readRegions &&
        app && {
          imeRegions: keyboardRegions(stdout),
          ...inputWindows(stdout, app.pid),
        }),
    };
  }

  public quantize(point: Point): Point {
    // Android's input command parses coordinates as floats.
    return { x: Math.fround(point.x), y: Math.fround(point.y) };
  }

  public tap(
    device: DiscoveredDevice,
    { x, y }: Point,
    { width, height }: InputScreen,
    timeout: number,
    onSubmit: () => void,
  ): Promise<InputResult> {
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
