import type { RpcErrorDataPlan, RpcMethodPlan, RpcModulePlan, RpcServicePlan } from "../plan.ts";
import { kotlinIdent, toEnumIdentifier } from "./types.ts";

export function invalidArgsException(method: RpcMethodPlan<"android">) {
  return method.invalidArgsErrorData?.typeName === "InputEditErrorData"
    ? "InputEditException"
    : "MobileUseException";
}

function formatKotlinErrorData(data: RpcErrorDataPlan): string {
  const args = data.fields
    .map((f) => `${kotlinIdent(f.name)} = ${f.enumType}.${toEnumIdentifier(f.wireValue)}`)
    .join(", ");
  return `${data.typeName}(${args})`;
}

function emitKotlinServiceCall(m: RpcMethodPlan<"android">, target: string): string[] {
  const result = `            val result: ${m.resultType} =`;
  const requireSession =
    '            if (prepared == null) throw MobileUseException(ErrorCode.STALE_REF, "Node session expired")';
  switch (m.dispatchKind) {
    case "prepared":
      return [
        requireSession,
        `${result} prepared.${m.serviceHandler}(${target}, params, callerActive)`,
      ];
    case "callerActive":
      return [`${result} ${target}.${m.serviceHandler}(params, callerActive)`];
    case "request":
      return [
        requireSession,
        `${result} ${target}.${m.serviceHandler}(params, RequestContext(prepared.registry, callerActive, perfCtx))`,
      ];
    case "eval":
      return [
        requireSession,
        `${result} ${target}.${m.serviceHandler}(params, EvalRequestContext(prepared.registry, prepared.objects, callerActive, perfCtx))`,
      ];
  }
}

export function emitKotlinDispatcher(
  modules: readonly RpcModulePlan<"android">[],
  services: readonly RpcServicePlan<"android">[],
): string[] {
  const optionalServices = services.filter((s) => s.optional);
  const flagParams = optionalServices.map((svc) => `${svc.flagName}: Boolean`).join(", ");
  const serviceParams = services.map(
    (svc) => `        ${svc.serviceName}: ${svc.serviceType}${svc.optional ? "?" : ""},`,
  );

  const lines: string[] = [
    "internal object GeneratedDispatcher {",
    `    internal fun descriptors(${flagParams}): List<ModuleDescriptor> = buildList {`,
  ];
  for (const mod of modules) {
    const methodsVar = `${mod.name}Methods`;
    lines.push(`        val ${methodsVar} = buildList {`);
    for (const group of mod.serviceGroups) {
      const indent = group.optional ? "                " : "            ";
      if (group.optional) lines.push(`            if (${group.flagName}) {`);
      for (const m of group.methods) {
        lines.push(`${indent}add(ProtocolMethods.${m.shortConst})`);
      }
      if (group.optional) lines.push("            }");
    }
    lines.push("        }");
    const addStmt = `add(ModuleDescriptor(name = ProtocolMethods.${mod.moduleConst}, version = ${mod.version}, methods = ${methodsVar}))`;
    if (mod.alwaysPresent) {
      lines.push(`        ${addStmt}`);
    } else {
      lines.push(
        `        if (${methodsVar}.isNotEmpty()) {`,
        `            ${addStmt}`,
        "        }",
      );
    }
  }
  lines.push(
    "    }",
    "",
    "    internal fun validateMethod(method: String, modules: List<ModuleDescriptor>): String? {",
    "        val dot = method.indexOf('.')",
    "        if (dot <= 0 || dot == method.lastIndex) {",
    "            return \"Invalid method name '$method': expected <module>.<method>\"",
    "        }",
    "        val moduleName = method.substring(0, dot)",
    "        val methodName = method.substring(dot + 1)",
    "        val descriptor = modules.firstOrNull { it.name == moduleName }",
    "            ?: return \"Module '$moduleName' is not registered\"",
    "        if (methodName !in descriptor.methods) {",
    "            return \"Method '$method' is not declared by module '$moduleName'\"",
    "        }",
    "        return null",
    "    }",
    "",
    "    private inline fun <T> RpcRequest.decode(",
    "        read: (Map<String, JsonValue>?) -> T,",
    "        invalid: () -> RuntimeException,",
    "    ): T = try {",
    "        read(params)",
    "    } catch (_: ProtocolDecodeException) {",
    "        throw invalid()",
    "    }",
    "",
    "    internal suspend fun dispatchEncoded(",
    "        request: RpcRequest,",
    "        prepared: PreparedCall?,",
    "        callerActive: () -> Boolean,",
    "        perfCtx: PerformanceContext?,",
    ...serviceParams,
    "    ): ByteArray = when (request.method) {",
  );

  for (const mod of modules) {
    for (const m of mod.methods) {
      lines.push(`        ProtocolMethods.${m.methodConst} -> {`);
      if (m.streaming) {
        lines.push(
          "            ensureRequestActive(callerActive)",
          `            val params = prepared?.options ?: throw MobileUseException(ErrorCode.INVALID_ARGS, ${JSON.stringify(m.invalidArgsMessage)})`,
          '            if (!prepared.active) throw MobileUseException(ErrorCode.TIMEOUT, "Capture superseded")',
          `            val result: ${m.resultType} = ${m.service.serviceName}.${m.serviceHandler}(params, RequestContext(prepared.registry, callerActive, perfCtx))`,
          "            val estimated = prepared.registry.currentSize.toLong() * 280L",
          "            val capacity = minOf(maxOf(65536L, estimated), ProtocolConstants.MAX_FRAME_BYTES.toLong()).toInt()",
          "            val encodeStart = if (perfCtx != null) System.nanoTime() else 0L",
          "            val bytes = GeneratedWireCodec.encodeRpcSuccessResponse(",
          "                id = request.id,",
          "                result = result,",
          "                capacity = capacity,",
          "                checkCancelled = { ensureRequestActive(callerActive) },",
          "            )",
          "            if (perfCtx != null) {",
          "                perfCtx.recordEncode(",
          "                    durationNs = System.nanoTime() - encodeStart,",
          "                    frameBytes = bytes.size + 4,",
          "                )",
          "            }",
          "            ensureRequestActive(callerActive)",
          "            bytes",
        );
      } else {
        const errorDataArg = m.invalidArgsErrorData
          ? `, ${formatKotlinErrorData(m.invalidArgsErrorData)}`
          : "";
        const target = m.service.optional ? "service" : m.service.serviceName;
        if (m.service.optional) {
          lines.push(
            `            val service = ${m.service.serviceName} ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "Module '${mod.name}' is not registered")`,
          );
        }
        lines.push(
          `            val params = request.decode(GeneratedWireCodec::decode${m.paramsType}) {`,
          `                ${invalidArgsException(m)}(ErrorCode.INVALID_ARGS, ${JSON.stringify(m.invalidArgsMessage)}${errorDataArg})`,
          "            }",
          ...emitKotlinServiceCall(m, target),
          "            GeneratedWireCodec.encodeMessage(GeneratedWireCodec.asResponse(result, request.id))",
        );
      }
      lines.push("        }");
    }
  }
  lines.push(
    `        else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported method: \${request.method}")`,
    "    }",
    "}",
  );
  return lines;
}
