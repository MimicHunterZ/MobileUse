import { FLUTTER_CHANNEL_SCHEMAS } from "../schema/index.ts";
import { emitDart } from "./emit-dart.ts";
import { emitKotlinFlutterBridge, emitKotlinProtocol, emitKotlinTransport } from "./emit-kotlin.ts";
import { emitSwift } from "./emit-swift.ts";
import { buildIR } from "./ir.ts";
import { buildGenerationPlan, type GenerationPlan, type ProtocolConstants } from "./plan.ts";

export const PROTOCOL_TARGETS = [
  {
    label: "Kotlin Protocol",
    path: "sdk/android/mobileuse-protocol/src/main/kotlin/io/github/mimichunterz/mobileuse/protocol/GeneratedProtocol.kt",
    generate: emitKotlinProtocol,
  },
  {
    label: "Kotlin Transport",
    path: "sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/GeneratedTransport.kt",
    generate: emitKotlinTransport,
  },
  {
    label: "Kotlin Flutter Bridge",
    path: "sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/GeneratedFlutterBridge.kt",
    generate: emitKotlinFlutterBridge,
  },
  {
    label: "Swift",
    path: "sdk/ios/Sources/MobileUseProtocol/GeneratedProtocol.swift",
    generate: emitSwift,
  },
  {
    label: "Dart",
    path: "sdk/flutter/mobileuse_flutter/lib/src/generated_protocol.dart",
    generate: (_plan: GenerationPlan, constants: ProtocolConstants) =>
      emitDart(buildGenerationPlan(buildIR(FLUTTER_CHANNEL_SCHEMAS), []), constants),
  },
] as const;

export const GENERATED_PROTOCOL_FILES: ReadonlySet<string> = new Set(
  PROTOCOL_TARGETS.map((target) => target.path),
);
