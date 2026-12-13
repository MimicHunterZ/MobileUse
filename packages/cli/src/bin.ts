#!/usr/bin/env node
import { runCli } from "./index.ts";

const result = await runCli(process.argv.slice(2));
process.stdout.write(result.stdout);
process.exitCode = result.exitCode;
