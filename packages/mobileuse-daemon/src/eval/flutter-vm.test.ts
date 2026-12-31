import { afterEach, expect, it, vi } from "vitest";
import { resolveBridgeContext } from "./flutter-bridge.ts";
import { VmServiceClient } from "./flutter-vm.ts";

class Socket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = Socket.OPEN;
  send = vi.fn<(text: string) => void>();
  receive(message: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
  close() {
    this.readyState = Socket.CLOSED;
    this.dispatchEvent(new Event("close"));
  }
}

async function connection() {
  const created = Promise.withResolvers<Socket>();
  vi.stubGlobal(
    "WebSocket",
    class extends Socket {
      constructor() {
        super();
        created.resolve(this);
      }
    },
  );
  const client = new VmServiceClient("ws://localhost/ws");
  const signal = AbortSignal.timeout(5000);
  const open = client.connect(signal);
  const socket = await created.promise;
  socket.dispatchEvent(new Event("open"));
  await open;
  return { socket, client, signal };
}
afterEach(() => {
  vi.unstubAllGlobals();
});

it("tracks individual compiler providers before and after streamListen completes", async () => {
  const { socket, client, signal } = await connection();
  function notify(
    kind: string,
    method: string,
    streamId = "Service",
    service = "compileExpression",
  ) {
    socket.receive({
      jsonrpc: "2.0",
      method: "streamNotify",
      params: { streamId, event: { kind, service, method, alias: "shared" } },
    });
  }
  const subscription = client.listenForServices(signal);
  expect(socket.send).toHaveBeenCalledWith(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "1",
      method: "streamListen",
      params: { streamId: "Service" },
    }),
  );
  notify("ServiceRegistered", "a");
  notify("ServiceRegistered", "b");
  notify("ServiceRegistered", "b");
  socket.receive({ jsonrpc: "2.0", id: "1", error: { code: 103, message: "already subscribed" } });
  await subscription;
  notify("ServiceUnregistered", "a");
  notify("ServiceUnregistered", "b", "Extension");
  notify("ServiceUnregistered", "b", "Service", "other");
  expect(client.hasService("compileExpression")).toBe(true);
  notify("ServiceUnregistered", "b");
  expect(client.hasService("compileExpression")).toBe(false);
  await client.close();
});

it("ignores a cancelled VM reply and rejects pending calls when the socket closes", async () => {
  const { socket, client, signal } = await connection();
  const cancelled = new AbortController();
  const old = client.call("getVM", {}, cancelled.signal);
  const next = client.call("getVM", {}, signal);
  const pending = client.call("getVM", {}, signal);
  cancelled.abort(new Error("cancelled"));
  socket.receive({ jsonrpc: "2.0", id: "1", result: { old: true } });
  socket.receive({ jsonrpc: "2.0", id: "2", result: { new: true } });
  socket.close();
  await expect(old).rejects.toThrow("cancelled");
  await expect(next).resolves.toEqual({ new: true });
  await expect(pending).rejects.toMatchObject({ code: "DISCONNECTED" });
  expect(client.closedSignal.aborted).toBe(true);
  await client.close();
});

it("preserves the missing bridge error for an expired isolate and never follows foreign object IDs", async () => {
  const { socket, client, signal } = await connection();
  const request = () =>
    resolveBridgeContext(client, { isolateId: "iso", pinId: "pin" }, "node", undefined, signal);
  const expired = request();
  socket.receive({ jsonrpc: "2.0", id: "1", result: { type: "Sentinel", kind: "Expired" } });
  await expect(expired).rejects.toMatchObject({
    code: "UNSUPPORTED",
    message: "mobileuse_flutter eval bridge library is not loaded in target isolate",
  });
  const foreign = request();
  socket.receive({
    jsonrpc: "2.0",
    id: "2",
    result: {
      id: "another",
      libraries: [{ id: "bridge", uri: "package:mobileuse_flutter/src/eval_bridge.dart" }],
    },
  });
  await expect(foreign).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
  expect(socket.send).toHaveBeenCalledTimes(2);
  await client.close();
});
