import { FLUTTER_CHANNEL_SCHEMAS } from "../schema/index.ts";
import { emitDart } from "./emit-dart.ts";
import { buildIR } from "./ir.ts";
import { emitKotlinFlutterBridge } from "./kotlin/flutter.ts";
import { emitKotlinProtocol } from "./kotlin/model.ts";
import { emitKotlinTestPeer, emitKotlinTransport } from "./kotlin/transport.ts";
import { buildGenerationPlan, type GenerationPlan, type ProtocolConstants } from "./plan.ts";
import { emitSwiftFlutterBridge } from "./swift/flutter.ts";
import { emitSwiftProtocol } from "./swift/model.ts";
import { emitSwiftTestPeer, emitSwiftTransport } from "./swift/transport.ts";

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
    label: "Kotlin test peer",
    path: "sdk/android/mobileuse-transport/src/test/kotlin/io/github/mimichunterz/mobileuse/transport/GeneratedTestPeer.kt",
    generate: emitKotlinTestPeer,
  },
  {
    label: "Kotlin Flutter Bridge",
    path: "sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/GeneratedFlutterBridge.kt",
    generate: emitKotlinFlutterBridge,
  },
  {
    label: "Swift Protocol",
    path: "sdk/ios/Sources/MobileUseProtocol/GeneratedProtocol.swift",
    generate: emitSwiftProtocol,
  },
  {
    label: "Swift Transport",
    path: "sdk/ios/Sources/MobileUseTransport/GeneratedTransport.swift",
    generate: emitSwiftTransport,
  },
  {
    label: "Swift test peer",
    path: "sdk/ios/Tests/MobileUseTransportTests/GeneratedTestPeer.swift",
    generate: emitSwiftTestPeer,
  },
  {
    label: "Swift Flutter Bridge",
    path: "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/GeneratedFlutterBridge.swift",
    generate: emitSwiftFlutterBridge,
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
