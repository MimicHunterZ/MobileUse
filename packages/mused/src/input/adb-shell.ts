import { type ExecFileOptions, execFile } from "node:child_process";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";

const exec = promisify(execFile);

export function adbShell(
  adbPath: string,
  device: DiscoveredDevice,
  command: string,
  options: Pick<ExecFileOptions, "signal" | "maxBuffer" | "timeout">,
) {
  const selector = device.transportId ? ["-t", device.transportId] : ["-s", device.id];
  return exec(adbPath, [...selector, "shell", "-T", command], options);
}

export function adbError(err: NodeJS.ErrnoException): RpcProtocolError {
  if (err.code === "ENOENT") return new RpcProtocolError("UNSUPPORTED", "adb is unavailable");
  const code =
    /no device with transport id|device .*not found|device offline|unauthorized|closed/.test(
      err.message,
    )
      ? "DISCONNECTED"
      : "INTERNAL";
  return new RpcProtocolError(code, err.message);
}
