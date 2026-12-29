#!/usr/bin/env node
import "./ci138.ts";
import { MobileUseDaemonServer } from "./server.ts";

process.title = "mobileuse-daemon";

// Restrict newly created files/sockets to owner only (umask 077)
process.umask(0o077);

const server = new MobileUseDaemonServer({
  onStopRequested: () => {
    process.exit(0);
  },
});

const shutdown = () => {
  void server.stop().finally(() => {
    process.exit(0);
  });
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

server.start().catch((err) => {
  process.stderr.write(
    `mobileuse-daemon failed to start: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
