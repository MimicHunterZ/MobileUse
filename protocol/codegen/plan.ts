import type { TSchema } from "@sinclair/typebox";
import {
  FLUTTER_EVAL_EXTENSION,
  FLUTTER_EVAL_OPERATIONS,
  PingParamsSchema,
  SDK_OUTBOUND_EVENTS,
  type SdkErrorDataSpec,
  type SdkModuleSpec,
  type SdkPlatform,
  type SdkServices,
  SessionRejectParamsSchema,
  SessionWelcomeParamsSchema,
} from "../schema/index.ts";
import type {
  DiscriminatedUnionDef,
  FieldDef,
  FieldType as IrFieldType,
  ObjectDef,
  ShapeUnionDef,
  StringEnumDef,
  TypeDef,
} from "./ir.ts";
import { reachableTypes, references } from "./ir.ts";
import { buildStreamContext, isFieldAlwaysPresent, type StreamContext } from "./stream.ts";

export type { SdkModuleSpec as RpcModuleInput } from "../schema/methods.ts";
export type { DiscriminatedUnionDef, StringEnumDef };

export type FieldType =
  | Exclude<IrFieldType, { kind: "array" }>
  | { kind: "hostExtensions" }
  | { kind: "evalData" }
  | { kind: "array"; item: FieldType };

export interface EvalDataPlan {
  ownerType: string;
  valueField: string;
  handlesField: string;
  handleType: string | undefined;
  summaryType: string | undefined;
}

export interface ProtocolConstants {
  protocolVersion: number;
  maxFrameBytes: number;
  iosSimulatorPortStart: number;
  iosSimulatorPortEnd: number;
  iosEvalWorkerThreadName: string;
  methods: Record<string, string>;
  events: { method: string; params: string }[];
  flutter: {
    channel: string;
    snapshot: string;
    ready: string;
    evalResolve: string;
    evalRelease: string;
    evalClose: string;
    iosArguments: { unit: string; flat: boolean };
  };
}

export interface FieldPlan {
  name: string;
  type: FieldType;
  optional: boolean;
  nullable: boolean;
  literalString: string | undefined;
}

export type StreamValue =
  | Exclude<FieldType, { kind: "ref" | "array" }>
  | { kind: "stringEnum" }
  | { kind: "object"; name: string }
  | { kind: "array"; item: StreamValue }
  | { kind: "forest"; name: string; children: string; prefix: string };

export interface StreamPlan {
  headerOnly: boolean;
  inlineOpening: boolean;
  fields: {
    name: string;
    write: "raw" | "key" | "optional";
    key: string;
    value: StreamValue | { kind: "literal"; text: string; json: string };
  }[];
}

export interface ObjectPlan {
  kind: "object";
  name: string;
  fields: FieldPlan[];
  mutable: boolean;
  strictKeys: boolean;
  literalFields: (FieldPlan & { literalString: string })[];
  nonLiteralFields: FieldPlan[];
  stream: StreamPlan | undefined;
}

export interface ShapeUnionPlan {
  kind: "shapeUnion";
  name: string;
  variants: { memberName: string; checks: { key: string; present: boolean }[] }[];
}

export type PlanType = StringEnumDef | ObjectPlan | DiscriminatedUnionDef | ShapeUnionPlan;

export interface RpcSuccessEnvelopePlan {
  idField: string;
  resultField: string;
}

export interface FlutterPayloadPlan {
  fields: FieldPlan[];
  node: FieldPlan[];
  types: PlanType[];
}

export interface FlutterEvalOperationPlan {
  name: string;
  channelKey: (typeof FLUTTER_EVAL_OPERATIONS)[keyof typeof FLUTTER_EVAL_OPERATIONS]["channelKey"];
  paramsType: string;
  resultType: string;
}

export interface FlutterEvalPlan {
  operations: FlutterEvalOperationPlan[];
  paramsTypes: PlanType[];
  resultTypes: PlanType[];
  extension: { method: string; params: PlanType; error: PlanType } | undefined;
}

export interface RpcErrorDataPlan {
  typeName: string;
  fields: { name: string; enumType: string; wireValue: string }[];
}

export type RpcServicePlan<P extends SdkPlatform> = NonNullable<SdkServices[P]> & {
  flagName: string;
};

export interface RpcMethodPlan<P extends SdkPlatform> {
  name: string;
  qualifiedName: string;
  methodConst: string;
  shortConst: string;
  paramsType: string;
  resultType: string;
  streaming: boolean;
  serviceHandler: string;
  service: RpcServicePlan<P>;
  dispatchKind: "request" | "eval" | "prepared" | "callerActive";
  invalidArgsMessage: string;
  invalidArgsErrorData: RpcErrorDataPlan | undefined;
}

export interface RpcModuleServiceGroup<P extends SdkPlatform> {
  serviceName: string;
  optional: boolean;
  flagName: string;
  methods: RpcMethodPlan<P>[];
}

export interface RpcModulePlan<P extends SdkPlatform> {
  name: string;
  moduleConst: string;
  version: number;
  alwaysPresent: boolean;
  methods: RpcMethodPlan<P>[];
  serviceGroups: RpcModuleServiceGroup<P>[];
}

interface WireCodec {
  def: PlanType;
  encode: boolean;
  decode: boolean;
}

export interface TransportPlan<P extends SdkPlatform = SdkPlatform> {
  modules: RpcModulePlan<P>[];
  services: RpcServicePlan<P>[];
  responses: ReadonlySet<string>;
  sdk: WireCodec[];
  test: WireCodec[];
  valueTrees: Record<"sdk" | "test", ValueTreeCodec[]>;
}

export interface GenerationPlan {
  types: PlanType[];
  transport: { [P in SdkPlatform]: TransportPlan<P> };
  rpcEnvelopeTypes: ReadonlySet<string>;
  streamable: ReadonlySet<string>;
  rpcSuccessEnvelope: RpcSuccessEnvelopePlan | undefined;
  flutterPayload: FlutterPayloadPlan | undefined;
  flutterEval: FlutterEvalPlan | undefined;
  hostExtensions: boolean;
  evalData: EvalDataPlan | undefined;
}

export interface ValueTreeCodec {
  typeName: "ExtValue" | "EvalData";
  operation: "decode" | "encode" | "write";
  variants: [tag: string, type: string][];
}

const RPC_ENVELOPE_ROOTS = ["RpcMessage", "RpcResponse", "RpcError"] as const;

function hasRawJsonType(type: FieldType): boolean {
  if (type.kind === "jsonValue" || type.kind === "jsonObject") return true;
  if (type.kind === "array") return hasRawJsonType(type.item);
  return false;
}

function planValue(type: FieldType, context: StreamContext): StreamValue {
  if (type.kind === "ref") {
    return context.byName.get(type.name)?.kind === "stringEnum"
      ? { kind: "stringEnum" }
      : { kind: "object", name: type.name };
  }
  if (type.kind !== "array") return type;
  if (type.item.kind === "ref") {
    const child = context.recursiveFieldByObject.get(type.item.name);
    if (child)
      return {
        kind: "forest",
        name: type.item.name,
        children: child.name,
        prefix: `,"${child.name}":[`,
      };
  }
  return { kind: "array", item: planValue(type.item, context) };
}

function planStream(name: string, fields: FieldPlan[], context: StreamContext): StreamPlan {
  const recursive = context.recursiveFieldByObject.get(name);
  const writable = fields.filter((f) => f.name !== recursive?.name);
  const firstRequired = writable.findIndex((field) => !field.optional);
  return {
    headerOnly: recursive !== undefined,
    inlineOpening: firstRequired === 0,
    fields: writable.map(({ name, type, optional, literalString }, index) => {
      // A required member after leading optionals needs a runtime separator decision.
      const write = optional ? "optional" : index > 0 && index === firstRequired ? "key" : "raw";
      const prefix = write === "raw" ? (index === 0 ? "{" : ",") : "";
      const key = `${prefix}"${name}":`;
      return {
        name,
        write,
        key,
        value:
          literalString === undefined
            ? planValue(type, context)
            : { kind: "literal", text: literalString, json: key + JSON.stringify(literalString) },
      };
    }),
  };
}

function planFieldType(owner: string, field: FieldDef): FieldType {
  if (owner === "RawNode" && field.name === "ext") {
    if (field.type.kind !== "jsonObject") {
      throw new Error(`Expected RawNode.ext to be jsonObject, got ${field.type.kind}`);
    }
    return { kind: "hostExtensions" };
  }
  if (owner === "EvalValue" && field.name === "value") {
    if (field.type.kind !== "jsonValue") {
      throw new Error(`Expected EvalValue.value to be jsonValue, got ${field.type.kind}`);
    }
    return { kind: "evalData" };
  }
  return field.type;
}

function planField(owner: string, field: FieldDef): FieldPlan {
  return {
    name: field.name,
    type: planFieldType(owner, field),
    optional: !isFieldAlwaysPresent(field),
    nullable: field.nullable,
    literalString: field.literalString,
  };
}

function planObject(def: ObjectDef, context: StreamContext): ObjectPlan {
  const fields = def.fields.map((field) => planField(def.name, field));
  return {
    kind: def.kind,
    name: def.name,
    mutable: def.mutable === true,
    strictKeys: def.strictKeys === true,
    fields,
    literalFields: fields.filter(
      (f): f is FieldPlan & { literalString: string } => f.literalString !== undefined,
    ),
    nonLiteralFields: fields.filter((f) => f.literalString === undefined),
    stream: context.streamable.has(def.name) ? planStream(def.name, fields, context) : undefined,
  };
}

function planShapeUnion(def: ShapeUnionDef): ShapeUnionPlan {
  return {
    kind: def.kind,
    name: def.name,
    variants: def.variants.map(({ memberName, requiredKeys, forbiddenKeys }) => ({
      memberName,
      checks: [
        ...requiredKeys.map((key) => ({ key, present: true })),
        ...forbiddenKeys.map((key) => ({ key, present: false })),
      ],
    })),
  };
}

function planRpcSuccessEnvelope(defs: readonly TypeDef[]): RpcSuccessEnvelopePlan | undefined {
  const def = defs.find(
    (entry): entry is ObjectDef => entry.kind === "object" && entry.name === "RpcSuccessResponse",
  );
  if (!def) return undefined;
  const idField = def.fields.find((f) => f.type.kind === "string");
  const resultField = def.fields.find((f) => f.type.kind === "jsonValue");
  if (!idField || !resultField || def.fields.length !== 2) {
    throw new Error(
      "RpcSuccessResponse must have exactly one string id field and one jsonValue result field",
    );
  }
  return { idField: idField.name, resultField: resultField.name };
}

function planFlutterPayload(
  context: StreamContext,
  plannedTypes: readonly PlanType[],
): FlutterPayloadPlan | undefined {
  const snapshot = context.byName.get("FlutterSnapshot");
  if (!snapshot || !context.byName.has("RawNode")) return undefined;
  const node = context.byName.get("FlutterSnapshotNode");
  const raw = context.byName.get("RawNode");
  if (snapshot.kind !== "object" || node?.kind !== "object" || raw?.kind !== "object")
    throw new Error("Flutter snapshot needs a node and RawNode");
  for (const field of node.fields) {
    if (field.name === "parentId" || field.name === "children") continue;
    const target = raw.fields.find((f) => f.name === field.name);
    if (!target || JSON.stringify(target.type) !== JSON.stringify(field.type))
      throw new Error(`Flutter field ${field.name} has no matching RawNode field`);
  }
  const reachable = reachableTypes(context.byName, [snapshot.name, node.name], (def) => {
    if (def !== snapshot && def !== node) return references(def);
    return references({ ...def, fields: def.fields.filter((field) => field.name !== "parentId") });
  });
  return {
    fields: snapshot.fields.map((field) => planField(snapshot.name, field)),
    node: node.fields.map((field) => planField(node.name, field)),
    types: plannedTypes.filter((t) => reachable.has(t.name)),
  };
}

function planFlutterEval(
  context: StreamContext,
  plannedTypes: readonly PlanType[],
  plannedByName: ReadonlyMap<string, PlanType>,
): FlutterEvalPlan | undefined {
  const operations = Object.entries(FLUTTER_EVAL_OPERATIONS).map(([name, op]) => ({
    name,
    channelKey: op.channelKey,
    paramsType: schemaId(op.params, `Flutter ${op.channelKey} params`),
    resultType: schemaId(op.result, `Flutter ${op.channelKey} result`),
  }));
  const paramsRoots = operations.map((op) => op.paramsType);
  const resultRoots = operations.map((op) => op.resultType);
  if (![...paramsRoots, ...resultRoots].some((name) => plannedByName.has(name))) return undefined;
  for (const op of operations) {
    for (const name of [op.paramsType, op.resultType]) {
      if (!plannedByName.has(name))
        throw new Error(`Flutter ${op.channelKey} references unknown schema "${name}"`);
    }
  }
  const paramsReachable = reachableTypes(context.byName, paramsRoots, references);
  const resultReachable = reachableTypes(context.byName, resultRoots, references);
  const params = plannedByName.get("FlutterEvalExtensionParams");
  const error = plannedByName.get("FlutterEvalExtensionError");
  if (Boolean(params) !== Boolean(error))
    throw new Error("Incomplete Flutter eval extension contract");
  return {
    operations,
    paramsTypes: plannedTypes.filter((t) => paramsReachable.has(t.name)),
    resultTypes: plannedTypes.filter((t) => resultReachable.has(t.name)),
    extension: params && error ? { method: FLUTTER_EVAL_EXTENSION, params, error } : undefined,
  };
}

function pascalCase(name: string): string {
  return name.slice(0, 1).toUpperCase() + name.slice(1);
}

function schemaId(schema: TSchema, label: string): string {
  const id = schema.$id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error(`Missing $id on ${label} schema`);
  }
  return id;
}

function planErrorData(
  input: SdkErrorDataSpec,
  byName: ReadonlyMap<string, TypeDef>,
  methodLabel: string,
): RpcErrorDataPlan {
  const typeName = schemaId(input.schema, `${methodLabel} errorData`);
  const def = byName.get(typeName);
  if (def?.kind !== "object") {
    throw new Error(`RPC errorData schema "${typeName}" for ${methodLabel} must be an object`);
  }
  const fields: RpcErrorDataPlan["fields"] = [];
  for (const [fieldName, fieldSpec] of Object.entries(input.fields)) {
    if (!def.fields.some((f) => f.name === fieldName)) {
      throw new Error(`RPC errorData "${typeName}" has no field "${fieldName}"`);
    }
    const enumType = schemaId(fieldSpec.enumSchema, `${typeName}.${fieldName}`);
    const enumDef = byName.get(enumType);
    if (enumDef?.kind !== "stringEnum" || !enumDef.values.includes(fieldSpec.value)) {
      throw new Error(
        `RPC errorData "${typeName}.${fieldName}" value "${fieldSpec.value}" is not in enum "${enumType}"`,
      );
    }
    fields.push({ name: fieldName, enumType, wireValue: fieldSpec.value });
  }
  return { typeName, fields };
}

function validateAndroidService(spec: SdkServices["android"], label: string): void {
  if (spec && (typeof spec.serviceType !== "string" || !spec.serviceType.trim())) {
    throw new Error(`Android serviceType is required for ${label}`);
  }
}

function planPlatformRpcModules<P extends SdkPlatform>(
  byName: ReadonlyMap<string, TypeDef>,
  sdkModules: readonly SdkModuleSpec[],
  platform: P,
): RpcModulePlan<P>[] {
  const modules: RpcModulePlan<P>[] = [];
  for (const mod of sdkModules) {
    const platformSpec = mod.platforms[platform];
    if (!platformSpec) continue;
    if (platform === "android") validateAndroidService(mod.platforms.android, mod.name);
    const methods: RpcMethodPlan<P>[] = [];
    for (const method of mod.methods) {
      if (!method.platforms.includes(platform)) continue;
      const paramsType = schemaId(method.params, `${mod.name}.${method.name} params`);
      const resultType = schemaId(method.result, `${mod.name}.${method.name} result`);
      if (!byName.has(paramsType) || !byName.has(resultType)) {
        throw new Error(
          `RPC method "${mod.name}.${method.name}" references unknown schema (${paramsType} -> ${resultType})`,
        );
      }
      if (platform === "android")
        validateAndroidService(method.service?.android, `${mod.name}.${method.name}`);
      const service = method.service?.[platform] ?? platformSpec;
      const qualifiedName = `${pascalCase(mod.name)}${pascalCase(method.name)}`;
      const serviceHandler =
        platform === "android" ? (method.androidHandler ?? method.name) : `handle${qualifiedName}`;
      methods.push({
        name: method.name,
        qualifiedName,
        methodConst: `${mod.key}_${method.key}`,
        shortConst: `${mod.key}_${method.key}_METHOD`,
        paramsType,
        resultType,
        streaming: method.streaming,
        serviceHandler,
        service: { ...service, flagName: `has${pascalCase(service.serviceName)}` },
        dispatchKind:
          (platform === "android" && method.androidDispatch) || service.contextKind || "request",
        invalidArgsMessage: method.invalidArgsMessage,
        invalidArgsErrorData: method.invalidArgsErrorData
          ? planErrorData(method.invalidArgsErrorData, byName, `${mod.name}.${method.name}`)
          : undefined,
      });
    }
    if (methods.length === 0) continue;
    const serviceGroupMap = new Map<string, RpcModuleServiceGroup<P>>();
    for (const m of methods) {
      const { serviceName, optional, flagName } = m.service;
      const existing = serviceGroupMap.get(serviceName);
      if (existing) {
        existing.methods.push(m);
      } else {
        serviceGroupMap.set(serviceName, { serviceName, optional, flagName, methods: [m] });
      }
    }
    const serviceGroups = [...serviceGroupMap.values()];
    modules.push({
      name: mod.name,
      moduleConst: `${mod.key}_MODULE`,
      version: mod.version,
      alwaysPresent: serviceGroups.some((g) => !g.optional),
      methods,
      serviceGroups,
    });
  }
  return modules;
}

function collectPlatformServices<P extends SdkPlatform>(
  modules: readonly RpcModulePlan<P>[],
): RpcServicePlan<P>[] {
  const byName = new Map<string, RpcServicePlan<P>>();
  for (const mod of modules) {
    for (const { service } of mod.methods) {
      const existing = byName.get(service.serviceName);
      if (
        existing &&
        (existing.optional !== service.optional || existing.serviceType !== service.serviceType)
      ) {
        throw new Error(`Conflicting RPC service declarations for ${service.serviceName}`);
      }
      byName.set(service.serviceName, service);
    }
  }
  return [...byName.values()];
}

function planEvalData(byName: ReadonlyMap<string, PlanType>): EvalDataPlan | undefined {
  const owner = byName.get("EvalValue");
  if (!owner) return undefined;
  if (owner.kind !== "object") throw new Error("EvalValue must be an object");
  const value = owner.fields.find((field) => field.type.kind === "evalData");
  const handles = owner.fields.find((field) => field.name === "handles");
  if (!value || value.optional) throw new Error("EvalValue.value must be required");
  if (handles?.type.kind !== "array" || handles.type.item.kind !== "string" || handles.optional) {
    throw new Error("EvalValue.handles must be a required string array");
  }
  return {
    ownerType: owner.name,
    valueField: value.name,
    handlesField: handles.name,
    handleType: byName.has("EvalHandle") ? "EvalHandle" : undefined,
    summaryType: byName.has("EvalValueSummary") ? "EvalValueSummary" : undefined,
  };
}

export function buildGenerationPlan(
  defs: readonly TypeDef[],
  roots: readonly string[],
  sdkModules: readonly SdkModuleSpec[] = [],
): GenerationPlan {
  const context = buildStreamContext(defs, roots);
  const hasFlutterPayload = context.byName.has("FlutterSnapshot") && context.byName.has("RawNode");
  const types: PlanType[] = defs
    .filter(
      (def) => !hasFlutterPayload || !["FlutterSnapshot", "FlutterSnapshotNode"].includes(def.name),
    )
    .map((def) => {
      if (def.kind === "object") return planObject(def, context);
      if (def.kind === "shapeUnion") return planShapeUnion(def);
      return def;
    });
  const plannedByName = new Map(types.map((t) => [t.name, t]));
  const rpcEnvelopeTypes = reachableTypes(context.byName, RPC_ENVELOPE_ROOTS, (def) =>
    def.kind === "shapeUnion" ? references(def) : [],
  );
  for (const def of types) {
    if (def.kind !== "object" || rpcEnvelopeTypes.has(def.name)) continue;
    for (const field of def.fields) {
      if (hasRawJsonType(field.type)) {
        throw new Error(
          `Non-envelope DTO "${def.name}.${field.name}" must not expose raw JsonValue/JsonObject`,
        );
      }
    }
  }
  const flutterPayload = planFlutterPayload(context, types);
  const flutterEval = planFlutterEval(context, types, plannedByName);

  const hostExtensions = types.some(
    (def) =>
      def.kind === "object" && def.fields.some((field) => field.type.kind === "hostExtensions"),
  );
  const evalData = planEvalData(plannedByName);

  // Dynamic fields follow their enclosing codec, including ordinary readers
  // or writers used by another RPC.
  function valueTrees(codecs: readonly WireCodec[], target: "sdk" | "test"): ValueTreeCodec[] {
    const result: ValueTreeCodec[] = [];
    for (const { def, encode, decode } of codecs) {
      if (def.kind !== "object") continue;
      const variants: ValueTreeCodec["variants"] = [];
      let typeName: ValueTreeCodec["typeName"];
      if (hostExtensions && def.name === "RawNode") {
        typeName = "ExtValue";
      } else if (def.name === evalData?.ownerType) {
        typeName = "EvalData";
        if (evalData.handleType) variants.push(["Handle", evalData.handleType]);
        if (evalData.summaryType) variants.push(["Summary", evalData.summaryType]);
      } else continue;
      if (decode) result.push({ typeName, operation: "decode", variants });
      if (encode) result.push({ typeName, operation: "encode", variants });
      if (target === "sdk" && def.stream) result.push({ typeName, operation: "write", variants });
    }
    return result;
  }

  function transport<P extends SdkPlatform>(platform: P): TransportPlan<P> {
    const modules = planPlatformRpcModules(context.byName, sdkModules, platform);
    const services = collectPlatformServices(modules);
    const responses = new Set<string>();
    function finish(sdk: WireCodec[], test: WireCodec[]): TransportPlan<P> {
      return {
        modules,
        services,
        responses,
        sdk,
        test,
        valueTrees: { sdk: valueTrees(sdk, "sdk"), test: valueTrees(test, "test") },
      };
    }
    if (!sdkModules.length) {
      const sdk = types.map((def) => ({ def, encode: true, decode: true }));
      return finish(sdk, []);
    }

    // Envelopes travel both ways. A payload may be shared between requests and replies.
    const incoming = [PingParamsSchema, SessionRejectParamsSchema, SessionWelcomeParamsSchema];
    const outgoing = Object.values(SDK_OUTBOUND_EVENTS);
    const inbound = incoming.map((schema) => schemaId(schema, "Session event"));
    const outbound = outgoing.map((schema) => schemaId(schema, "Session event"));
    // A standalone writer (e.g. debugger output) can also have a normal wire encoder.
    const standalone = new Set(roots);
    for (const { methods } of modules) {
      for (const { paramsType, resultType, invalidArgsErrorData, streaming } of methods) {
        inbound.push(paramsType);
        if (streaming && context.streamable.has(resultType)) standalone.delete(resultType);
        else responses.add(resultType);
        if (invalidArgsErrorData) outbound.push(invalidArgsErrorData.typeName);
      }
    }
    const requests = reachableTypes(context.byName, [...rpcEnvelopeTypes, ...inbound], references);
    const replies = reachableTypes(
      context.byName,
      [...rpcEnvelopeTypes, ...outbound, ...responses, ...standalone],
      references,
    );
    // The peer sends requests and checks individual streamed nodes against a separate encoder.
    const peerEncoders = reachableTypes(context.byName, [...inbound, "RawNode"], references);
    const sdk: WireCodec[] = [];
    const test: WireCodec[] = [];
    for (const def of types) {
      const encode = replies.has(def.name);
      const decode = requests.has(def.name);
      if (!encode && !decode && !context.streamable.has(def.name)) continue;
      sdk.push({ def, encode, decode });
      const peerEncode = !encode && peerEncoders.has(def.name);
      if (peerEncode || !decode) test.push({ def, encode: peerEncode, decode: !decode });
    }
    return finish(sdk, test);
  }

  return {
    transport: { android: transport("android"), ios: transport("ios") },
    streamable: context.streamable,
    rpcEnvelopeTypes,
    rpcSuccessEnvelope: planRpcSuccessEnvelope(defs),
    flutterPayload,
    flutterEval,
    hostExtensions,
    evalData,
    types,
  };
}
