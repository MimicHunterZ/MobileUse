import type { DeviceKey, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";
import { adbError, adbShell } from "./adb-shell.ts";
import { TouchSession, touchDisconnected } from "./adb-touch.ts";
import type { GestureSubmission, InputBackend, SendKey } from "./input-backend.ts";
import type { InputScreen } from "./input-display.ts";
import type { InputSubmission } from "./input-execution.ts";
import type { PointGesture } from "./input-gesture.ts";
import { pointPlan, type TouchPlan } from "./touch-plan.ts";
import type { PreparedTracks } from "./tracks.ts";

const FLAG_NOT_TOUCHABLE = 0x10;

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

function focusedWindow(dump: string) {
  const id = /^\s*mCurrentFocus=Window\{(\w+)\b/m.exec(dump)?.[1];
  if (id === undefined) return undefined;
  return dump
    .split(/^\s*Window #\d+ Window\{/m)
    .slice(1)
    .find((entry) => entry.startsWith(`${id} `));
}

function systemBarRegions(dump: string) {
  const regions: Rect[] = [];
  for (const line of dump.split("\n")) {
    if (
      !/\bdisplayId=0,/.test(line) ||
      /visible=false|NOT_VISIBLE|NO_INPUT_CHANNEL|\bSPY\b/.test(line)
    )
      continue;
    const name = /^\s*\d+: name=(?:'Window\{)?[\da-f]+ (?:u\d+ )?([^,}]+)/.exec(line)?.[1];
    if (!name || !/^(?:StatusBar|NavigationBar\d*)$/.test(name)) continue;
    const flags = Number(/\bflags=(0x[\da-f]+)/.exec(line)?.[1] ?? 0);
    if ((flags & FLAG_NOT_TOUCHABLE) !== 0 || /\bNOT_TOUCHABLE\b/.test(line)) continue;
    regions.push(
      ...inputRects(/touchableRegion=(.*?), (?:ownerPid|inputFeatures)=/.exec(line)?.[1] ?? ""),
    );
  }
  return regions;
}

type FocusOwner = Pick<ConnectedApp, "appId" | "pid">;

function checkFocus(dump: string, app: FocusOwner): void {
  const window = focusedWindow(dump);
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

interface AdbScreen extends InputScreen {
  focusOwner?: FocusOwner;
}

export function quantizeAndroidPoint(point: Point): Point {
  // MotionEvent stores coordinates as floats.
  return { x: Math.fround(point.x), y: Math.fround(point.y) };
}

export class AdbInput implements InputBackend<AndroidDevice> {
  public readonly platform = "android";
  readonly quantize = quantizeAndroidPoint;
  private readonly adbPath: string;
  private readonly helper: URL;
  private readonly touches = new Set<TouchSession>();
  private stopped = false;
  private readonly requests = new Set<Promise<number>>();

  constructor(adbPath: string, helper: URL) {
    this.helper = helper;
    this.adbPath = adbPath;
  }

  retainDevices(devices: AndroidDevice[]) {
    for (const session of this.touches) {
      const { id, transportId } = session.device;
      if (
        !devices.some((d) => d.id === id && d.state === "online" && d.transportId === transportId)
      )
        session.close();
    }
  }

  async close() {
    this.stopped = true;
    this.retainDevices([]);
    // Contact recovery can outlive the remote helper.
    await Promise.allSettled([
      ...this.requests,
      ...Array.from(this.touches, (session) => session.exited),
    ]);
  }

  private async query(device: AndroidDevice, command: string, signal: AbortSignal) {
    const { stdout } = await adbShell(this.adbPath, device, command, {
      signal,
      maxBuffer: Infinity,
    }).catch((err) => {
      signal.throwIfAborted();
      throw adbError(err);
    });
    return stdout;
  }

  public async verifyFocus(device: AndroidDevice, app: ConnectedApp, signal: AbortSignal) {
    checkFocus(await this.query(device, "dumpsys window", signal), app);
  }

  public async prepareKey(
    device: AndroidDevice,
    key: DeviceKey,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
  ): Promise<SendKey> {
    if (app) await this.verifyFocus(device, app, signal);
    const code = key === "DELETE" ? "DEL" : key;
    return (options) => this.sendKey(device, `input keyevent KEYCODE_${code}`, options);
  }

  public async screen(
    device: AndroidDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
  ): Promise<AdbScreen> {
    const dump = readRegions
      ? "dumpsys window -a && dumpsys display && dumpsys input"
      : app
        ? "dumpsys window && dumpsys display"
        : "dumpsys display";
    const stdout = await this.query(device, dump, signal);
    if (app) checkFocus(stdout, app);
    return {
      ...viewport(stdout),
      ...(app && { focusOwner: { appId: app.appId, pid: app.pid } }),
      ...(readRegions &&
        app && {
          imeRegions: keyboardRegions(stdout),
          systemRegions: systemBarRegions(stdout),
        }),
    };
  }

  public async sendTracks(
    device: AndroidDevice,
    gesture: PreparedTracks,
    _screen: InputScreen,
    options: GestureSubmission,
  ) {
    if (gesture.peak > 16)
      throw new RpcProtocolError(
        "UNSUPPORTED",
        `Android allows 16 simultaneous contacts, got ${gesture.peak}`,
      );
    const actualDurationMs = await this.sendTouch(device, gesture, options);
    return { via: "adb" as const, actualDurationMs };
  }

  public async sendPointGesture(
    device: AndroidDevice,
    gesture: PointGesture,
    screen: AdbScreen,
    options: GestureSubmission,
  ): Promise<"adb"> {
    const recheckFocus = async () => {
      if (screen.focusOwner)
        checkFocus(await this.query(device, "dumpsys window", options.signal), screen.focusOwner);
    };
    await this.sendTouch(device, pointPlan(gesture, 0), options, recheckFocus);
    return "adb";
  }

  private touchSession(device: AndroidDevice) {
    for (const session of this.touches) {
      if (session.device.id !== device.id) continue;
      if (session.available && session.device.transportId === device.transportId) return session;
      session.close();
    }
    const session = new TouchSession(this.adbPath, device, this.helper);
    this.touches.add(session);
    void session.exited.then(() => this.touches.delete(session));
    return session;
  }

  private async sendTouch(
    device: AndroidDevice,
    plan: TouchPlan,
    options: GestureSubmission,
    focus?: () => Promise<void>,
  ) {
    options.signal.throwIfAborted();
    if (this.stopped) throw touchDisconnected();
    const request = this.touchSession(device).execute(plan, options, focus);
    this.requests.add(request);
    try {
      return await request;
    } finally {
      this.requests.delete(request);
    }
  }

  private async sendKey(
    device: AndroidDevice,
    command: string,
    { deadlineMs, onSubmit }: InputSubmission,
  ): Promise<"adb"> {
    const timeout = Math.min(0x7fffffff, Math.max(1, deadlineMs - Date.now()));
    const submission = adbShell(this.adbPath, device, command, { timeout });
    if (submission.child.pid !== undefined) onSubmit();
    const { stderr } = await submission.catch((error) => {
      if (error.killed) throw new RpcProtocolError("TIMEOUT", "adb input timed out");
      throw adbError(error);
    });
    if (stderr.trim()) throw new RpcProtocolError("INTERNAL", stderr.trim());
    return "adb";
  }
}
