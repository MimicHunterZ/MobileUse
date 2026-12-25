import { type ExecFileOptions, execFile } from "node:child_process";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice } from "../discovery/device.ts";

const exec = promisify(execFile);

export function adbShell(
  adbPath: string,
  device: AndroidDevice,
  command: string,
  options: Pick<ExecFileOptions, "signal" | "maxBuffer" | "timeout">,
) {
  return exec(adbPath, ["-t", device.transportId, "shell", "-T", command], options);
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
