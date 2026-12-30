import {
  checkSchema,
  type EditorInput,
  InputEditErrorDataSchema,
  InputEditResultSchema,
  type InputFillParams,
  type InputPerformEditorActionParams,
  type InputResult,
  type InputTypeParams,
  SdkMethod,
  SdkModule,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";
import type { ActiveInput, PreparedInput } from "./input-execution.ts";

function editorRequest(input: EditorInput) {
  switch (input.action) {
    case "type":
      return {
        name: SdkModule.INPUT.TYPE,
        method: SdkMethod.INPUT_TYPE,
        params: { text: input.text } satisfies InputTypeParams,
      };
    case "fill":
      return {
        name: SdkModule.INPUT.FILL,
        method: SdkMethod.INPUT_FILL,
        params: { text: input.text } satisfies InputFillParams,
      };
    case "key":
      return {
        name: SdkModule.INPUT.PERFORM_EDITOR_ACTION,
        method: SdkMethod.INPUT_PERFORM_EDITOR_ACTION,
        params: {} satisfies InputPerformEditorActionParams,
      };
  }
}

export function prepareEditor(
  app: ConnectedApp,
  input: EditorInput,
  checkBeforeSend: () => void,
): PreparedInput<InputResult> {
  const { name, method, params } = editorRequest(input);
  if (!app.hello.modules.some((m) => m.name === SdkModule.INPUT.NAME && m.methods.includes(name))) {
    throw new RpcProtocolError("UNSUPPORTED", `Android Debug SDK does not support ${method}`);
  }
  return {
    checkBeforeSend,
    async send({ signal, deadlineMs, onSubmit }) {
      let active: ActiveInput | undefined;
      const result = await app.connection
        .request(method, params, {
          signal,
          timeoutMs: Math.max(1, deadlineMs - Date.now()),
          onSent() {
            active = onSubmit();
            active.report({ delivery: "unknown" });
          },
        })
        .catch((error: unknown) => {
          if (error instanceof RpcRemoteError) {
            if (checkSchema(InputEditErrorDataSchema, error.data)) {
              if (error.data.delivery === "not_sent") active?.report({ delivery: "not_sent" });
              throw error;
            }
            if (error.data !== undefined)
              throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK editor error receipt");
          }
          signal.throwIfAborted();
          throw error;
        });
      if (!checkSchema(InputEditResultSchema, result))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK editor receipt");
      active?.report(result);
      const receipt = { deviceId: app.deviceId, via: "sdk", delivery: result.delivery } as const;
      return input.action === "key"
        ? { ...receipt, key: input.key }
        : { ...receipt, action: input.action };
    },
  };
}
