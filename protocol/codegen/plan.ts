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
  evalJsonTypes: string[];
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
  literalFields: FieldPlan[];
  nonLiteralFields: FieldPlan[];
  stream?: StreamPlan;
}

export interface ShapeUnionPlan {
  kind: "shapeUnion";
  name: string;
  variants: { memberName: string; checks: { key: string; present: boolean }[] }[];
}

export interface RpcSuccessEnvelopePlan {
  idField: string;
  resultField: string;
}

export interface GenerationPlan {
  types: (StringEnumDef | ObjectPlan | DiscriminatedUnionDef | ShapeUnionPlan)[];
  streamable: ReadonlySet<string>;
  rpcSuccessEnvelope?: RpcSuccessEnvelopePlan;
  flutterPayload?: { fields: FieldPlan[]; node: FieldPlan[] };
  hostExtensions: boolean;
  evalData?: EvalDataPlan;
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
    literalString: field.literalString,
  };
}

function planObject(def: ObjectDef, context: StreamContext): ObjectPlan {
  const fields = def.fields.map((field) => planField(def.name, field));
  return {
    kind: def.kind,
    name: def.name,
    mutable: def.mutable,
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

function planFlutterPayload(context: StreamContext): GenerationPlan["flutterPayload"] {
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
  return {
    fields: snapshot.fields.map((field) => planField(snapshot.name, field)),
    node: node.fields.map((field) => planField(node.name, field)),
  };
}

export function buildGenerationPlan(
  defs: readonly TypeDef[],
  roots: readonly string[],
): GenerationPlan {
  const context = buildStreamContext(defs, roots);
  const flutterPayload = planFlutterPayload(context);
  const types = defs
    .filter(
      (def) => !flutterPayload || !["FlutterSnapshot", "FlutterSnapshotNode"].includes(def.name),
    )
    .map((def) => {
      if (def.kind === "object") return planObject(def, context);
      if (def.kind === "shapeUnion") return planShapeUnion(def);
      return def;
    });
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
    rpcSuccessEnvelope: planRpcSuccessEnvelope(defs),
    flutterPayload,
    hostExtensions,
    evalData,
    types,
  };
}
