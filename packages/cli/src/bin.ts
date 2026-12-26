#!/usr/bin/env node
import { ERROR_EXIT_CODES } from "./exit-codes.ts";
import { runCli } from "./index.ts";

const result = await runCli(process.argv.slice(2));
// After an interrupted follow, the consumer may never drain the pending page.
if (result.exitCode === ERROR_EXIT_CODES.DISCONNECTED && process.stdout.writableNeedDrain)
  process.exit(result.exitCode);
process.stdout.write(result.stdout);
process.exitCode = result.exitCode;
