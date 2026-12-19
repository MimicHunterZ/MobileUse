import { isDeepStrictEqual } from "node:util";
import {
  type InputParams,
  type InputResult,
  inputReferences,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";
import type { AppLink } from "../session/app-link.ts";
import { type Registry, requireForeground } from "../session/registry.ts";
import type { InputBackend, InputScreen } from "./input-backend.ts";
import { executeInput, type InputExecutionContext, type PreparedInput } from "./input-execution.ts";
import { prepareGesture } from "./input-gesture.ts";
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
    { deviceId, signal, remaining }: InputExecutionContext,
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
      signal.throwIfAborted();
      checkDevice();
      remaining();
    };
    const { ref, endRef } = inputReferences(params);
    const { app, start, end } = await this.bind(params.app, ref, endRef, deviceId, signal, check);
    const hasReference = !!(start || end);
    check();
    const checkBeforeSend = () => {
      checkDevice();
      if (
        app &&
        (app.connection.isClosed || this.registry.resolveApp(deviceId, params.app) !== app)
      ) {
        throw new RpcProtocolError(
          hasReference ? "STALE_REF" : "DISCONNECTED",
          "App changed during input preparation",
        );
      }
      if (app) requireForeground(app);
      if ((start && !start.isCurrent()) || (end && !end.isCurrent())) {
        throw new RpcProtocolError("STALE_REF", "Target expired during input preparation");
      }
    };
    if (params.action === "key") {
      const { key } = params;
      if (!backend.prepareKey) throw new RpcProtocolError("UNSUPPORTED", "Device keys unavailable");
      const sendKey = await backend.prepareKey(device, key, app, signal);
      // HOME can close the SDK session before the device acknowledges the key.
      return {
        checkBeforeSend,
        async send(submission) {
          const via = await sendKey(submission);
          return { deviceId, via, delivery: "sent", key };
        },
      };
    }
    const initial = await backend.screen(device, app, signal, hasReference);
    check();
    if (start) checkScreen(start.screen, initial);
    if (end) checkScreen(end.screen, initial);
    const gesture = prepareGesture(
      params,
      initial,
      { start: start?.geometry, end: end?.geometry },
      (p) => backend.quantize(p),
    );
    check();
    const verifyScreen = async () => {
      const current = await backend.screen(device, app, signal, hasReference, gesture.action);
      checkScreen(initial, current);
      checkRegions(initial, current);
      return current;
    };
    const current = await verifyScreen();
    return {
      sessionSignal: app?.connection.closedSignal,
      checkBeforeSend,
      async send(submission) {
        const { point } = gesture;
        if (point.x >= current.width || point.y >= current.height) {
          throw new RpcProtocolError(
            "INVALID_ARGS",
            `Point outside ${current.width}x${current.height} display`,
          );
        }
        const via = await backend.sendGesture(device, gesture, current, {
          ...submission,
          async revalidate() {
            await verifyScreen();
            checkBeforeSend();
            remaining();
          },
        });
        const receipt = { deviceId, via, delivery: "sent", point } as const;
        const source = start ? { snapshotId: start.snapshotId, target: `@${ref}` } : {};
        if (end && gesture.action === "drag") {
          return {
            ...receipt,
            ...source,
            end: gesture.end,
            snapshotId: end.snapshotId,
            endTarget: `@${endRef}`,
          };
        }
        return { ...receipt, ...source, ...(gesture.end && { end: gesture.end }) };
      },
    };
  }

  private async bind(
    selector: string | undefined,
    ref: number | undefined,
    endRef: number | undefined,
    deviceId: string,
    signal: AbortSignal,
    check: () => void,
  ) {
    if (selector === undefined && ref === undefined && endRef === undefined) return {};
    await this.appLink.scanInputApps(deviceId, signal);
    check();
    const app = this.registry.resolveApp(deviceId, selector);
    requireForeground(app);
    const start = ref === undefined ? undefined : await this.resolver.resolve(app, ref, signal);
    const end = endRef === undefined ? undefined : await this.resolver.resolve(app, endRef, signal);
    return { app, start, end };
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
