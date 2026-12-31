import type { EvalTarget, FlutterEvalResolveResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { isVmObject, type VmObject, type VmServiceClient } from "./flutter-vm.ts";

function objects(value: unknown): VmObject[] {
  if (value == null) return [];
  if (Array.isArray(value) && value.every(isVmObject)) return value;
  throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid Dart VM Service object list");
}

function stringField(value: unknown, key: string) {
  const field = isVmObject(value) ? value[key] : undefined;
  return typeof field === "string" ? field : undefined;
}

interface VmLibrary extends VmObject {
  id: string;
  uri: string;
}

function isVmLibrary(value: VmObject): value is VmLibrary {
  const { id, uri } = value;
  return typeof id === "string" && typeof uri === "string";
}

function memberId(value: unknown, name: string) {
  const member = objects(value).find(({ name: candidate }) => candidate === name);
  return stringField(member, "id");
}

export async function resolveBridgeContext(
  client: VmServiceClient,
  { isolateId, pinId }: Pick<FlutterEvalResolveResult, "isolateId" | "pinId">,
  targetKind: EvalTarget["kind"],
  library: string | undefined,
  signal: AbortSignal,
) {
  const { id, libraries: refs, rootLib } = await client.call("getIsolate", { isolateId }, signal);
  const libraries = objects(refs);
  if (!libraries.every(isVmLibrary)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid Dart library reference");
  }
  const bridge =
    libraries.find(({ uri }) => uri === "package:mobileuse_flutter/src/eval_bridge.dart") ??
    libraries.find(({ uri }) => uri.endsWith("/eval_bridge.dart"));
  if (!bridge) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "mobileuse_flutter eval bridge library is not loaded in target isolate",
    );
  }

  if (id !== isolateId) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected Flutter isolate");
  }
  const getObject = (objectId: string) => client.call("getObject", { isolateId, objectId }, signal);
  const { classes } = await getObject(bridge.id);
  const bridgeClass = memberId(classes, "MobileUseEvalBridge");
  if (!bridgeClass) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "MobileUseEvalBridge class not found in target isolate",
    );
  }
  const { fields: classFields } = await getObject(bridgeClass);
  const pinsField = memberId(classFields, "_pendingPins");
  if (!pinsField) {
    throw new RpcProtocolError("UNSUPPORTED", "MobileUseEvalBridge._pendingPins field not found");
  }
  const { staticValue } = await getObject(pinsField);
  const pins = stringField(staticValue, "id");
  if (!pins || stringField(staticValue, "type") === "@Sentinel") {
    throw new RpcProtocolError("INTERNAL", "MobileUseEvalBridge._pendingPins is not initialized");
  }
  const { associations } = await getObject(pins);
  const { value: pin } =
    objects(associations).find(({ key }) => stringField(key, "valueAsString") === pinId) ?? {};
  const muPin = stringField(pin, "id");
  if (!muPin) {
    throw new RpcProtocolError("STALE_REF", `Flutter eval pin ${pinId} expired or missing`, {
      execution: "not_started",
    });
  }

  const scope: Record<string, string> = { muPin };
  const nullBindings: string[] = [];
  let defaultUri: string | undefined;
  if (targetKind !== "unbound") {
    const { fields: entries } = await getObject(muPin);
    const fields = new Map<string, VmObject>();
    for (const { decl, value } of objects(entries)) {
      const name = stringField(decl, "name");
      if (!name || !isVmObject(value)) continue;
      if (stringField(value, "kind") === "Null") fields.delete(name);
      else fields.set(name, value);
    }
    const names = targetKind === "node" ? ["self", "state", "widget", "renderObject"] : ["self"];
    for (const name of names) {
      const id = stringField(fields.get(name), "id");
      if (id) scope[name] = id;
      else if (name !== "self") nullBindings.push(name);
      else
        throw new RpcProtocolError("STALE_REF", `Flutter eval pin ${pinId} is missing ${name}`, {
          execution: "not_started",
        });
    }
    if (!library) {
      const { class: primary } =
        fields.get("state") ?? fields.get("widget") ?? fields.get("self") ?? {};
      const classId = stringField(primary, "id");
      if (classId) {
        const { library: declared } = await getObject(classId);
        defaultUri = stringField(declared, "uri");
      }
    }
  }

  const rootLibraryUri = stringField(rootLib, "uri");
  const targetLibId =
    resolveTargetLibrary(libraries, library, defaultUri) ??
    (rootLibraryUri && stringField(rootLib, "id"));
  if (!targetLibId)
    throw new RpcProtocolError("INTERNAL", "Target Flutter isolate has no root library");
  return { scope, nullBindings, targetLibId, rootLibraryUri };
}

function resolveTargetLibrary(
  libraries: readonly VmLibrary[],
  requested: string | undefined,
  defaultUri: string | undefined,
) {
  if (!requested)
    return defaultUri ? libraries.find(({ uri }) => uri === defaultUri)?.id : undefined;
  const exact = libraries.find(({ uri }) => uri === requested);
  if (exact) return exact.id;
  const suffix = requested.replace(/^\//, "");
  const matches = libraries.filter(
    ({ uri }) => uri.endsWith(`/${suffix}`) || uri.endsWith(`:${suffix}`),
  );
  const [first] = matches;
  if (!first) {
    throw new RpcProtocolError(
      "NOT_FOUND",
      `Library not found in target Flutter isolate: ${requested}`,
      {
        execution: "not_started",
      },
    );
  }
  if (matches.length > 1) {
    throw new RpcProtocolError(
      "AMBIGUOUS",
      `Multiple libraries match "${requested}": ${matches.map((m) => m.uri).join(", ")}`,
      { execution: "not_started" },
    );
  }
  return first.id;
}
