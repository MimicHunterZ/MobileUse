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
import { bindDeviceInput } from "./input-dispatch.ts";
import { InputRouter } from "./input-router.ts";
import { LiveResolver } from "./live-resolver.ts";

const screen = { width: 100, height: 200, scale: 1, rotation: 0, unit: "px" } as const;
const type = { action: "type", text: "移动🙂" } as const;
const clear = { action: "fill", text: "" } as const;
const action = { action: "key", key: "action" } as const;

function editor(handler: RpcRequestHandler) {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-editor-"));
  const registry = new Registry(home);
  const locks = new LockManager();
  const deviceId = "emulator";
  const { lockId } = locks.acquire(deviceId);
  const [client, server] = duplexPair();
  const connection = new RpcConnection(client);
  const sdk = new RpcConnection(server);
  const requests: RpcRequest[] = [];
  sdk.onRequest((request, signal, reply) => {
    requests.push(request);
    return handler(request, signal, reply);
  });
  const app: ConnectedApp = {
    socketKey: "proc",
    deviceId,
    connection,
    appId: "example",
    pid: 123,
    foreground: true,
    hello: {
      protocol: PROTOCOL_VERSION,
      sdk: { version: "test", platform: "android" },
      app: { id: "example", name: "example", version: "test", pid: 123 },
      device: { model: "device", osVersion: "15" },
      foreground: true,
      screen,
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
    {
      id: deviceId,
      platform: "android",
      transportId: "7",
      state: "online",
      model: "device",
      osVersion: "15",
    },
  ]);
  registry.registerApp(app);
  const scanApps = vi.fn(async () => []);
  const backend = new AdbInput(
    join(home, "adb"),
    new URL("../../test/touch-peer.ts", import.meta.url),
  );
  const focus = vi.spyOn(backend, "verifyFocus").mockResolvedValue(undefined);
  const router = new InputRouter(registry, { scanApps }, new LiveResolver(registry));
  const run = bindDeviceInput(locks, router, registry, backend, undefined);
  onTestFinished(async () => {
    registry.closeAll();
    sdk.close();
    await backend.close();
    rmSync(home, { recursive: true, force: true });
  });
  const input = (
    params: typeof type | typeof clear | typeof action,
    options: Pick<InputParams, "app" | "lock"> = {},
  ) =>
    run(
      { ...params, lock: lockId, ...options, deadlineMs: Date.now() + 5000 },
      5000,
      new AbortController().signal,
      {},
    );
  return {
    input,
    focus,
    registry,
    app,
    requests,
    scanApps,
    unlock: () => locks.release({ lockId }),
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
  await expect(input(action, target)).rejects.toMatchObject(failure("UNSUPPORTED"));
  registry.closeAll();
  await expect(input(clear)).rejects.toMatchObject(failure("NOT_FOUND"));
  expect(focus).toHaveBeenCalledTimes(2);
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
