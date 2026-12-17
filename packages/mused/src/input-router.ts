import { isDeepStrictEqual } from "node:util";
import type {
  InputErrorData,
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
import { selectTapPoint } from "./tap-point.ts";
import type { TargetResolver } from "./target-resolver.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
  systemRegions?: Rect[];
}

export interface InputBackend {
  readonly platform: Platform;
  quantize(point: Point): Point;
  screen(
    device: DiscoveredDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
  ): Promise<InputScreen>;
  tap(
    device: DiscoveredDevice,
    target: Point,
    screen: InputScreen,
    timeoutMs: number,
    onSubmit: () => void,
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
    let delivery: InputErrorData["delivery"] = "not_sent";
    const expired = new AbortController();
    const active = AbortSignal.any([signal, expired.signal]);
    const timeout = new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
    const remaining = () => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw timeout;
      return ms;
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      const budget = remaining();
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(timeout);
          expired.abort(timeout);
        }, budget);
      });
      const task = this.locks.enqueueLocked(params, active, async (deviceId, checkActive) => {
        const { backend, device, binding, ref, point, screen, check } = await this.prepare(
          params,
          deviceId,
          active,
          checkActive,
          remaining,
        );
        const result = await backend.tap(device, point, screen, check(), () => {
          delivery = "unknown";
        });
        if (!binding) return result;
        return { ...result, snapshotId: binding.snapshotId, target: `@${ref}` };
      });
      return await Promise.race([task, limit]);
    } catch (error) {
      const cause =
        error instanceof RpcProtocolError
          ? error
          : new RpcProtocolError(
              "INTERNAL",
              error instanceof Error ? error.message : String(error),
            );
      throw new RpcProtocolError(cause.code, cause.message, { delivery, ...cause.data });
    } finally {
      clearTimeout(timer);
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
    if ("ref" in params.target && device.platform === "ios") {
      throw new RpcProtocolError("UNSUPPORTED", "Simulator tap requires screen coordinates");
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
    const { app, binding, ref, coordinates } = await this.bind(params, deviceId, active, check);
    check();
    const initial = await backend.screen(device, app, active, !!binding);
    check();
    if (binding) checkScreen(binding.screen, initial);
    const point = binding
      ? selectTapPoint(binding.geometry, initial, (p) => backend.quantize(p))
      : backend.quantize(coordinates);
    check();
    const current = await backend.screen(device, app, active, !!binding);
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
    return { backend, device, binding, ref, point, screen: current, check };
  }

  private async bind(
    { target, app: selector }: InputParams,
    deviceId: string,
    signal: AbortSignal,
    check: () => number,
  ) {
    if (selector === undefined && !("ref" in target)) return { coordinates: target };
    // Discovery is shared. Stop only this wait, so a cancelled tap releases the device queue.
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
    if (!("ref" in target)) return { app, coordinates: target };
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
  ["imeRegions", "Keyboard moved during tap preparation"],
  ["systemRegions", "System bars moved during tap preparation"],
] as const;

function checkRegions(initial: InputScreen, current: InputScreen): void {
  for (const [key, message] of STABLE_REGIONS) {
    if (!isDeepStrictEqual(initial[key], current[key])) {
      throw new RpcProtocolError("UNSUPPORTED", message);
    }
  }
}
