import type { RpcModulePlan, RpcServicePlan } from "../plan.ts";
import { pascalCase, screamingToCamel } from "./types.ts";

export function emitSwiftDispatcher(
  modules: readonly RpcModulePlan<"ios">[],
  services: readonly RpcServicePlan<"ios">[],
): string[] {
  const optionalServices = services.filter((s) => s.optional);
  const flagName = (serviceName: string) => `has${pascalCase(serviceName)}`;
  const flagParams = optionalServices.map((svc) => `${flagName(svc.serviceName)}: Bool`).join(", ");

  const lines: string[] = [
    "#if DEBUG",
    "internal enum GeneratedRpcOutcome<Result, Deferred> {",
    "    case immediate(Result)",
    "    case deferred(Deferred)",
    "}",
    "",
    "internal enum GeneratedDispatchResult<Deferred> {",
    "    case immediate(RpcSuccessResponse)",
    "    case deferred(Deferred)",
    "}",
    "",
    "internal protocol GeneratedRpcHandler {",
    "    associatedtype Deferred",
  ];
  for (const mod of modules) {
    for (const m of mod.methods) {
      lines.push(
        `    func ${m.serviceHandler}(id: String, params: ${m.paramsType}) throws -> GeneratedRpcOutcome<${m.resultType}, Deferred>`,
      );
    }
  }
  lines.push(
    "}",
    "",
    "internal enum GeneratedDispatcher {",
    `    internal static func descriptors(${flagParams}) -> [ModuleDescriptor] {`,
    "        var list: [ModuleDescriptor] = []",
  );
  for (const mod of modules) {
    const methodsVar = `${mod.name}Methods`;
    lines.push(`        var ${methodsVar}: [String] = []`);
    for (const group of mod.serviceGroups) {
      const indent = group.optional ? "            " : "        ";
      if (group.optional) lines.push(`        if ${flagName(group.serviceName)} {`);
      for (const m of group.methods) {
        lines.push(
          `${indent}${methodsVar}.append(ProtocolMethods.${screamingToCamel(m.shortConst)})`,
        );
      }
      if (group.optional) lines.push("        }");
    }
    const appendStmt = `list.append(ModuleDescriptor(name: ProtocolMethods.${screamingToCamel(mod.moduleConst)}, version: ${mod.version}, methods: ${methodsVar}))`;
    if (mod.alwaysPresent) {
      lines.push(`        ${appendStmt}`);
    } else {
      lines.push(`        if !${methodsVar}.isEmpty {`, `            ${appendStmt}`, "        }");
    }
  }
  lines.push(
    "        return list",
    "    }",
    "",
    "    internal static func dispatch<Handler: GeneratedRpcHandler>(",
    "        _ request: RpcRequest,",
    "        to handler: Handler",
    "    ) throws -> GeneratedDispatchResult<Handler.Deferred> {",
    "        switch request.method {",
  );
  for (const mod of modules) {
    for (const m of mod.methods) {
      lines.push(
        `        case ProtocolMethods.${screamingToCamel(m.methodConst)}:`,
        `            guard let params = try? GeneratedWireCodec.decode${m.paramsType}(.object(request.params ?? [:])) else {`,
        `                throw CaptureError(.invalidArgs, ${JSON.stringify(m.invalidArgsMessage)})`,
        "            }",
        `            switch try handler.${m.serviceHandler}(id: request.id, params: params) {`,
        "            case .immediate(let result):",
        `                return .immediate(RpcSuccessResponse(id: request.id, result: GeneratedWireCodec.encode${m.resultType}(result)))`,
        "            case .deferred(let deferred):",
        "                return .deferred(deferred)",
        "            }",
      );
    }
  }
  lines.push(
    "        default:",
    '            throw CaptureError(.unsupported, "Unsupported method: \\(request.method)")',
    "        }",
    "    }",
    "}",
    "#endif",
  );
  return lines;
}
