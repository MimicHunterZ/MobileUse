import type {
  DiscriminatedUnionDef,
  FieldDef,
  FieldType as IrFieldType,
  ObjectDef,
  ShapeUnionDef,
  StringEnumDef,
  TypeDef,
} from "./ir.ts";
import { buildStreamContext, isFieldAlwaysPresent, type StreamContext } from "./stream.ts";

export type { DiscriminatedUnionDef, StringEnumDef };

export type FieldType =
  | Exclude<IrFieldType, { kind: "array" }>
  | { kind: "hostExtensions" }
  | { kind: "evalData" }
  | { kind: "array"; item: FieldType };

export interface EvalDataPlan {
  handleType?: string;
  summaryType?: string;
}

export interface ProtocolConstants {
  protocolVersion: number;
  maxFrameBytes: number;
  iosSimulatorPortStart: number;
  iosSimulatorPortEnd: number;
  iosEvalWorkerThreadName: string;
  methods: Record<string, string>;
  responses: string[];
  events: { method: string; params: string }[];
  flutter: {
    channel: string;
    snapshot: string;
    ready: string;
    iosArguments: { unit: string; flat: boolean };
  };
}

export interface FieldPlan {
  name: string;
  type: FieldType;
  optional: boolean;
  nullable: boolean;
  literalString?: string;
}

export type StreamValue =
  | Exclude<FieldType, { kind: "ref" | "array" }>
  | { kind: "stringEnum" }
  | { kind: "object" }
  | { kind: "array"; item: StreamValue }
  | { kind: "forest"; children: string; prefix: string };

export interface StreamPlan {
  headerOnly: boolean;
  opening: "inline" | "separate" | "trackFirst";
  fields: {
    name: string;
    optional: boolean;
    key: string;
    checkFirst: boolean;
    markWritten: boolean;
    value: StreamValue | { kind: "literal"; text: string; json: string };
  }[];
}

export interface ObjectPlan {
  kind: "object";
  name: string;
  fields: FieldPlan[];
  mutable?: boolean;
  strictKeys: boolean;
  literalFields: FieldPlan[];
  nonLiteralFields: FieldPlan[];
  stream?: StreamPlan;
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

export interface RpcMethodPlan {
  name: string;
  methodConst: string;
  shortConst: string;
  paramsType: string;
  resultType: string;
  streaming: boolean;
  serviceHandler: string;
  invalidArgsMessage: string;
  invalidArgsErrorData?: string;
}

export interface RpcModulePlan {
  name: string;
  moduleConst: string;
  version: number;
  optional: boolean;
  serviceName: string;
  methods: RpcMethodPlan[];
}

export interface GenerationPlan {
  types: PlanType[];
  rpcEnvelopeTypes: ReadonlySet<string>;
  streamable: ReadonlySet<string>;
  rpcSuccessEnvelope?: RpcSuccessEnvelopePlan;
  flutterPayload?: FlutterPayloadPlan;
  rpcModules: RpcModulePlan[];
  iosRpcModules: RpcModulePlan[];
  hostExtensions: boolean;
  evalData?: EvalDataPlan;
}

const RPC_ENVELOPE_ROOTS = ["RpcMessage", "RpcResponse", "RpcError"] as const;

function collectTypeRefs(type: FieldType, out: Set<string>): void {
  if (type.kind === "ref") {
    out.add(type.name);
  } else if (type.kind === "array") {
    collectTypeRefs(type.item, out);
  }
}

function hasRawJsonType(type: FieldType): boolean {
  if (type.kind === "jsonValue" || type.kind === "jsonObject") return true;
  if (type.kind === "array") return hasRawJsonType(type.item);
  return false;
}

function collectRpcEnvelopeTypes(types: readonly PlanType[]): Set<string> {
  const byName = new Map(types.map((t) => [t.name, t]));
  const result = new Set<string>();
  const stack: string[] = [...RPC_ENVELOPE_ROOTS];
  while (stack.length > 0) {
    const name = stack.pop();
    if (!name || result.has(name)) continue;
    const def = byName.get(name);
    if (!def) continue;
    result.add(name);
    if (def.kind === "shapeUnion") {
      for (const variant of def.variants) stack.push(variant.memberName);
    }
  }
  return result;
}

function planValue(type: FieldType, context: StreamContext): StreamValue {
  if (type.kind === "ref") {
    return context.byName.get(type.name)?.kind === "stringEnum"
      ? { kind: "stringEnum" }
      : { kind: "object" };
  }
  if (type.kind !== "array") return type;
  if (type.item.kind === "ref") {
    const child = context.recursiveFieldByObject.get(type.item.name);
    if (child) return { kind: "forest", children: child.name, prefix: `,"${child.name}":[` };
  }
  return { kind: "array", item: planValue(type.item, context) };
}

function planStream(name: string, fields: FieldPlan[], context: StreamContext): StreamPlan {
  const recursive = context.recursiveFieldByObject.get(name);
  const writable = fields.filter((f) => f.name !== recursive?.name);
  const firstRequired = writable.findIndex((field) => !field.optional);
  const lastConditional = firstRequired < 0 ? writable.length - 1 : firstRequired;
  return {
    headerOnly: recursive !== undefined,
    opening: firstRequired === 0 ? "inline" : lastConditional > 0 ? "trackFirst" : "separate",
    fields: writable.map(({ name, type, optional, literalString }, index) => {
      const prefix = index > lastConditional ? "," : firstRequired === 0 ? "{" : "";
      const key = `${prefix}"${name}":`;
      return {
        name,
        optional,
        key,
        checkFirst: index > 0 && index <= lastConditional,
        markWritten: index < lastConditional,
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
    mutable: def.mutable,
    strictKeys: def.strictKeys === true,
    fields,
    literalFields: fields.filter((f) => f.literalString !== undefined),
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
  const fields = snapshot.fields.map((field) => planField(snapshot.name, field));
  const nodeFields = node.fields.map((field) => planField(node.name, field));
  const byName = new Map(plannedTypes.map((t) => [t.name, t]));
  const reachable = new Set<string>();
  const stack: string[] = [];
  for (const field of [...fields, ...nodeFields]) {
    if (field.name === "parentId") continue;
    const refs = new Set<string>();
    collectTypeRefs(field.type, refs);
    for (const ref of refs) {
      if (ref !== "FlutterSnapshotNode") stack.push(ref);
    }
  }
  while (stack.length > 0) {
    const name = stack.pop();
    if (!name || reachable.has(name)) continue;
    const def = byName.get(name);
    if (!def) continue;
    reachable.add(name);
    if (def.kind === "object") {
      const refs = new Set<string>();
      for (const f of def.fields) collectTypeRefs(f.type, refs);
      for (const ref of refs) stack.push(ref);
    } else if (def.kind === "discriminatedUnion" || def.kind === "shapeUnion") {
      for (const v of def.variants) stack.push(v.memberName);
    }
  }
  return {
    fields,
    node: nodeFields,
    types: plannedTypes.filter((t) => reachable.has(t.name)),
  };
}

function planRpcModules(byName: ReadonlyMap<string, TypeDef>): RpcModulePlan[] {
  const modules: RpcModulePlan[] = [];
  if (
    byName.has("UiGetTreeParams") &&
    byName.has("UiGetTreeResult") &&
    byName.has("UiLocateParams") &&
    byName.has("UiLocateResult")
  ) {
    modules.push({
      name: "ui",
      moduleConst: "UI_MODULE",
      version: 1,
      optional: false,
      serviceName: "uiService",
      methods: [
        {
          name: "getTree",
          methodConst: "UI_GET_TREE",
          shortConst: "UI_GET_TREE_METHOD",
          paramsType: "UiGetTreeParams",
          resultType: "UiGetTreeResult",
          streaming: true,
          serviceHandler: "getTree",
          invalidArgsMessage: "Invalid tree request",
        },
        {
          name: "locate",
          methodConst: "UI_LOCATE",
          shortConst: "UI_LOCATE_METHOD",
          paramsType: "UiLocateParams",
          resultType: "UiLocateResult",
          streaming: false,
          serviceHandler: "locate",
          invalidArgsMessage: "Invalid locate request",
        },
      ],
    });
  }
  if (byName.has("AndroidEvalParams") && byName.has("EvalValue")) {
    modules.push({
      name: "runtime",
      moduleConst: "RUNTIME_MODULE",
      version: 1,
      optional: true,
      serviceName: "evalService",
      methods: [
        {
          name: "eval",
          methodConst: "RUNTIME_EVAL",
          shortConst: "RUNTIME_EVAL_METHOD",
          paramsType: "AndroidEvalParams",
          resultType: "EvalValue",
          streaming: false,
          serviceHandler: "evaluate",
          invalidArgsMessage: "Invalid eval request",
          invalidArgsErrorData: "EvalErrorData(EvalExecution.NOT_STARTED)",
        },
      ],
    });
  }
  return modules;
}

function planIosRpcModules(byName: ReadonlyMap<string, TypeDef>): RpcModulePlan[] {
  const modules: RpcModulePlan[] = [];
  if (
    byName.has("UiGetTreeParams") &&
    byName.has("UiGetTreeResult") &&
    byName.has("UiLocateParams") &&
    byName.has("UiLocateResult")
  ) {
    modules.push({
      name: "ui",
      moduleConst: "UI_MODULE",
      version: 1,
      optional: true,
      serviceName: "uiService",
      methods: [
        {
          name: "getTree",
          methodConst: "UI_GET_TREE",
          shortConst: "UI_GET_TREE_METHOD",
          paramsType: "UiGetTreeParams",
          resultType: "UiGetTreeResult",
          streaming: true,
          serviceHandler: "handleUiGetTree",
          invalidArgsMessage: "Invalid tree request",
        },
        {
          name: "locate",
          methodConst: "UI_LOCATE",
          shortConst: "UI_LOCATE_METHOD",
          paramsType: "UiLocateParams",
          resultType: "UiLocateResult",
          streaming: false,
          serviceHandler: "handleUiLocate",
          invalidArgsMessage: "Invalid locate request",
        },
      ],
    });
  }
  if (
    byName.has("IosEvalResolveParams") &&
    byName.has("IosEvalResolveResult") &&
    byName.has("IosEvalReleaseParams") &&
    byName.has("IosEvalReleaseResult")
  ) {
    modules.push({
      name: "runtime",
      moduleConst: "RUNTIME_MODULE",
      version: 1,
      optional: false,
      serviceName: "runtimeService",
      methods: [
        {
          name: "resolve",
          methodConst: "RUNTIME_RESOLVE",
          shortConst: "RUNTIME_RESOLVE_METHOD",
          paramsType: "IosEvalResolveParams",
          resultType: "IosEvalResolveResult",
          streaming: false,
          serviceHandler: "handleRuntimeResolve",
          invalidArgsMessage: "Invalid eval resolve request",
        },
        {
          name: "release",
          methodConst: "RUNTIME_RELEASE",
          shortConst: "RUNTIME_RELEASE_METHOD",
          paramsType: "IosEvalReleaseParams",
          resultType: "IosEvalReleaseResult",
          streaming: false,
          serviceHandler: "handleRuntimeRelease",
          invalidArgsMessage: "Invalid eval release request",
        },
      ],
    });
  }
  return modules;
}

export function buildGenerationPlan(
  defs: readonly TypeDef[],
  roots: readonly string[],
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
  const rpcEnvelopeTypes = collectRpcEnvelopeTypes(types);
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
  const rpcModules = planRpcModules(context.byName);
  const iosRpcModules = planIosRpcModules(context.byName);
  const hostExtensions = types.some(
    (def) =>
      def.kind === "object" && def.fields.some((field) => field.type.kind === "hostExtensions"),
  );
  const hasEvalData = types.some(
    (def) => def.kind === "object" && def.fields.some((field) => field.type.kind === "evalData"),
  );
  const evalData: EvalDataPlan | undefined = hasEvalData
    ? {
        handleType: context.byName.has("EvalHandle") ? "EvalHandle" : undefined,
        summaryType: context.byName.has("EvalValueSummary") ? "EvalValueSummary" : undefined,
      }
    : undefined;
  return {
    streamable: context.streamable,
    rpcEnvelopeTypes,
    rpcSuccessEnvelope: planRpcSuccessEnvelope(defs),
    flutterPayload,
    rpcModules,
    iosRpcModules,
    hostExtensions,
    evalData,
    types,
  };
}
