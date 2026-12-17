import { isDeepStrictEqual } from "node:util";
import type {
  InputParams,
  InputResult,
  Platform,
  Point,
  Rect,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { AppLink } from "./app-link.ts";
import type { LockManager } from "./lock-manager.ts";
import type { ConnectedApp, Registry } from "./registry.ts";
import { swipePath } from "./swipe.ts";
import { selectTapPoint } from "./tap-point.ts";
import type { TargetResolver } from "./target-resolver.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
  systemRegions?: Rect[];
  supportsMotionEvents?: boolean;
}

export interface PressOptions {
  end?: Point;
  durationMs: number | undefined;
  deadlineMs: number;
  signal: AbortSignal;
  onSubmit: () => void;
}

export interface InputBackend {
  readonly platform: Platform;
  quantize(point: Point): Point;
  screen(
    device: DiscoveredDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
    prepareAction?: InputParams["action"],
  ): Promise<InputScreen>;
  press(
    device: DiscoveredDevice,
    target: Point,
    screen: InputScreen,
    options: PressOptions,
  ): Promise<InputResult>;
}

export class InputRouter {
  private readonly backends: InputBackend[];

  constructor(
    private readonly locks: LockManager,
    private readonly registry: Pick<Registry, "getDevice" | "resolveApp">,
    private readonly appLink: Pick<AppLink, "scanInputApps">,
    private readonly resolver: TargetResolver,
    ...backends: (InputBackend | undefined)[]
  ) {
    this.backends = backends.filter((backend) => backend !== undefined);
  }

  public async run(
    params: InputParams,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<InputResult> {
    const deadline = Math.min(params.deadlineMs, Date.now() + timeoutMs);
    let submitted = false;
    const interrupted = new AbortController();
    const active = AbortSignal.any([signal, interrupted.signal]);
    const timeout = new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
    const remaining = () => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw timeout;
      return ms;
    };
    let timer: NodeJS.Timeout | undefined;
    let appSignal: AbortSignal | undefined;
    const disconnect = () => interrupted.abort(appSignal?.reason);
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => {
        // Use half the CLI receipt margin for UP confirmation. The queue still awaits the backend.
        clearTimeout(timer);
        if (!submitted) reject(active.reason);
        else if (!signal.aborted) timer = setTimeout(() => reject(active.reason), 100);
      };
    });
    try {
      active.throwIfAborted();
      timer = setTimeout(() => interrupted.abort(timeout), remaining());
      active.addEventListener("abort", cancel, { once: true });
      const task = this.locks.enqueueLocked(params, active, async (deviceId, checkActive) => {
        const unwatch = this.locks.watchInput(params.lock, (err) => interrupted.abort(err));
        try {
          const { backend, device, app, binding, ref, point, end, screen, check } =
            await this.prepare(params, deviceId, active, checkActive, remaining);
          check();
          appSignal = app?.connection.closedSignal;
          appSignal?.throwIfAborted();
          appSignal?.addEventListener("abort", disconnect, { once: true });
          if (point.x >= screen.width || point.y >= screen.height) {
            throw new RpcProtocolError(
              "INVALID_ARGS",
              `Point outside ${screen.width}x${screen.height} display`,
            );
          }
          active.throwIfAborted();
          const result = await backend.press(device, point, screen, {
            deadlineMs: deadline,
            durationMs: params.action === "tap" ? undefined : params.durationMs,
            end,
            signal: active,
            onSubmit: () => {
              submitted = true;
            },
          });
          if (active.aborted || Date.now() >= deadline) {
            const reason = active.reason instanceof RpcProtocolError ? active.reason : timeout;
            throw new RpcProtocolError(reason.code, reason.message, { release: "confirmed" });
          }
          checkActive();
          if (end) result.end = end;
          if (!binding) return result;
          return { ...result, snapshotId: binding.snapshotId, target: `@${ref}` };
        } finally {
          unwatch();
        }
      });
      return await Promise.race([task, cancelled]);
    } catch (error) {
      const cause =
        error instanceof RpcProtocolError
          ? error
          : new RpcProtocolError(
              "INTERNAL",
              error instanceof Error ? error.message : String(error),
            );
      if (!submitted || cause.data?.delivery === "not_sent") {
        throw new RpcProtocolError(cause.code, cause.message, {
          ...cause.data,
          delivery: "not_sent",
        });
      }
      throw new RpcProtocolError(cause.code, cause.message, {
        delivery: "unknown",
        release: "unknown",
        ...cause.data,
      });
    } finally {
      clearTimeout(timer);
      active.removeEventListener("abort", cancel);
      appSignal?.removeEventListener("abort", disconnect);
    }
  }

  private async prepare(
    params: InputParams,
    deviceId: string,
    active: AbortSignal,
    checkActive: () => void,
    remaining: () => number,
  ) {
    const device = this.registry.getDevice(deviceId);
    if (device?.state !== "online") {
      throw new RpcProtocolError("DISCONNECTED", `Device ${deviceId} is not online`);
    }
    const backend = this.backends.find((candidate) => candidate.platform === device.platform);
    if (!backend) {
      throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${deviceId}`);
    }
    const check = () => {
      checkActive();
      const current = this.registry.getDevice(deviceId);
      if (
        current?.state !== "online" ||
        current.platform !== device.platform ||
        current.transportId !== device.transportId
      ) {
        throw new RpcProtocolError("DISCONNECTED", "Device changed during input preparation");
      }
      return remaining();
    };
    const { app, binding, ref } = await this.bind(params, deviceId, active, check);
    check();
    const initial = await backend.screen(device, app, active, !!binding);
    check();
    if (binding) checkScreen(binding.screen, initial);
    const quantize = (p: Point) => backend.quantize(p);
    let point: Point;
    let end: Point | undefined;
    if (params.action === "swipe") {
      ({ point, end } = swipePath(params, initial, binding?.geometry, quantize));
    } else if (binding) {
      point = selectTapPoint(binding.geometry, initial, quantize);
    } else {
      if ("ref" in params.target) throw new RpcProtocolError("STALE_REF", "Missing target binding");
      point = quantize(params.target);
    }
    check();
    const current = await backend.screen(device, app, active, !!binding, params.action);
    checkScreen(initial, current);
    checkRegions(initial, current);
    if (
      app &&
      (app.connection.isClosed || this.registry.resolveApp(deviceId, params.app) !== app)
    ) {
      throw new RpcProtocolError(
        binding ? "STALE_REF" : "DISCONNECTED",
        "App changed during input preparation",
      );
    }
    if (binding && !binding.isCurrent()) {
      throw new RpcProtocolError("STALE_REF", "Target expired during input preparation");
    }
    return { backend, device, app, binding, ref, point, end, screen: current, check };
  }

  private async bind(
    { target, app: selector }: InputParams,
    deviceId: string,
    signal: AbortSignal,
    check: () => number,
  ) {
    if (selector === undefined && (target === "center" || !("ref" in target))) return {};
    // Discovery is shared. Stop only this wait, so cancelled input releases the device queue.
    signal.throwIfAborted();
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      await Promise.race([this.appLink.scanInputApps(deviceId), cancelled]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    check();
    const app = this.registry.resolveApp(deviceId, selector);
    if (target === "center" || !("ref" in target)) return { app };
    const binding = await this.resolver.resolve(app, target.ref, signal);
    return { app, binding, ref: target.ref };
  }
}

function checkScreen(initial: InputScreen, current: InputScreen): void {
  if (
    initial.rotation !== current.rotation ||
    initial.width !== current.width ||
    initial.height !== current.height
  ) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Display changed. Refresh the snapshot or check coordinates again.",
    );
  }
}

const STABLE_REGIONS = [
  ["imeRegions", "Keyboard moved during input preparation"],
  ["systemRegions", "System bars moved during input preparation"],
] as const;

function checkRegions(initial: InputScreen, current: InputScreen): void {
  for (const [key, message] of STABLE_REGIONS) {
    if (!isDeepStrictEqual(initial[key], current[key])) {
      throw new RpcProtocolError("UNSUPPORTED", message);
    }
  }
}
