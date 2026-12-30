import type { TSchema } from "@sinclair/typebox";
import {
  AndroidEvalParamsSchema,
  EvalErrorDataSchema,
  EvalExecutionSchema,
  EvalReleaseParamsSchema,
  EvalReleaseResultSchema,
  EvalValueSchema,
  FlutterEvalCloseParamsSchema,
  FlutterEvalResolveParamsSchema,
  FlutterEvalResolveResultSchema,
  FlutterEvalResolveRpcParamsSchema,
  IosEvalExecuteParamsSchema,
  IosEvalResolveParamsSchema,
  IosEvalResolveResultSchema,
} from "./eval.ts";
import {
  InputEditErrorDataSchema,
  InputEditFailureSchema,
  InputEditResultSchema,
  InputFillParamsSchema,
  InputPerformEditorActionParamsSchema,
  InputTypeParamsSchema,
} from "./input.ts";
import {
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
  UiLocateParamsSchema,
  UiLocateResultSchema,
} from "./ui.ts";

export const FLUTTER_EVAL_OPERATIONS = {
  Release: {
    channelKey: "evalRelease",
    params: EvalReleaseParamsSchema,
    result: EvalReleaseResultSchema,
  },
  Resolve: {
    channelKey: "evalResolve",
    params: FlutterEvalResolveParamsSchema,
    result: FlutterEvalResolveResultSchema,
  },
  Close: {
    channelKey: "evalClose",
    params: FlutterEvalCloseParamsSchema,
    result: EvalReleaseResultSchema,
  },
} as const;

export const SdkModule = {
  RUNTIME: {
    NAME: "runtime",
    EVAL: "eval",
    RESOLVE: "resolve",
    EXECUTE: "execute",
    RELEASE: "release",
    FLUTTER_RESOLVE: "flutterResolve",
    FLUTTER_RELEASE: "flutterRelease",
  },
  INPUT: {
    NAME: "input",
    TYPE: "type",
    FILL: "fill",
    PERFORM_EDITOR_ACTION: "performEditorAction",
  },
  UI: { NAME: "ui", GET_TREE: "getTree", LOCATE: "locate" },
} as const;

/**
 * Wire method names between `mobileuse-daemon` and the App-side SDK.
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
  RUNTIME_EXECUTE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.EXECUTE}`,
  RUNTIME_RELEASE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.RELEASE}`,
  RUNTIME_FLUTTER_RESOLVE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.FLUTTER_RESOLVE}`,
  RUNTIME_FLUTTER_RELEASE: `${SdkModule.RUNTIME.NAME}.${SdkModule.RUNTIME.FLUTTER_RELEASE}`,
  INPUT_TYPE: `${SdkModule.INPUT.NAME}.${SdkModule.INPUT.TYPE}`,
  INPUT_FILL: `${SdkModule.INPUT.NAME}.${SdkModule.INPUT.FILL}`,
  INPUT_PERFORM_EDITOR_ACTION: `${SdkModule.INPUT.NAME}.${SdkModule.INPUT.PERFORM_EDITOR_ACTION}`,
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
  readonly androidDispatch?: "prepared" | "callerActive";
  readonly service?: SdkServices;
  readonly invalidArgsMessage: string;
  readonly invalidArgsErrorData?: SdkErrorDataSpec;
}

export interface SdkPlatformModuleSpec {
  readonly optional: boolean;
  readonly serviceName: string;
  readonly contextKind?: "request" | "eval";
}

export interface SdkServices {
  readonly android?: SdkPlatformModuleSpec & { readonly serviceType: string };
  readonly ios?: SdkPlatformModuleSpec & { readonly serviceType?: never };
}

export interface SdkModuleSpec {
  readonly key: string;
  readonly name: string;
  readonly version: number;
  readonly platforms: SdkServices;
  readonly methods: readonly SdkMethodSpec[];
}

const evalNotStartedErrorData: SdkErrorDataSpec = {
  schema: EvalErrorDataSchema,
  fields: {
    execution: { enumSchema: EvalExecutionSchema, value: "not_started" },
  },
};

const flutterEvalService: SdkServices = {
  android: {
    optional: true,
    serviceName: "flutterEvalService",
    serviceType: "FlutterEvalService",
  },
  ios: {
    optional: true,
    serviceName: "flutterEvalService",
  },
};

const editMethod = {
  result: InputEditResultSchema,
  platforms: ["android", "ios"],
  streaming: false,
  androidDispatch: "callerActive",
  invalidArgsMessage: "Invalid editor request",
  invalidArgsErrorData: {
    schema: InputEditErrorDataSchema,
    fields: { delivery: { enumSchema: InputEditFailureSchema, value: "not_sent" } },
  },
} as const;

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
        invalidArgsErrorData: evalNotStartedErrorData,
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
        key: "EXECUTE",
        name: SdkModule.RUNTIME.EXECUTE,
        params: IosEvalExecuteParamsSchema,
        result: EvalValueSchema,
        platforms: ["ios"],
        streaming: false,
        invalidArgsMessage: "Invalid eval execution request",
        invalidArgsErrorData: evalNotStartedErrorData,
      },
      {
        key: "RELEASE",
        name: SdkModule.RUNTIME.RELEASE,
        params: EvalReleaseParamsSchema,
        result: EvalReleaseResultSchema,
        platforms: ["ios"],
        streaming: false,
        invalidArgsMessage: "Invalid eval release request",
      },
      {
        key: "FLUTTER_RESOLVE",
        name: SdkModule.RUNTIME.FLUTTER_RESOLVE,
        params: FlutterEvalResolveRpcParamsSchema,
        result: FlutterEvalResolveResultSchema,
        platforms: ["android", "ios"],
        streaming: false,
        service: flutterEvalService,
        androidDispatch: "prepared",
        androidHandler: "resolveFlutter",
        invalidArgsMessage: "Invalid Flutter eval resolve request",
      },
      {
        key: "FLUTTER_RELEASE",
        name: SdkModule.RUNTIME.FLUTTER_RELEASE,
        params: EvalReleaseParamsSchema,
        result: EvalReleaseResultSchema,
        platforms: ["android", "ios"],
        streaming: false,
        service: flutterEvalService,
        androidDispatch: "callerActive",
        invalidArgsMessage: "Invalid Flutter eval release request",
      },
    ],
  },
  {
    key: "INPUT",
    name: SdkModule.INPUT.NAME,
    version: 1,
    platforms: {
      android: { optional: true, serviceName: "inputService", serviceType: "InputService" },
      ios: { optional: true, serviceName: "inputService" },
    },
    methods: [
      { ...editMethod, key: "TYPE", name: SdkModule.INPUT.TYPE, params: InputTypeParamsSchema },
      { ...editMethod, key: "FILL", name: SdkModule.INPUT.FILL, params: InputFillParamsSchema },
      {
        ...editMethod,
        key: "PERFORM_EDITOR_ACTION",
        name: SdkModule.INPUT.PERFORM_EDITOR_ACTION,
        params: InputPerformEditorActionParamsSchema,
      },
    ],
  },
];
