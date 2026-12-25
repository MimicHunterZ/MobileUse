import type { JsonValue } from "@mimichunterz/mobileuse-protocol";
import type { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

const schema = "mobileuse.v1";

export function successEnvelope(command: string, data: JsonValue, ms: number) {
  return { ok: true, command, data, meta: { schema, ms } };
}

export function failureEnvelope(
  command: string,
  { code, message, data }: Pick<RpcProtocolError, "code" | "message" | "data">,
  ms: number,
) {
  return {
    ok: false,
    command,
    error: { code, message, ...(data !== undefined && { data }) },
    meta: { schema, ms },
  };
}
