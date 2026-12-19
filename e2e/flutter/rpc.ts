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
import { flatten, oneNode, output } from "./fixture.ts";

export async function verifyRpc(device: string, pid: number) {
  const listeners = output("lsof", "-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn");
  const ports = Array.from(listeners.matchAll(/^n127\.0\.0\.1:(\d+)$/gm), (m) =>
    Number(m[1]),
  ).filter((port) => port >= IOS_SIMULATOR_PORT_START && port <= IOS_SIMULATOR_PORT_END);
  expect(ports).toHaveLength(1);
  const rpc = new RpcConnection(createConnection({ host: "127.0.0.1", port: Number(ports[0]) }), {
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
    expect(hello).toMatchObject({ device: { simulatorUdid: device }, app: { pid } });
    rpc.sendEvent(SdkMethod.SESSION_WELCOME, {
      protocol: hello.protocol,
      daemonVersion: "1",
      sessionId: "flutter",
    });
    for (const includeHidden of [true, false]) {
      const checked = validateCompleteTree(
        await rpc.request(SdkMethod.UI_GET_TREE, {
          includeHidden,
        }),
      );
      if (!checked.ok) throw new Error(checked.message);
      const { roots, pages } = checked.value;
      const { nodes } = assertSnapshotIntegrity({ tree: roots, pages });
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
        expect(blocker.visibility?.kind).toBe("hidden");
        expect(base.visibility).toMatchObject({ kind: "blocked", byId: blocker.id });
      } else expect(base.visibility?.kind).not.toBe("blocked");
      expect(flutter.some((n) => n.text === "透明拦截")).toBe(includeHidden);
      expect(flutter.some((n) => n.visibility?.kind === "hidden")).toBe(includeHidden);
    }
  } finally {
    rpc.close();
  }
}
