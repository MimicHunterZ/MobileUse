import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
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

export async function listen(reply: Reply) {
  const paths = resolveMobileUsePaths(mkdtempSync(join(tmpdir(), "mu-cli-")));
  const requests: RpcRequest[] = [];
  const server = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onRequest((request) => {
      requests.push(request);
      return reply(rpc, request);
    });
  });
  onTestFinished(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(paths.homeDir, { recursive: true, force: true });
  });
  server.listen(paths.socketPath);
  await once(server, "listening");
  return { paths, requests };
}
