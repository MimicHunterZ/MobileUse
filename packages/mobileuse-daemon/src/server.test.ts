import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonMethod, PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished } from "vitest";
import type { DeviceDiscoveryBackend } from "./discovery/adb-backend.ts";
import { resolveMobileUsePaths } from "./paths.ts";
import { MobileUseDaemonServer } from "./server.ts";

it("replaces a stale socket, rejects a second listener and leaves a successor's PID alone", async () => {
  const home = mkdtempSync(join(tmpdir(), "mu-listen-"));
  const paths = resolveMobileUsePaths(home);
  const backend: DeviceDiscoveryBackend = {
    watchDevices(publish) {
      queueMicrotask(() => publish([]));
      return { close() {} };
    },
    async listAppSockets() {
      return [];
    },
    async openForward() {
      throw new Error("No devices");
    },
    async drainForwards() {},
  };
  const server = new MobileUseDaemonServer({ paths, backend });
  onTestFinished(async () => {
    await server.stop();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(paths.socketPath, "stale");
  await server.start();
  expect(statSync(paths.socketPath).mode & 0o777).toBe(0o600);
  expect(readFileSync(paths.pidPath, "utf8")).toBe(`${process.pid}\n`);

  const second = new MobileUseDaemonServer({ paths, backend });
  await expect(second.start()).rejects.toThrow("already listening");
  const socket = createConnection(paths.socketPath);
  await once(socket, "connect");
  const client = new RpcConnection(socket);
  const closed = once(socket, "close");
  await expect(
    client.request(DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION }, { timeoutMs: 2000 }),
  ).resolves.toMatchObject({ protocol: PROTOCOL_VERSION });
  writeFileSync(paths.pidPath, "another process");
  const stopping = server.stop();
  expect(server.stop()).toBe(stopping);
  await stopping;
  await closed;
  expect(client.isClosed).toBe(true);
  expect(existsSync(paths.socketPath)).toBe(false);
  expect(readFileSync(paths.pidPath, "utf8")).toBe("another process");
});
