import type { RpcErrorDataPlan, RpcMethodPlan, RpcModulePlan, RpcServicePlan } from "../plan.ts";
import { kotlinIdent, pascalCase, toEnumIdentifier } from "./types.ts";

function formatKotlinErrorData(data: RpcErrorDataPlan): string {
  const args = data.fields
    .map((f) => `${kotlinIdent(f.name)} = ${f.enumType}.${toEnumIdentifier(f.wireValue)}`)
    .join(", ");
  return `${data.typeName}(${args})`;
}

function emitKotlinServiceCall(m: RpcMethodPlan, target: string): string[] {
  const result = `            val result: ${m.resultType} =`;
  const nodes =
    '            val nodes = prepared.nodes ?: throw MobileUseException(ErrorCode.STALE_REF, "Node session expired")';
  switch (m.dispatchKind) {
    case "prepared":
      return [`${result} prepared.${m.serviceHandler}(${target}, params, callerActive)`];
    case "callerActive":
      return [`${result} ${target}.${m.serviceHandler}(params, callerActive)`];
    case "request":
      return [
        nodes,
        `${result} ${target}.${m.serviceHandler}(params, RequestContext(nodes.registry, callerActive, perfCtx))`,
      ];
    case "eval":
      return [
        nodes,
        '            val objects = prepared.objects ?: throw MobileUseException(ErrorCode.STALE_REF, "Node session expired")',
        `${result} ${target}.${m.serviceHandler}(params, EvalRequestContext(nodes.registry, objects, callerActive, perfCtx))`,
      ];
  }
}

export function emitKotlinDispatcher(
  modules: readonly RpcModulePlan[],
  services: readonly RpcServicePlan[],
): string[] {
  const optionalServices = services.filter((s) => s.optional);
  const flagName = (serviceName: string) => `has${pascalCase(serviceName)}`;
  const flagParams = optionalServices
    .map((svc) => `${flagName(svc.serviceName)}: Boolean`)
    .join(", ");
  const flagArgs = optionalServices.map((svc) => flagName(svc.serviceName)).join(", ");
  const serviceParams = services.map(
    (svc) =>
      `        ${svc.serviceName}: ${svc.serviceType ?? `${pascalCase(svc.serviceName)}`}${svc.optional ? "?" : ""},`,
  );
  const serviceArgs = services.map((svc) => svc.serviceName).join(", ");

  const lines: string[] = [
    "internal object GeneratedDispatcher {",
    `    internal fun descriptors(${flagParams}): List<ModuleDescriptor> = buildList {`,
  ];
  for (const mod of modules) {
    const methodsVar = `${mod.name}Methods`;
    lines.push(`        val ${methodsVar} = buildList {`);
    for (const group of mod.serviceGroups) {
      const indent = group.optional ? "                " : "            ";
      if (group.optional) lines.push(`            if (${flagName(group.serviceName)}) {`);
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
    `    internal fun validateMethod(method: String${flagParams ? `, ${flagParams}` : ""}): String? {`,
    "        val dot = method.indexOf('.')",
    "        if (dot <= 0 || dot == method.lastIndex) {",
    "            return \"Invalid method name '$method': expected <module>.<method>\"",
    "        }",
    "        val moduleName = method.substring(0, dot)",
    "        val methodName = method.substring(dot + 1)",
    `        val descriptor = descriptors(${flagArgs}).firstOrNull { it.name == moduleName }`,
    "            ?: return \"Module '$moduleName' is not registered\"",
    "        if (methodName !in descriptor.methods) {",
    "            return \"Method '$method' is not declared by module '$moduleName'\"",
    "        }",
    "        return null",
    "    }",
    "",
  );

  for (const mod of modules) {
    for (const m of mod.methods) {
      if (!m.streaming) continue;
      const serviceType = m.serviceType ?? `${pascalCase(mod.name)}Service`;
      const helperName = `execute${pascalCase(mod.name)}${pascalCase(m.name)}`;
      lines.push(
        `    private suspend fun ${helperName}(`,
        "        prepared: PreparedCall,",
        "        callerActive: () -> Boolean,",
        "        perfCtx: PerformanceContext?,",
        `        ${m.serviceName}: ${serviceType},`,
        `    ): Pair<SessionNodes, ${m.resultType}> {`,
        "        ensureRequestActive(callerActive)",
        "        val capture = prepared.nodes",
        `        val params = capture?.options ?: throw MobileUseException(ErrorCode.INVALID_ARGS, ${JSON.stringify(m.invalidArgsMessage)})`,
        '        if (!capture.active) throw MobileUseException(ErrorCode.TIMEOUT, "Capture superseded")',
        `        val result: ${m.resultType} = ${m.serviceName}.${m.serviceHandler}(params, RequestContext(capture.registry, callerActive, perfCtx))`,
        "        return capture to result",
        "    }",
        "",
      );
    }
  }

  lines.push(
    "    internal suspend fun dispatch(",
    "        request: RpcRequest,",
    "        prepared: PreparedCall,",
    "        callerActive: () -> Boolean,",
    "        perfCtx: PerformanceContext?,",
    ...serviceParams,
    "    ): RpcSuccessResponse = when (request.method) {",
  );

  for (const mod of modules) {
    for (const m of mod.methods) {
      lines.push(`        ProtocolMethods.${m.methodConst} -> {`);
      if (m.streaming) {
        const helperName = `execute${pascalCase(mod.name)}${pascalCase(m.name)}`;
        lines.push(
          `            val (_, result) = ${helperName}(prepared, callerActive, perfCtx, ${m.serviceName})`,
          `            RpcSuccessResponse(request.id, GeneratedWireCodec.encode${m.resultType}(result))`,
        );
      } else {
        const errorDataArg = m.invalidArgsErrorData
          ? `, ${formatKotlinErrorData(m.invalidArgsErrorData)}`
          : "";
        const target = m.serviceOptional ? "service" : m.serviceName;
        if (m.serviceOptional) {
          lines.push(
            `            val service = ${m.serviceName} ?: throw MobileUseException(ErrorCode.UNSUPPORTED, "Module '${mod.name}' is not registered")`,
          );
        }
        lines.push(
          "            val params = try {",
          `                GeneratedWireCodec.decode${m.paramsType}(request.params)`,
          "            } catch (_: ProtocolDecodeException) {",
          `                throw MobileUseException(ErrorCode.INVALID_ARGS, ${JSON.stringify(m.invalidArgsMessage)}${errorDataArg})`,
          "            }",
          ...emitKotlinServiceCall(m, target),
          `            RpcSuccessResponse(request.id, GeneratedWireCodec.encode${m.resultType}(result))`,
        );
      }
      lines.push("        }");
    }
  }
  lines.push(
    `        else -> throw MobileUseException(ErrorCode.UNSUPPORTED, "Unsupported method: \${request.method}")`,
    "    }",
    "",
    "    internal suspend fun dispatchEncoded(",
    "        request: RpcRequest,",
    "        prepared: PreparedCall,",
    "        callerActive: () -> Boolean,",
    "        perfCtx: PerformanceContext?,",
    ...serviceParams,
    "    ): ByteArray {",
  );

  for (const mod of modules) {
    for (const m of mod.methods) {
      if (!m.streaming) continue;
      const helperName = `execute${pascalCase(mod.name)}${pascalCase(m.name)}`;
      lines.push(
        `        if (request.method == ProtocolMethods.${m.methodConst}) {`,
        `            val (capture, tree) = ${helperName}(prepared, callerActive, perfCtx, ${m.serviceName})`,
        "            val estimated = capture.registry.currentSize.toLong() * 280L",
        "            val capacity = minOf(maxOf(65536L, estimated), ProtocolConstants.MAX_FRAME_BYTES.toLong()).toInt()",
        "            val encodeStart = if (perfCtx != null) System.nanoTime() else 0L",
        "            val bytes = GeneratedWireCodec.encodeRpcSuccessResponse(",
        "                id = request.id,",
        "                result = tree,",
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
        "            return bytes",
        "        }",
      );
    }
  }

  lines.push(
    "        return GeneratedWireCodec.encodeMessage(",
    `            dispatch(request, prepared, callerActive, perfCtx, ${serviceArgs}),`,
    "        )",
    "    }",
    "}",
  );
  return lines;
}
