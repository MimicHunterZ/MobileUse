#!/usr/bin/env node
import { runCli } from "./index.ts";
import { isClosedPipe } from "./output.ts";

const result = await runCli(process.argv.slice(2));
process.exitCode = result.exitCode;
if (result.exitCode && result.stdout) {
  process.stdout.once("error", (error: NodeJS.ErrnoException) => {
    if (!isClosedPipe(error)) process.stderr.write(`${error.message}\n`);
  });
}
if (result.stdout) process.stdout.write(result.stdout);
// The interrupt message itself can be the first write to a full pipe.
if (result.interrupted && process.stdout.writableLength) process.exit(result.exitCode);
