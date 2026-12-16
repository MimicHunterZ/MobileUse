export const SdkModule = {
  UI: { NAME: "ui", GET_TREE: "getTree", PREPARE_TAP: "prepareTap" },
} as const;

/**
 * Wire method names between `mused` and the App-side SDK.
 * Codegen emits these as `ProtocolMethods` constants for Kotlin and Swift.
 */
export const SdkMethod = {
  SESSION_HELLO: "session.hello",
  SESSION_WELCOME: "session.welcome",
  SESSION_REJECT: "session.reject",
  PING: "ping",
  PONG: "pong",
  UI_PREPARE_TAP: `${SdkModule.UI.NAME}.${SdkModule.UI.PREPARE_TAP}`,
  UI_GET_TREE: `${SdkModule.UI.NAME}.${SdkModule.UI.GET_TREE}`,
} as const;
export type SdkMethodName = (typeof SdkMethod)[keyof typeof SdkMethod];
