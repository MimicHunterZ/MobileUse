#!/usr/bin/env node
import { writeSync } from "node:fs";
import { runCli } from "./index.ts";

const result = await runCli(process.argv.slice(2));
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) {
  // A timed-out log write can otherwise keep the process alive until the downstream reads again.
  if (process.stdout.writableLength) {
    writeSync(process.stderr.fd, result.stderr);
    process.exit(result.exitCode);
  }
  process.stderr.write(result.stderr);
}
process.exitCode = result.exitCode;
