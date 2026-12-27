import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import {
  type JsonValue,
  PROTOCOL_VERSION,
  type RpcRequest,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { onTestFinished } from "vitest";

export const hello = { protocol: PROTOCOL_VERSION, daemonVersion: "0.1.0" };
export type Reply = (rpc: RpcConnection, request: RpcRequest) => JsonValue | Promise<JsonValue>;

export async function listen(
  reply: (rpc: RpcConnection, request: RpcRequest, signal: AbortSignal) => ReturnType<Reply>,
) {
  const paths = {
    ...resolveMobileUsePaths(tmpdir()),
    socketPath: join(tmpdir(), `mobileuse-${randomUUID().slice(0, 12)}.sock`),
  };
  const requests: RpcRequest[] = [];
  const server = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onRequest((request, signal) => {
      requests.push(request);
      return reply(rpc, request, signal);
    });
  });
  server.listen(paths.socketPath);
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { paths, requests };
}
