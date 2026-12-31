import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import {
  type InputParams,
  PROTOCOL_VERSION,
  type RpcRequest,
  SdkMethod,
  SdkModule,
} from "@mimichunterz/mobileuse-protocol";
import {
  RpcConnection,
  RpcProtocolError,
  type RpcRequestHandler,
} from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { type ConnectedApp, Registry } from "../session/registry.ts";
import { AdbInput } from "./adb-input.ts";
import { bindAppInput } from "./app-input.ts";
import { bindDeviceInput } from "./input-dispatch.ts";
import { SimulatorInput } from "./simulator-input.ts";

const screen = { width: 100, height: 200, scale: 1, rotation: 0, unit: "px" } as const;
const iosScreen = { width: 393, height: 852, scale: 3, rotation: 0, unit: "pt" } as const;
const type = { action: "type", text: "移动🙂" } as const;
const clear = { action: "fill", text: "" } as const;
const action = { action: "key", key: "action" } as const;

function setupEditor(handler: RpcRequestHandler, platform: "android" | "ios") {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-editor-"));
  const registry = new Registry(home);
  const locks = new LockManager();
  const deviceId = platform === "android" ? "emulator" : "sim-udid";
  const { lockId } = locks.acquire(deviceId);
  const [client, server] = duplexPair();
  const connection = new RpcConnection(client);
  const sdk = new RpcConnection(server);
  const requests: RpcRequest[] = [];
  sdk.onRequest((request, signal, reply) => {
    requests.push(request);
    return handler(request, signal, reply);
  });
  const appScreen = platform === "android" ? screen : iosScreen;
  const app: ConnectedApp = {
    socketKey: "proc",
    deviceId,
    connection,
    appId: "example",
    pid: 123,
    foreground: true,
    hello: {
      protocol: PROTOCOL_VERSION,
      sdk: { version: "test", platform },
      app: { id: "example", name: "example", version: "test", pid: 123 },
      device:
        platform === "android"
          ? { model: "device", osVersion: "15" }
          : { model: "iPhone 16", osVersion: "18.2" },
      foreground: true,
      screen: appScreen,
      modules: [
        { name: SdkModule.UI.NAME, methods: [SdkModule.UI.GET_TREE], version: 1 },
        {
          name: SdkModule.INPUT.NAME,
          methods: [
            SdkModule.INPUT.TYPE,
            SdkModule.INPUT.FILL,
            SdkModule.INPUT.PERFORM_EDITOR_ACTION,
          ],
          version: 1,
        },
      ],
    },
  };
  registry.updateDevices([
    platform === "android"
      ? {
          id: deviceId,
          platform: "android",
          transportId: "7",
          state: "online",
          model: "device",
          osVersion: "15",
        }
      : {
          id: deviceId,
          platform: "ios",
          state: "online",
          model: "iPhone 16",
          osVersion: "18.2",
        },
  ]);
  registry.registerApp(app);
  const scanApps = vi.fn(async () => []);
  const bind = bindAppInput(registry, { scanApps }, registry.snapshots);
  const createInput =
    (run: ReturnType<typeof bindDeviceInput>) =>
    (
      params: typeof type | typeof clear | typeof action,
      options: Pick<InputParams, "app" | "lock"> = {},
      signal: AbortSignal = new AbortController().signal,
    ) =>
      run({ ...params, lock: lockId, ...options, deadlineMs: Date.now() + 5000 }, 5000, signal, {});
  return {
    home,
    registry,
    locks,
    bind,
    sdk,
    app,
    requests,
    scanApps,
    createInput,
    unlock: () => locks.release({ lockId }),
  };
}

function editor(handler: RpcRequestHandler) {
  const base = setupEditor(handler, "android");
  const backend = new AdbInput(
    join(base.home, "adb"),
    new URL("../../test/touch-peer.ts", import.meta.url),
  );
  const focus = vi.spyOn(backend, "verifyFocus").mockResolvedValue(undefined);
  const run = bindDeviceInput(base.locks, base.registry.devices, base.bind, backend, undefined);
  onTestFinished(async () => {
    base.registry.closeAll();
    base.sdk.close();
    await backend.close();
    rmSync(base.home, { recursive: true, force: true });
  });
  return {
    input: base.createInput(run),
    focus,
    registry: base.registry,
    app: base.app,
    requests: base.requests,
    scanApps: base.scanApps,
    unlock: base.unlock,
  };
}

function iosEditor(handler: RpcRequestHandler) {
  const base = setupEditor(handler, "ios");
  const simulatorLauncher = vi.fn(async () => {
    throw new Error("Simulator HID helper should not be launched for editor input");
  });
  const backend = new SimulatorInput(simulatorLauncher);
  const run = bindDeviceInput(base.locks, base.registry.devices, base.bind, undefined, backend);
  onTestFinished(async () => {
    base.registry.closeAll();
    base.sdk.close();
    await backend.close();
    rmSync(base.home, { recursive: true, force: true });
  });
  return {
    input: base.createInput(run),
    simulatorLauncher,
    registry: base.registry,
    app: base.app,
    requests: base.requests,
    scanApps: base.scanApps,
    unlock: base.unlock,
  };
}

it("serializes each edit and observation on the locked device, including an implicit app", async () => {
  const { input, focus, requests, scanApps } = editor(async ({ method }) => {
    if (method === SdkMethod.UI_GET_TREE) return { screen, roots: [] };
    return { delivery: "sent" };
  });
  const [typed, cleared, submitted] = await Promise.all([input(type), input(clear), input(action)]);
  expect(typed).toMatchObject({
    via: "sdk",
    action: "type",
    delivery: "sent",
    ui: { kind: "full" },
  });
  expect(cleared).toMatchObject({ via: "sdk", action: "fill", delivery: "sent" });
  expect(submitted).toMatchObject({ via: "sdk", key: "action", delivery: "sent" });
  expect(focus).toHaveBeenCalledTimes(3);
  expect(scanApps).toHaveBeenCalledTimes(3);
  expect(requests.map(({ method, params }) => [method, params])).toEqual([
    [SdkMethod.INPUT_TYPE, { text: type.text }],
    [SdkMethod.UI_GET_TREE, expect.objectContaining({ afterInput: true })],
    [SdkMethod.INPUT_FILL, { text: "" }],
    [SdkMethod.UI_GET_TREE, expect.objectContaining({ afterInput: true })],
    [SdkMethod.INPUT_PERFORM_EDITOR_ACTION, {}],
    [SdkMethod.UI_GET_TREE, expect.objectContaining({ afterInput: true })],
  ]);
});

it("checks the lock, process, capability and foreground before sending", async () => {
  const { input, registry, app, requests, focus, scanApps } = editor(async () => ({}));
  const failure = (code: string) => ({ code, data: { delivery: "not_sent" } });
  await expect(input(type, { lock: "bad" })).rejects.toMatchObject(failure("LOCK_REQUIRED"));
  expect(scanApps).not.toHaveBeenCalled();
  registry.registerApp({ ...app, socketKey: "other", pid: 321, foreground: false });
  await expect(input(type)).rejects.toMatchObject(failure("AMBIGUOUS"));
  await expect(input(clear)).rejects.toMatchObject(failure("AMBIGUOUS"));
  await expect(input(clear, { app: "example" })).rejects.toMatchObject(failure("AMBIGUOUS"));
  const target = { app: "example:123" };
  focus.mockRejectedValueOnce(new RpcProtocolError("APP_NOT_FOREGROUND", "Wrong PID"));
  await expect(input(action, target)).rejects.toMatchObject(failure("APP_NOT_FOREGROUND"));
  focus.mockImplementationOnce(async () => {
    app.foreground = false;
  });
  await expect(input(type, target)).rejects.toMatchObject(failure("APP_NOT_FOREGROUND"));
  app.foreground = true;
  app.hello.modules.pop();
  await expect(input(action, target)).rejects.toMatchObject({
    ...failure("UNSUPPORTED"),
    message: `Debug SDK does not support ${SdkMethod.INPUT_PERFORM_EDITOR_ACTION}`,
  });
  registry.closeAll();
  await expect(input(clear)).rejects.toMatchObject(failure("NOT_FOUND"));
  expect(focus).toHaveBeenCalledTimes(2);
  expect(requests).toHaveLength(0);
});

it("rejects a replacement ADB transport after checking editor focus", async () => {
  const { input, registry, requests, focus } = editor(async () => ({ delivery: "sent" }));
  focus.mockImplementationOnce(async (device) => {
    registry.updateDevices([{ ...device, transportId: "8" }]);
  });
  await expect(input(type)).rejects.toMatchObject({
    code: "DISCONNECTED",
    message: "Device changed during input preparation",
    data: { delivery: "not_sent" },
  });
  expect(focus).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(0);
});

it("stops before writing on unlock and treats post-write cancellation as unknown", async () => {
  const before = editor(async () => ({}));
  before.focus.mockImplementationOnce(async () => {
    before.unlock();
  });
  await expect(before.input(clear)).rejects.toMatchObject({
    code: "LOCK_REQUIRED",
    data: { delivery: "not_sent" },
  });
  expect(before.requests).toHaveLength(0);
  const after = editor(async () => {
    after.unlock();
    return { delivery: "sent" };
  });
  await expect(after.input(action)).rejects.toMatchObject({
    code: "LOCK_REQUIRED",
    data: { delivery: "unknown" },
  });
  expect(after.requests).toHaveLength(1);
});

it.each([
  ["not_sent", "NOT_FOUND", "not_sent"],
  ["unknown", "NOT_FOUND", "unknown"],
  ["sent", "PROTOCOL_MISMATCH", "unknown"],
] as const)("preserves only valid SDK failure evidence (%s)", async (reported, code, delivery) => {
  const { input, requests } = editor(async () => {
    throw new RpcProtocolError("NOT_FOUND", "Editor changed", { delivery: reported });
  });
  const response = input(clear);
  await expect(response).rejects.toMatchObject({ code });
  await expect(response).rejects.toHaveProperty("data", { delivery });
  expect(requests).toHaveLength(1);
});

it("never retries an unconfirmed edit or turns a failed observation into a failed edit", async () => {
  const invalid = editor(async () => ({ ok: true }));
  await expect(invalid.input(type)).rejects.toMatchObject({
    code: "PROTOCOL_MISMATCH",
    data: { delivery: "unknown" },
  });
  expect(invalid.requests).toHaveLength(1);
  const lost = editor(async () => {
    lost.app.connection.close();
    return { delivery: "sent" };
  });
  await expect(lost.input(action)).rejects.toHaveProperty("data", { delivery: "unknown" });
  expect(lost.requests).toHaveLength(1);
  const observe = editor(async ({ method }) => {
    if (method === SdkMethod.UI_GET_TREE) throw new RpcProtocolError("TIMEOUT", "Capture expired");
    return { delivery: "sent" };
  });
  await expect(observe.input(clear)).resolves.toMatchObject({
    action: "fill",
    delivery: "sent",
    ui: { kind: "unavailable", code: "TIMEOUT" },
  });
  expect(observe.requests).toHaveLength(2);
});

it("keeps an editor receipt when the SDK has no tree capability", async () => {
  const { input, app, requests } = editor(async () => ({ delivery: "sent" }));
  app.hello.modules = app.hello.modules.filter((module) => module.name !== SdkModule.UI.NAME);
  await expect(input(type)).resolves.toMatchObject({
    delivery: "sent",
    ui: { kind: "unavailable", code: "UNSUPPORTED" },
  });
  expect(requests).toHaveLength(1);
});

it("routes iOS simulator editor inputs through the SDK without verifyFocus", async () => {
  const { input, simulatorLauncher, requests, scanApps } = iosEditor(async ({ method }) => {
    if (method === SdkMethod.UI_GET_TREE) return { screen: iosScreen, roots: [] };
    return { delivery: "sent" };
  });
  const [typed, cleared, submitted] = await Promise.all([input(type), input(clear), input(action)]);
  expect(typed).toMatchObject({
    deviceId: "sim-udid",
    via: "sdk",
    action: "type",
    delivery: "sent",
    ui: { kind: "full" },
  });
  expect(cleared).toMatchObject({
    deviceId: "sim-udid",
    via: "sdk",
    action: "fill",
    delivery: "sent",
    ui: { kind: "full" },
  });
  expect(submitted).toMatchObject({
    deviceId: "sim-udid",
    via: "sdk",
    key: "action",
    delivery: "sent",
    ui: { kind: "full" },
  });
  expect(scanApps).toHaveBeenCalledTimes(3);
  expect(simulatorLauncher).not.toHaveBeenCalled();
  expect(requests.map(({ method, params }) => [method, params])).toEqual([
    [SdkMethod.INPUT_TYPE, { text: type.text }],
    [SdkMethod.UI_GET_TREE, expect.objectContaining({ afterInput: true })],
    [SdkMethod.INPUT_FILL, { text: "" }],
    [SdkMethod.UI_GET_TREE, expect.objectContaining({ afterInput: true })],
    [SdkMethod.INPUT_PERFORM_EDITOR_ACTION, {}],
    [SdkMethod.UI_GET_TREE, expect.objectContaining({ afterInput: true })],
  ]);
});

it("rejects old iOS Debug SDK without input module before sending", async () => {
  const { input, app, requests, simulatorLauncher } = iosEditor(async () => ({
    delivery: "sent",
  }));
  app.hello.modules = app.hello.modules.filter((module) => module.name !== SdkModule.INPUT.NAME);
  for (const [params, method] of [
    [type, SdkMethod.INPUT_TYPE],
    [clear, SdkMethod.INPUT_FILL],
    [action, SdkMethod.INPUT_PERFORM_EDITOR_ACTION],
  ] as const) {
    const response = input(params);
    await expect(response).rejects.toMatchObject({
      code: "UNSUPPORTED",
      message: `Debug SDK does not support ${method}`,
    });
    await expect(response).rejects.toHaveProperty("data", { delivery: "not_sent" });
  }
  expect(requests).toHaveLength(0);
  expect(simulatorLauncher).not.toHaveBeenCalled();
});

it("handles iOS post-send interruption, disconnect, and SDK not_sent receipts without replay", async () => {
  const interrupted = iosEditor(async () => {
    interrupted.unlock();
    return { delivery: "sent" };
  });
  const interruptedResult = interrupted.input(type);
  await expect(interruptedResult).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
  await expect(interruptedResult).rejects.toHaveProperty("data", { delivery: "unknown" });
  expect(interrupted.requests).toHaveLength(1);

  const disconnected = iosEditor(async () => {
    disconnected.app.connection.close();
    return { delivery: "sent" };
  });
  const disconnectedResult = disconnected.input(action);
  await expect(disconnectedResult).rejects.toMatchObject({ code: "DISCONNECTED" });
  await expect(disconnectedResult).rejects.toHaveProperty("data", { delivery: "unknown" });
  expect(disconnected.requests).toHaveLength(1);

  const aborted = new AbortController();
  const cancelled = iosEditor(async () => {
    aborted.abort(new RpcProtocolError("TIMEOUT", "Caller cancelled"));
    return { delivery: "sent" };
  });
  const cancelledResult = cancelled.input(clear, {}, aborted.signal);
  await expect(cancelledResult).rejects.toMatchObject({ code: "TIMEOUT" });
  await expect(cancelledResult).rejects.toHaveProperty("data", { delivery: "unknown" });
  expect(cancelled.requests).toHaveLength(1);

  const notSent = iosEditor(async () => {
    throw new RpcProtocolError("NOT_FOUND", "No focused text input", { delivery: "not_sent" });
  });
  const notSentResult = notSent.input(clear);
  await expect(notSentResult).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(notSentResult).rejects.toHaveProperty("data", { delivery: "not_sent" });
  expect(notSent.requests).toHaveLength(1);
});

it("enforces foreground and online checks before sending iOS editor inputs", async () => {
  const { input, app, registry, requests, simulatorLauncher } = iosEditor(async () => ({
    delivery: "sent",
  }));
  app.foreground = false;
  await expect(input(type)).rejects.toMatchObject({
    code: "APP_NOT_FOREGROUND",
    data: { delivery: "not_sent" },
  });
  app.foreground = true;
  registry.updateDevices([
    { id: "sim-udid", platform: "ios", state: "offline", model: "iPhone 16", osVersion: "18.2" },
  ]);
  await expect(input(clear)).rejects.toMatchObject({
    code: "DISCONNECTED",
    data: { delivery: "not_sent" },
  });
  expect(requests).toHaveLength(0);
  expect(simulatorLauncher).not.toHaveBeenCalled();
});
