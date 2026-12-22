import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkMethodNames, findMethodLiterals, sdkSourceFiles } from "./check-method-names.ts";
import { GENERATED_PROTOCOL_FILES } from "./targets.ts";

describe("RPC method names", () => {
  it.each([
    ["client.ts", 'rpc.request<Result>("tree.get", {})'],
    ["link.ts", "rpc.sendEvent('session.welcome', params)"],
    ["link.ts", 'if (event.method !== "session.hello") returnValue()'],
    ["server.ts", 'switch (req.method) { case "find": break; }'],
    ["server.ts", 'app.hello.modules.some(m => m.name === "ui")'],
    ["server.ts", 'uiModule.methods.includes("getTree")'],
    ["Session.swift", 'guard request.method == #"ui.getTree"# else { return }'],
    ["Session.swift", 'RpcEvent(method: "session.hello", params: params)'],
    ["Session.swift", 'switch event.method { case "ping": pong() }'],
    ["Transport.kt", 'when (message.method) { "ping" -> pong() }'],
    ["RpcRouter.kt", 'if (request.method == "ui.getTree") capture()'],
    ["RpcRouter.kt", 'if (method != "getTree") return null'],
    ["Transport.kt", 'RpcEvent("session.hello", emptyMap())'],
    ["Transport.kt", 'val methods = listOf("getTree")'],
  ])("rejects %s: %s", (file, source) => {
    expect(findMethodLiterals(file, `\n${source}`)).toEqual([
      expect.stringContaining(`${file}:2:`),
    ]);
  });

  it("checks both parts of Swift and Kotlin module descriptors", () => {
    const swift = 'ModuleDescriptor(name: "ui", version: 1, methods: ["getTree"])';
    expect(findMethodLiterals("SDK.swift", swift)).toHaveLength(2);

    const kotlin = 'ModuleDescriptor(name = "ui", version = 1, methods = listOf("getTree"))';
    expect(findMethodLiterals("Transport.kt", kotlin)).toHaveLength(2);
  });

  it("ignores nested block comments, char literals, and string interpolations in native code", () => {
    const kotlin = [
      "/* outer /* inner */",
      'when (message.method) { "ping" -> pong() }',
      "*/",
      "val quote = '\"'",
      `val msg = "method=\${map["ping"]}"`,
      'when (message.method) { "session.welcome" -> ok() }',
    ].join("\n");
    expect(findMethodLiterals("Transport.kt", kotlin)).toEqual([
      'Transport.kt:6: Hard-coded RPC name "session.welcome". Use protocol constants.',
    ]);
  });

  it.each([
    ["cli.ts", 'const ok = name === "ping" || app.name === "ui";'],
    ["Transport.kt", 'when (tag) { "ui" -> inspect(); "ping" -> print() }'],
    ["Session.swift", 'switch text { case "ui": break; case "ping": break }'],
    ["cli.ts", 'switch (command) { case "find": rpc.request(DaemonMethod.FIND); }'],
    ["cli.ts", 'console.log("find"); // rpc.request("find")'],
    ["SDK.swift", 'NSLog("ui.getTree"); /* RpcEvent(method: "ping") */'],
    ["Transport.kt", "when (method) { ProtocolMethods.UI_GET_TREE -> read() }"],
    ["Transport.kt", 'val error = "Unsupported ui method: $method"'],
  ])("allows %s: %s", (file, source) => {
    expect(findMethodLiterals(file, source)).toEqual([]);
  });

  it("scans hand-written SDK sources while excluding all generated protocol and transport files", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const files = new Set(
      sdkSourceFiles(repoRoot, GENERATED_PROTOCOL_FILES).map((file) => relative(repoRoot, file)),
    );

    expect(
      files.has(
        "sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/LocalSocketTransport.kt",
      ),
    ).toBe(true);
    expect(
      files.has(
        "sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/RpcRouter.kt",
      ),
    ).toBe(true);
    expect(files.has("sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift")).toBe(true);
    expect(
      files.has(
        "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/MobileUsePlugin.swift",
      ),
    ).toBe(true);
    expect(
      files.has(
        "sdk/flutter/mobileuse_flutter/android/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/MobileUsePlugin.kt",
      ),
    ).toBe(true);
    expect(
      files.has(
        "sdk/flutter/mobileuse_flutter/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/flutter/MobileUseBridge.kt",
      ),
    ).toBe(true);
    expect(files.has("sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart")).toBe(true);

    for (const generated of GENERATED_PROTOCOL_FILES) {
      expect(files.has(generated)).toBe(false);
    }

    expect(checkMethodNames(repoRoot)).toEqual([]);
  });
});
