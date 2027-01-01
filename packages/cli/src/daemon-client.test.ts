import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import { expect, it, onTestFinished } from "vitest";
import { hello, listen } from "../test/daemon.ts";
import { connectExistingDaemon, connectOrStartDaemon } from "./daemon-client.ts";

it("a failed handshake with an existing daemon does not start another daemon", async () => {
  const home = mkdtempSync(join(tmpdir(), "mu-handshake-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const { paths: peer, requests } = await listen(() => ({
    ...hello,
    protocol: hello.protocol + 1,
  }));
  const paths = { ...resolveMobileUsePaths(home), socketPath: peer.socketPath };
  await expect(
    connectOrStartDaemon({ paths, daemonBinPath: "must-not-start" }, AbortSignal.timeout(2000)),
  ).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
  expect(requests.map(({ method }) => method)).toEqual([DaemonMethod.CLI_HELLO]);
});

it.each(["absent", "stale"])("only one concurrent starter acquires a %s lock", async (state) => {
  const home = mkdtempSync(join(tmpdir(), "mu-start-"));
  const paths = resolveMobileUsePaths(home);
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const daemonBinPath = join(home, "peer.mjs");
  const starts = join(home, "starts");
  const count = 5;
  writeFileSync(
    daemonBinPath,
    `
      import { createServer } from "node:net";
      import { appendFileSync, statSync } from "node:fs";
      import { RpcConnection } from ${JSON.stringify(import.meta.resolve("@mimichunterz/mobileuse-rpc"))};
      appendFileSync(${JSON.stringify(starts)}, "started\\n");
      const lock = statSync(${JSON.stringify(paths.startLockPath)});
      if (lock.size !== 0 || Date.now() - lock.mtimeMs > 15000) process.exit(1);
      setTimeout(() => process.exit(1), 5000).unref();
      let remaining = ${count};
      const server = createServer(socket => {
        new RpcConnection(socket).onRequest(request => {
          if (request.method !== ${JSON.stringify(DaemonMethod.CLI_HELLO)}) process.exit(2);
          if (--remaining === 0) server.close();
          return ${JSON.stringify(hello)};
        });
      });
      server.listen(${JSON.stringify(paths.socketPath)});
    `,
  );
  if (state === "stale") {
    writeFileSync(paths.startLockPath, "abandoned");
    utimesSync(paths.startLockPath, 1, 1);
  }
  expect(await connectExistingDaemon(paths)).toBeNull();
  const signal = AbortSignal.timeout(4000);
  await Promise.all(
    Array.from({ length: count }, async () => {
      const client = await connectOrStartDaemon({ paths, daemonBinPath }, signal);
      client.close();
    }),
  );
  expect(readFileSync(starts, "utf8")).toBe("started\n");
  expect(existsSync(paths.startLockPath)).toBe(false);
});
