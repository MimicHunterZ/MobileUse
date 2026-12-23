import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import {
  IOS_SIMULATOR_PORT_END,
  IOS_SIMULATOR_PORT_START,
  isSessionHelloParams,
  SdkMethod,
  type SessionHelloParams,
  validateCompleteTree,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { assertSnapshotIntegrity } from "@mimichunterz/mobileuse-snapshot-test";
import { expect } from "vitest";
import { app, device, flatten, ios, oneNode, output } from "./fixture.ts";

function simulatorPort(pid: number) {
  const listeners = output("lsof", "-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn");
  const ports = Array.from(listeners.matchAll(/^n127\.0\.0\.1:(\d+)$/gm), (m) =>
    Number(m[1]),
  ).filter((port) => port >= IOS_SIMULATOR_PORT_START && port <= IOS_SIMULATOR_PORT_END);
  expect(ports).toHaveLength(1);
  return Number(ports[0]);
}

export async function withSdk<T>(pid: number, run: (rpc: RpcConnection) => Promise<T>): Promise<T> {
  const remote = `localabstract:mobileuse_${pid}`;
  const port = ios
    ? simulatorPort(pid)
    : Number(output("adb", "-s", device, "forward", "tcp:0", remote));
  const rpc = new RpcConnection(createConnection({ host: "127.0.0.1", port }), {
    defaultTimeoutMs: 10000,
  });
  try {
    const hello = await new Promise<SessionHelloParams>((resolve, reject) => {
      rpc.onEvent(({ method, params }) => {
        if (method === SdkMethod.SESSION_HELLO && isSessionHelloParams(params)) resolve(params);
        else reject(new Error("Invalid SDK hello"));
      });
      rpc.closedSignal.addEventListener("abort", () => reject(rpc.closedSignal.reason));
    });
    expect(hello.app).toMatchObject({ id: app, pid });
    if (ios) expect(hello.device.simulatorUdid).toBe(device);
    rpc.sendEvent(SdkMethod.SESSION_WELCOME, {
      protocol: hello.protocol,
      daemonVersion: "1",
      sessionId: randomUUID(),
    });
    return await run(rpc);
  } finally {
    rpc.close();
    if (!ios) {
      const row = `${device} tcp:${port} ${remote}`;
      if (output("adb", "forward", "--list").split(/\r?\n/).includes(row))
        output("adb", "-s", device, "forward", "--remove", `tcp:${port}`);
    }
  }
}

export async function verifyRpc(pid: number) {
  await withSdk(pid, async (rpc) => {
    let blockerId: number | undefined;
    for (const includeHidden of [true, false, true]) {
      const checked = validateCompleteTree(
        await rpc.request(SdkMethod.UI_GET_TREE, {
          includeHidden,
        }),
      );
      if (!checked.ok) throw new Error(checked.message);
      const { roots, pages } = checked.value;
      const { nodes } = assertSnapshotIntegrity({ tree: roots, ...(pages && { pages }) });
      const flutter = Array.from(nodes.values()).filter((n) => n.origin === "flutter");
      expect(flutter.filter((n) => n.simpleName === "Builder").length).toBeGreaterThanOrEqual(300);
      function button(name: string, label: string) {
        return oneNode(
          flutter.filter(
            (n) => n.simpleName === name && flatten([n]).some((child) => child.text === label),
          ),
          label,
        );
      }
      const base = button("ElevatedButton", "底层按钮");
      if (includeHidden) {
        const blocker = button("FilledButton", "透明拦截");
        if (blockerId !== undefined) expect(blocker.id).toBe(blockerId);
        blockerId = blocker.id;
        expect(blocker.visibility?.kind).toBe("hidden");
        expect(base.visibility).toMatchObject({ kind: "blocked", byId: blocker.id });
      } else expect(base.visibility?.kind).not.toBe("blocked");
      expect(flutter.some((n) => n.text === "透明拦截")).toBe(includeHidden);
      expect(flutter.some((n) => n.visibility?.kind === "hidden")).toBe(includeHidden);
    }
  });
}
