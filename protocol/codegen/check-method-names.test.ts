import { describe, expect, it } from "vitest";
import { findMethodLiterals } from "./check-method-names.ts";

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
    ["Module.kt", 'class UI : MobileUseModule { override val name: String = "ui" }'],
    ["Module.kt", 'override val methods: List<String> = listOf("getTree")'],
    ["Module.kt", 'if (method != "getTree") return null'],
  ])("rejects %s: %s", (file, source) => {
    expect(findMethodLiterals(file, `\n${source}`)).toEqual([
      expect.stringContaining(`${file}:2:`),
    ]);
  });

  it("checks both parts of a Swift handshake capability", () => {
    const source = 'ModuleDescriptor(name: "ui", version: 1, methods: ["getTree"])';
    expect(findMethodLiterals("SDK.swift", source)).toHaveLength(2);
  });

  it.each([
    ["cli.ts", 'const ok = name === "ping" || app.name === "ui";'],
    ["Module.kt", 'when (tag) { "ui" -> inspect(); "ping" -> print() }'],
    ["Session.swift", 'switch text { case "ui": break; case "ping": break }'],
    ["cli.ts", 'switch (command) { case "find": rpc.request(DaemonMethod.FIND); }'],
    ["cli.ts", 'console.log("find"); // rpc.request("find")'],
    ["SDK.swift", 'NSLog("ui.getTree"); /* RpcEvent(method: "ping") */'],
    ["Module.kt", "when (method) { GET_TREE -> read() }"],
    ["Module.kt", 'val error = "Unsupported ui method: $method"'],
  ])("allows %s: %s", (file, source) => {
    expect(findMethodLiterals(file, source)).toEqual([]);
  });
});
