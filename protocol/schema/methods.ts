import type { TSchema } from "@sinclair/typebox";
import {
  AndroidEvalParamsSchema,
  EvalErrorDataSchema,
  EvalExecutionSchema,
  EvalValueSchema,
  FlutterEvalReleaseParamsSchema,
  FlutterEvalReleaseResultSchema,
  FlutterEvalResolveParamsSchema,
  FlutterEvalResolveResultSchema,
  IosEvalReleaseParamsSchema,
  IosEvalReleaseResultSchema,
  IosEvalResolveParamsSchema,
  IosEvalResolveResultSchema,
} from "./eval.ts";
import {
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
  UiLocateParamsSchema,
  UiLocateResultSchema,
} from "./ui.ts";

export const SdkModule = {
  RUNTIME: {
    NAME: "runtime",
    EVAL: "eval",
    RESOLVE: "resolve",
    RELEASE: "release",
    FLUTTER_RESOLVE: "flutterResolve",
    FLUTTER_RELEASE: "flutterRelease",
  },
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
  RUNTIME_FLUTTER_RESOLVE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.FLUTTER_RESOLVE}`,
  RUNTIME_FLUTTER_RELEASE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.FLUTTER_RELEASE}`,
  UI_LOCATE: `${SdkModule.UI.NAME}.${SdkModule.UI.LOCATE}`,
  UI_GET_TREE: `${SdkModule.UI.NAME}.${SdkModule.UI.GET_TREE}`,
} as const;
export type SdkMethodName = (typeof SdkMethod)[keyof typeof SdkMethod];

export type SdkPlatform = "android" | "ios";

export interface SdkErrorDataSpec {
  readonly schema: TSchema;
  readonly fields: Readonly<
    Record<string, { readonly enumSchema: TSchema; readonly value: string }>
  >;
}

export interface SdkMethodSpec {
  readonly key: string;
  readonly name: string;
  readonly params: TSchema;
  readonly result: TSchema;
  readonly platforms: readonly SdkPlatform[];
  readonly streaming: boolean;
  readonly androidHandler?: string;
  readonly service?: Readonly<Partial<Record<SdkPlatform, SdkPlatformModuleSpec>>>;
  readonly invalidArgsMessage: string;
  readonly invalidArgsErrorData?: SdkErrorDataSpec;
}

export interface SdkPlatformModuleSpec {
  readonly optional: boolean;
  readonly serviceName: string;
  readonly serviceType?: string;
  readonly contextKind?: "request" | "eval";
}

export interface SdkModuleSpec {
  readonly key: string;
  readonly name: string;
  readonly version: number;
  readonly platforms: Readonly<Partial<Record<SdkPlatform, SdkPlatformModuleSpec>>>;
  readonly methods: readonly SdkMethodSpec[];
}

export const SDK_MODULES: readonly SdkModuleSpec[] = [
  {
    key: "UI",
    name: SdkModule.UI.NAME,
    version: 1,
    platforms: {
      android: {
        optional: false,
        serviceName: "uiService",
        serviceType: "UiService",
        contextKind: "request",
      },
      ios: {
        optional: true,
        serviceName: "uiService",
      },
    },
    methods: [
      {
        key: "GET_TREE",
        name: SdkModule.UI.GET_TREE,
        params: UiGetTreeParamsSchema,
        result: UiGetTreeResultSchema,
        platforms: ["android", "ios"],
        streaming: true,
        invalidArgsMessage: "Invalid tree request",
      },
      {
        key: "LOCATE",
        name: SdkModule.UI.LOCATE,
        params: UiLocateParamsSchema,
        result: UiLocateResultSchema,
        platforms: ["android", "ios"],
        streaming: false,
        invalidArgsMessage: "Invalid locate request",
      },
    ],
  },
  {
    key: "RUNTIME",
    name: SdkModule.RUNTIME.NAME,
    version: 1,
    platforms: {
      android: {
        optional: true,
        serviceName: "evalService",
        serviceType: "EvalService",
        contextKind: "eval",
      },
      ios: {
        optional: false,
        serviceName: "runtimeService",
      },
    },
    methods: [
      {
        key: "EVAL",
        name: SdkModule.RUNTIME.EVAL,
        params: AndroidEvalParamsSchema,
        result: EvalValueSchema,
        platforms: ["android"],
        streaming: false,
        androidHandler: "evaluate",
        invalidArgsMessage: "Invalid eval request",
        invalidArgsErrorData: {
          schema: EvalErrorDataSchema,
          fields: {
            execution: { enumSchema: EvalExecutionSchema, value: "not_started" },
          },
        },
      },
      {
        key: "RESOLVE",
        name: SdkModule.RUNTIME.RESOLVE,
        params: IosEvalResolveParamsSchema,
        result: IosEvalResolveResultSchema,
        platforms: ["ios"],
        streaming: false,
        invalidArgsMessage: "Invalid eval resolve request",
      },
      {
        key: "RELEASE",
        name: SdkModule.RUNTIME.RELEASE,
        params: IosEvalReleaseParamsSchema,
        result: IosEvalReleaseResultSchema,
        platforms: ["ios"],
        streaming: false,
        invalidArgsMessage: "Invalid eval release request",
      },
      {
        key: "FLUTTER_RESOLVE",
        name: SdkModule.RUNTIME.FLUTTER_RESOLVE,
        params: FlutterEvalResolveParamsSchema,
        result: FlutterEvalResolveResultSchema,
        platforms: ["android", "ios"],
        streaming: false,
        service: {
          android: {
            optional: true,
            serviceName: "flutterEvalService",
            serviceType: "FlutterEvalService",
            contextKind: "request",
          },
          ios: {
            optional: true,
            serviceName: "flutterEvalService",
          },
        },
        invalidArgsMessage: "Invalid Flutter eval resolve request",
        invalidArgsErrorData: {
          schema: EvalErrorDataSchema,
          fields: {
            execution: { enumSchema: EvalExecutionSchema, value: "not_started" },
          },
        },
      },
      {
        key: "FLUTTER_RELEASE",
        name: SdkModule.RUNTIME.FLUTTER_RELEASE,
        params: FlutterEvalReleaseParamsSchema,
        result: FlutterEvalReleaseResultSchema,
        platforms: ["android", "ios"],
        streaming: false,
        service: {
          android: {
            optional: true,
            serviceName: "flutterEvalService",
            serviceType: "FlutterEvalService",
            contextKind: "request",
          },
          ios: {
            optional: true,
            serviceName: "flutterEvalService",
          },
        },
        invalidArgsMessage: "Invalid Flutter eval release request",
      },
    ],
  },
];
