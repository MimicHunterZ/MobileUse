import type { RpcModulePlan, RpcServicePlan } from "../plan.ts";
import { screamingToCamel } from "./types.ts";

export function emitSwiftDispatcher(
  modules: readonly RpcModulePlan<"ios">[],
  services: readonly RpcServicePlan<"ios">[],
): string[] {
  const optionalServices = services.filter((s) => s.optional);
  const flagParams = optionalServices.map((svc) => `${svc.flagName}: Bool`).join(", ");

  const lines: string[] = [
    "#if DEBUG",
    "internal enum GeneratedRpcOutcome<Result, Deferred> {",
    "    case immediate(Result)",
    "    case deferred(Deferred)",
    "}",
    "",
    "internal protocol GeneratedRpcHandler {",
    "    associatedtype Deferred",
  ];
  for (const mod of modules) {
    for (const m of mod.methods) {
      const result = m.streaming ? "Deferred" : `GeneratedRpcOutcome<${m.resultType}, Deferred>`;
      lines.push(
        `    func ${m.serviceHandler}(id: String, params: ${m.paramsType}) throws -> ${result}`,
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
      if (group.optional) lines.push(`        if ${group.flagName} {`);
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
    "    ) throws -> GeneratedRpcOutcome<RpcSuccessResponse, Handler.Deferred> {",
    "        func decode<T>(_ read: (JsonValue) throws -> T, _ invalid: String) throws -> T {",
    "            guard let params = try? read(.object(request.params ?? [:])) else {",
    "                throw CaptureError(.invalidArgs, invalid)",
    "            }",
    "            return params",
    "        }",
    "        func response<Result>(",
    "            _ outcome: GeneratedRpcOutcome<Result, Handler.Deferred>,",
    "            encode: (Result) -> JsonValue",
    "        ) -> GeneratedRpcOutcome<RpcSuccessResponse, Handler.Deferred> {",
    "            switch outcome {",
    "            case .immediate(let result):",
    "                return .immediate(RpcSuccessResponse(id: request.id, result: encode(result)))",
    "            case .deferred(let work):",
    "                return .deferred(work)",
    "            }",
    "        }",
    "        switch request.method {",
  );
  for (const mod of modules) {
    for (const m of mod.methods) {
      lines.push(
        `        case ProtocolMethods.${screamingToCamel(m.methodConst)}:`,
        `            let params = try decode(GeneratedWireCodec.decode${m.paramsType}, ${JSON.stringify(m.invalidArgsMessage)})`,
      );
      const call = `try handler.${m.serviceHandler}(id: request.id, params: params)`;
      if (m.streaming) {
        lines.push(`            return .deferred(${call})`);
      } else {
        lines.push(
          `            let outcome = ${call}`,
          `            return response(outcome) { result in GeneratedWireCodec.encode${m.resultType}(result) }`,
        );
      }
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
