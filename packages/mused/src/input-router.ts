import { isDeepStrictEqual } from "node:util";
import type { InputParams, InputResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AppLink } from "./app-link.ts";
import type { InputBackend, InputScreen } from "./input-backend.ts";
import { executeInput, type InputExecutionContext, type PreparedInput } from "./input-execution.ts";
import { prepareGesture } from "./input-gesture.ts";
import type { LockManager } from "./lock-manager.ts";
import { type Registry, requireForeground } from "./registry.ts";
import type { TargetResolver } from "./target-resolver.ts";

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

  public run(params: InputParams, timeoutMs: number, signal: AbortSignal): Promise<InputResult> {
    return executeInput(this.locks, params, timeoutMs, signal, (context) =>
      this.prepare(params, context),
    );
  }

  private async prepare(
    params: InputParams,
    { deviceId, signal, checkActive, remaining }: InputExecutionContext,
  ): Promise<PreparedInput<InputResult>> {
    const device = this.registry.getDevice(deviceId);
    if (device?.state !== "online") {
      throw new RpcProtocolError("DISCONNECTED", `Device ${deviceId} is not online`);
    }
    const backend = this.backends.find((candidate) => candidate.platform === device.platform);
    if (!backend) {
      throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${deviceId}`);
    }
    const checkDevice = () => {
      const current = this.registry.getDevice(deviceId);
      if (
        current?.state !== "online" ||
        current.platform !== device.platform ||
        current.transportId !== device.transportId
      ) {
        throw new RpcProtocolError("DISCONNECTED", "Device changed during input preparation");
      }
    };
    const check = () => {
      checkActive();
      checkDevice();
      remaining();
    };
    const { app, binding, ref } = await this.bind(params, deviceId, signal, check);
    check();
    const initial = await backend.screen(device, app, signal, !!binding);
    check();
    if (binding) checkScreen(binding.screen, initial);
    const gesture = prepareGesture(params, initial, binding?.geometry, (p) => backend.quantize(p));
    check();
    const current = await backend.screen(device, app, signal, !!binding, gesture.action);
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
    if (app) requireForeground(app);
    if (binding && !binding.isCurrent()) {
      throw new RpcProtocolError("STALE_REF", "Target expired during input preparation");
    }
    return {
      sessionSignal: app?.connection.closedSignal,
      checkBeforeSend: checkDevice,
      async send(submission) {
        const { point } = gesture;
        if (point.x >= current.width || point.y >= current.height) {
          throw new RpcProtocolError(
            "INVALID_ARGS",
            `Point outside ${current.width}x${current.height} display`,
          );
        }
        const via = await backend.sendGesture(device, gesture, current, submission);
        return {
          deviceId,
          via,
          delivery: "sent",
          point,
          ...(gesture.action === "swipe" && { end: gesture.end }),
          ...(binding && { snapshotId: binding.snapshotId, target: `@${ref}` }),
        };
      },
    };
  }

  private async bind(
    { target, app: selector }: InputParams,
    deviceId: string,
    signal: AbortSignal,
    check: () => void,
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
    requireForeground(app);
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
