import type { EvalTarget } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { VmInstanceRef, VmIsolate, VmLibraryRef, VmServiceClient } from "./flutter-vm.ts";

interface ResolvedBridgeContext {
  readonly scope: Record<string, string>;
  readonly nullBindings: readonly string[];
  readonly targetLibId: string;
}

export async function resolveBridgeContext(
  client: VmServiceClient,
  isolate: VmIsolate,
  pinId: string | undefined,
  targetKind: EvalTarget["kind"],
  library: string | undefined,
  signal: AbortSignal,
): Promise<ResolvedBridgeContext> {
  const isolateId = isolate.id;
  const libs = isolate.libraries ?? [];
  const bridgeLibRef =
    libs.find((l) => l.uri === "package:mobileuse_flutter/src/eval_bridge.dart") ??
    libs.find((l) => l.uri.endsWith("/eval_bridge.dart"));
  if (!bridgeLibRef) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "mobileuse_flutter eval bridge library is not loaded in target isolate",
    );
  }
  const bridgeLib = await client.call<{ classes?: Array<{ id: string; name: string }> }>(
    "getObject",
    { isolateId, objectId: bridgeLibRef.id },
    signal,
  );
  const bridgeClassRef = bridgeLib.classes?.find((c) => c.name === "MobileUseEvalBridge");
  if (!bridgeClassRef) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "MobileUseEvalBridge class not found in target isolate",
    );
  }
  const bridgeClass = await client.call<{ fields?: Array<{ id: string; name: string }> }>(
    "getObject",
    { isolateId, objectId: bridgeClassRef.id },
    signal,
  );

  const readStaticField = async (name: string): Promise<string> => {
    const fieldRef = bridgeClass.fields?.find((f) => f.name === name);
    if (!fieldRef) {
      throw new RpcProtocolError("UNSUPPORTED", `MobileUseEvalBridge.${name} field not found`);
    }
    const field = await client.call<{ staticValue?: VmInstanceRef }>(
      "getObject",
      { isolateId, objectId: fieldRef.id },
      signal,
    );
    const val = field.staticValue;
    if (!val?.id || val.type === "@Sentinel") {
      throw new RpcProtocolError(
        "INTERNAL",
        `MobileUseEvalBridge.${name} is not initialized (${val?.valueAsString ?? val?.type ?? "missing"})`,
      );
    }
    return val.id;
  };

  if (!pinId) {
    const runtimeId = await readStaticField("runtime");
    return {
      scope: { muBridge: runtimeId },
      nullBindings: [],
      targetLibId: resolveTargetLibrary(isolate, library, undefined).id,
    };
  }

  const [runtimeId, pinsMapId] = await Promise.all([
    readStaticField("runtime"),
    readStaticField("_pendingPins"),
  ]);
  const scope: Record<string, string> = { muBridge: runtimeId };
  const nullBindings: string[] = [];

  const pinsMap = await client.call<{
    associations?: Array<{ key?: VmInstanceRef; value?: VmInstanceRef }>;
  }>("getObject", { isolateId, objectId: pinsMapId }, signal);
  const assoc = (pinsMap.associations ?? []).find((a) => a.key?.valueAsString === pinId);
  if (!assoc?.value?.id) {
    throw new RpcProtocolError("STALE_REF", `Flutter eval pin ${pinId} expired or missing`, {
      execution: "not_started",
    });
  }

  const pinEntry = await client.call<{
    fields?: Array<{ decl?: { name?: string }; value?: VmInstanceRef }>;
  }>("getObject", { isolateId, objectId: assoc.value.id }, signal);
  const fieldByName = new Map<string, VmInstanceRef>();
  for (const field of pinEntry.fields ?? []) {
    if (field.decl?.name && field.value) {
      fieldByName.set(field.decl.name, field.value);
    }
  }

  const isNodeTarget = targetKind === "node";
  const bindingNames = isNodeTarget ? ["self", "state", "widget", "renderObject"] : ["self"];
  for (const name of bindingNames) {
    const ref = fieldByName.get(name);
    if (ref?.id && ref.kind !== "Null") {
      scope[name] = ref.id;
    } else if (isNodeTarget && name !== "self") {
      nullBindings.push(name);
    } else {
      throw new RpcProtocolError("STALE_REF", `Flutter eval pin ${pinId} is missing ${name}`, {
        execution: "not_started",
      });
    }
  }

  let defaultLibraryUri: string | undefined;
  if (!library) {
    const primary =
      pickNonNull(fieldByName.get("state")) ??
      pickNonNull(fieldByName.get("widget")) ??
      pickNonNull(fieldByName.get("self"));
    if (primary?.class?.id) {
      const clsObj = await client.call<{ library?: { uri?: string } }>(
        "getObject",
        { isolateId, objectId: primary.class.id },
        signal,
      );
      defaultLibraryUri = clsObj.library?.uri;
    }
  }

  return {
    scope,
    nullBindings,
    targetLibId: resolveTargetLibrary(isolate, library, defaultLibraryUri).id,
  };
}

function pickNonNull(ref: VmInstanceRef | undefined): VmInstanceRef | undefined {
  return ref && ref.kind !== "Null" ? ref : undefined;
}

function resolveTargetLibrary(
  isolate: VmIsolate,
  requestedLibrary: string | undefined,
  defaultLibraryUri: string | undefined,
): VmLibraryRef {
  const libs = isolate.libraries ?? [];
  if (requestedLibrary) {
    const exact = libs.find((lib) => lib.uri === requestedLibrary);
    if (exact) return exact;
    const normalized = requestedLibrary.startsWith("/")
      ? requestedLibrary.slice(1)
      : requestedLibrary;
    const matches = libs.filter(
      (lib) => lib.uri.endsWith(`/${normalized}`) || lib.uri.endsWith(`:${normalized}`),
    );
    if (matches.length === 0) {
      throw new RpcProtocolError(
        "NOT_FOUND",
        `Library not found in target Flutter isolate: ${requestedLibrary}`,
        { execution: "not_started" },
      );
    }
    if (matches.length > 1) {
      throw new RpcProtocolError(
        "AMBIGUOUS",
        `Multiple libraries match "${requestedLibrary}": ${matches.map((m) => m.uri).join(", ")}`,
        { execution: "not_started" },
      );
    }
    return matches[0] as VmLibraryRef;
  }

  if (defaultLibraryUri) {
    const declared = libs.find((lib) => lib.uri === defaultLibraryUri);
    if (declared) return declared;
  }
  if (!isolate.rootLib?.id || !isolate.rootLib?.uri) {
    throw new RpcProtocolError("INTERNAL", "Target Flutter isolate has no root library");
  }
  return isolate.rootLib;
}
