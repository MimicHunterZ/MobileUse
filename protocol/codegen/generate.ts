import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  IOS_EVAL_WORKER_THREAD_NAME,
  IOS_SIMULATOR_PORT_END,
  IOS_SIMULATOR_PORT_START,
  MAX_FRAME_BYTES,
  PROTOCOL_SCHEMAS,
  PROTOCOL_VERSION,
  SdkMethod,
  SdkModule,
} from "../schema/index.ts";
import { checkMethodNames } from "./check-method-names.ts";
import { checkSdkWireFormat } from "./check-wire-format.ts";
import { emitKotlin } from "./emit-kotlin.ts";
import { emitSwift } from "./emit-swift.ts";
import { buildIR } from "./ir.ts";
import { buildGenerationPlan } from "./plan.ts";
import { STREAM_ENCODE_ROOTS } from "./stream.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const checkOnly = process.argv.includes("--check");

const moduleConstants: Record<string, string> = {};
for (const [moduleKey, mod] of Object.entries(SdkModule)) {
  moduleConstants[`${moduleKey}_MODULE`] = mod.NAME;
  for (const [methodKey, methodName] of Object.entries(mod)) {
    if (methodKey !== "NAME") moduleConstants[`${moduleKey}_${methodKey}_METHOD`] = methodName;
  }
}

const ir = buildIR(PROTOCOL_SCHEMAS);
const plan = buildGenerationPlan(ir, STREAM_ENCODE_ROOTS);
const constants = {
  protocolVersion: PROTOCOL_VERSION,
  maxFrameBytes: MAX_FRAME_BYTES,
  iosSimulatorPortStart: IOS_SIMULATOR_PORT_START,
  iosSimulatorPortEnd: IOS_SIMULATOR_PORT_END,
  iosEvalWorkerThreadName: IOS_EVAL_WORKER_THREAD_NAME,
  methods: { ...SdkMethod, ...moduleConstants },
};

const targets = [
  {
    label: "Kotlin",
    path: resolve(
      repoRoot,
      "sdk/android/mobileuse-protocol/src/main/kotlin/io/github/mimichunterz/mobileuse/protocol/GeneratedProtocol.kt",
    ),
    content: emitKotlin(plan, constants),
  },
  {
    label: "Swift",
    path: resolve(repoRoot, "sdk/ios/Sources/MobileUseProtocol/GeneratedProtocol.swift"),
    content: emitSwift(plan, constants),
  },
];

let drifted = false;

for (const target of targets) {
  const existing = existsSync(target.path) ? readFileSync(target.path, "utf8") : null;
  if (checkOnly) {
    if (existing !== target.content) {
      console.error(`[codegen:check] Out of sync: ${target.label} (${target.path})`);
      drifted = true;
    } else {
      console.log(`[codegen:check] OK: ${target.label}`);
    }
  } else {
    mkdirSync(dirname(target.path), { recursive: true });
    writeFileSync(target.path, target.content, "utf8");
    console.log(`[codegen] Generated ${target.label}: ${target.path}`);
  }
}

if (checkOnly) {
  const methodViolations = checkMethodNames(repoRoot);
  if (methodViolations.length > 0) {
    for (const message of methodViolations) console.error(`[codegen:check] ${message}`);
    drifted = true;
  } else {
    console.log("[codegen:check] OK: RPC method names");
  }
  const wireViolations = checkSdkWireFormat(repoRoot, ir);
  if (wireViolations.length > 0) {
    for (const v of wireViolations) {
      console.error(
        `[codegen:check] Hand-written protocol JSON key "${v.field}" (${v.snippet}) in ${v.file}:${v.line}. Put protocol wire serialization in MobileUseProtocol / codegen instead.`,
      );
    }
    drifted = true;
  } else {
    console.log("[codegen:check] OK: SDK wire format");
  }
}

if (checkOnly && drifted) {
  console.error("Run `pnpm run codegen` or fix protocol violations above.");
  process.exit(1);
}
