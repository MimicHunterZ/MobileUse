#!/usr/bin/env node
import { writeLogStatus } from "./commands/logs/pipe.ts";
import { runCli } from "./index.ts";

const result = await runCli(process.argv.slice(2));
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) await writeLogStatus(result.stderr, result.stderrDeadlineMs);
// A canceled log write can keep the CLI alive until the downstream reads again.
if (!result.stdout && (process.stdout.writableLength || process.stderr.writableLength))
  process.exit(result.exitCode);
process.exitCode = result.exitCode;
