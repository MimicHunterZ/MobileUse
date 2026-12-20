export const SdkModule = {
  RUNTIME: { NAME: "runtime", EVAL: "eval", RESOLVE: "resolve", RELEASE: "release" },
  UI: { NAME: "ui", GET_TREE: "getTree", LOCATE: "locate" },
} as const;

/**
 * Wire method names between `mused` and the App-side SDK.
 * Codegen emits these as `ProtocolMethods` constants for Kotlin and Swift.
 */
export const SdkMethod = {
  SESSION_HELLO: "session.hello",
  SESSION_WELCOME: "session.welcome",
  SESSION_FOREGROUND: "session.foreground",
  SESSION_KEYBOARD: "session.keyboard",
  SESSION_REJECT: "session.reject",
  PING: "ping",
  PONG: "pong",
  RUNTIME_EVAL: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.EVAL}`,
  RUNTIME_RESOLVE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.RESOLVE}`,
  RUNTIME_RELEASE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.RELEASE}`,
  UI_LOCATE: `${SdkModule.UI.NAME}.${SdkModule.UI.LOCATE}`,
  UI_GET_TREE: `${SdkModule.UI.NAME}.${SdkModule.UI.GET_TREE}`,
} as const;
export type SdkMethodName = (typeof SdkMethod)[keyof typeof SdkMethod];
