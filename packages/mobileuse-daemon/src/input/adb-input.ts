import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { DeviceKey, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";
import { sendDrag, sendTracks } from "./adb-drag.ts";
import { adbError, adbShell } from "./adb-shell.ts";
import { DoubleTap } from "./doubletap.ts";
import {
  type GestureSubmission,
  type InputBackend,
  type InputExchange,
  receiveInputLine,
  type SendKey,
  type StartExchange,
} from "./input-backend.ts";
import type { InputScreen } from "./input-display.ts";
import type { ActiveInput, InputSubmission } from "./input-execution.ts";
import type { PointGesture, PreparedGesture } from "./input-gesture.ts";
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

export function supportsMotionEvents(help: string): boolean {
  // Android 10 labels motionevent as "event" in its usage text.
  return /^\s*(?:motion)?event\s+<DOWN\|UP\|MOVE[>|]/m.test(help);
}

interface AdbScreen extends InputScreen {
  supportsMotionEvents?: boolean;
  focusOwner?: FocusOwner;
}

function doubletapCommand(point: string, intervalMs: number, checkWindow: boolean): string {
  const focus = checkWindow
    ? "dumpsys window | grep -E 'mCurrentFocus=|Window #|mDisplayId=|mOwnerUid=|mSession=Session' | sed 's/^/focus /'"
    : "";
  return `input tap ${point} || exit 1
          echo tap 1
          if read -t ${(intervalMs / 1000).toFixed(3)} interrupt; then echo interrupted; exit; fi
          ${focus}
          echo ready
          if ! read reply || [ "$reply" != continue ]; then echo interrupted; exit; fi
          input tap ${point} || exit 1
          echo tap 2
          echo sent`;
}

function doubletapExchange(input: ActiveInput, owner: FocusOwner | undefined): InputExchange {
  const taps = new DoubleTap(input);
  if (!owner) return taps;
  const windows: string[] = [];
  return {
    receive(line) {
      if (line.startsWith("focus ")) {
        windows.push(line.slice("focus ".length));
        return "progress";
      }
      if (line === "ready") checkFocus(windows.join("\n"), owner);
      return taps.receive(line);
    },
  };
}

export function readAdbReceipt(exchange: InputExchange, stdin: Writable, stdout: Readable) {
  let failure: unknown;
  let terminal: string | undefined;
  const fail = (error: unknown) => {
    failure ??= error;
    stdin.end();
  };
  stdin.on("error", fail);
  const lines = createInterface({ input: stdout });
  lines.on("error", fail);
  lines.on("line", (line) => {
    if (failure) return;
    try {
      if (terminal !== undefined)
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected adb output after receipt");
      if (receiveInputLine(exchange, line, stdin)) terminal = line;
    } catch (error) {
      fail(error);
    }
  });
  return (signal: AbortSignal) => {
    if (failure) throw failure;
    if (terminal === "sent") return;
    signal.throwIfAborted();
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Incomplete adb gesture receipt");
  };
}

function longpressCommand(point: string, durationMs: number, screen: AdbScreen): string {
  if (!screen.supportsMotionEvents) return `input swipe ${point} ${point} ${durationMs}`;
  return `input motionevent DOWN ${point} || exit 1
          read -t ${(durationMs / 1000).toFixed(3)} interrupt
          status=$?
          input motionevent UP ${point} || exit 1
          if [ "$status" -le 128 ]; then echo interrupted; fi`;
}

export class AdbInput implements InputBackend<AndroidDevice> {
  public readonly platform = "android";
  private readonly adbPath: string;

  constructor(adbPath: string) {
    this.adbPath = adbPath;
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

  public async prepareKey(
    device: AndroidDevice,
    key: DeviceKey,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
  ): Promise<SendKey> {
    if (app) checkFocus(await this.query(device, "dumpsys window", signal), app);
    const code = key === "DELETE" ? "DEL" : key;
    return (options) => this.send(device, `input keyevent KEYCODE_${code}`, 0, options);
  }

  public async screen(
    device: AndroidDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
    prepareAction?: PreparedGesture["action"],
  ): Promise<AdbScreen> {
    const dump = readRegions
      ? "dumpsys window -a && dumpsys display && dumpsys input"
      : app
        ? "dumpsys window && dumpsys display"
        : "dumpsys display";
    const probe = prepareAction === "longpress";
    const command = probe ? `input help 2>&1; ${dump}` : dump;
    const stdout = await this.query(device, command, signal);
    if (app) checkFocus(stdout, app);
    return {
      ...viewport(stdout),
      ...(app && { focusOwner: { appId: app.appId, pid: app.pid } }),
      ...(probe && { supportsMotionEvents: supportsMotionEvents(stdout) }),
      ...(readRegions &&
        app && {
          imeRegions: keyboardRegions(stdout),
          systemRegions: systemBarRegions(stdout),
        }),
    };
  }

  public quantize(point: Point): Point {
    // Android's input command parses coordinates as floats.
    return { x: Math.fround(point.x), y: Math.fround(point.y) };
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
    return sendTracks(this.adbPath, device, gesture, options);
  }

  public async sendPointGesture(
    device: AndroidDevice,
    gesture: PointGesture,
    screen: AdbScreen,
    options: GestureSubmission,
  ): Promise<"adb"> {
    const {
      point: { x, y },
      durationMs,
    } = gesture;
    const point = `${x} ${y}`;
    let command: string;
    switch (gesture.action) {
      case "tap":
        command = `input tap ${point}`;
        break;
      case "doubletap":
        return this.send(
          device,
          doubletapCommand(point, gesture.intervalMs, !!screen.focusOwner),
          gesture.intervalMs,
          options,
          (input) => doubletapExchange(input, screen.focusOwner),
        );
      case "drag":
        return sendDrag(this.adbPath, device, gesture, options);
      case "longpress":
        command = longpressCommand(point, gesture.durationMs, screen);
        break;
      case "swipe":
        command = `input swipe ${point} ${gesture.end.x} ${gesture.end.y} ${gesture.durationMs}`;
        break;
    }
    return this.send(device, command, durationMs ?? 0, options);
  }

  private async send(
    device: AndroidDevice,
    command: string,
    durationMs: number,
    { deadlineMs, signal, onSubmit }: InputSubmission,
    start?: StartExchange,
  ): Promise<"adb"> {
    // Android input swipe owns its UP. Keep the queue until it finishes.
    const timeout = Math.min(0x7fffffff, Math.max(1, deadlineMs - Date.now()) + durationMs);
    const submission = adbShell(this.adbPath, device, command, {
      timeout,
      ...(start && { maxBuffer: Infinity }),
    });
    const { stdin, stdout, pid } = submission.child;
    const interrupt = () => {
      if (start && !stdin?.writableEnded) stdin?.write("cancel\n");
      stdin?.end();
    };
    const active = pid === undefined ? undefined : onSubmit();
    const receipt =
      active && start && stdin && stdout ? readAdbReceipt(start(active), stdin, stdout) : undefined;
    signal.addEventListener("abort", interrupt, { once: true });
    try {
      const { stdout, stderr } = await submission.catch((error) => {
        if (error.killed) throw new RpcProtocolError("TIMEOUT", "adb input timed out");
        throw adbError(error);
      });
      receipt?.(signal);
      if (stderr.trim()) throw new RpcProtocolError("INTERNAL", stderr.trim());
      if (stdout.trim() === "interrupted" && !signal.aborted) {
        throw new RpcProtocolError("DISCONNECTED", "adb press interrupted", {
          release: "confirmed",
        });
      }
      return "adb";
    } finally {
      signal.removeEventListener("abort", interrupt);
    }
  }
}
