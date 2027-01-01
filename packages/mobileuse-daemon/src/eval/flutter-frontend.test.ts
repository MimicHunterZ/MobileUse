import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { FrontendServerProcess } from "./flutter-frontend.ts";

it("keeps complete frontend frames across chunks and rejects an unfinished final line", async () => {
  const sdkDir = mkdtempSync(join(tmpdir(), "mobileuse frontend "));
  onTestFinished(() => rmSync(sdkDir, { recursive: true, force: true }));
  const frontendServerSnapshot = join(sdkDir, "frontend.cjs");
  writeFileSync(
    frontendServerSnapshot,
    String.raw`
    const { createInterface } = require("node:readline");
    const { writeFileSync } = require("node:fs");
    const path = require("node:path").join(__dirname, "result with spaces");
    const lines = createInterface({input: process.stdin})[Symbol.asyncIterator]();
    const next = async () => (await lines.next()).value;
    const send = (s) => process.stdout.write(s);
    (async () => {
      if (await next() !== "compile package:example/main.dart") process.exit(1);
      send("res");
      setImmediate(() => send("ult root\r\nroot\r\n+source\r\nroot " + path + " 0\r\n"));
      if (await next() !== "accept") process.exit(2);
      while (true) {
        const cmd = await next();
        if (!cmd || cmd === "quit") return;
        const key = cmd.split(" ")[1], expression = await next();
        for (let i = 0; i < 5; i++) while ((await next()) !== key) {}
        for (let i = 0; i < 4; i++) await next();
        if (expression === "error") {
          const message = Buffer.from("result k\r\n错误\r\nk 1\r\n");
          send(message.subarray(0, 11));
          setImmediate(() => send(message.subarray(11)));
        } else {
          writeFileSync(path, expression);
          send("result k\nk " + path + " 0");
          if (expression === "exit") return process.stdout.end(() => process.exit(0));
          send("\n");
        }
      }
    })();
  `,
  );
  const processHandle = new FrontendServerProcess(
    {
      sdkDir,
      dartVersion: "3.13.5",
      platformFormat: 127,
      dartaotruntime: process.execPath,
      frontendServerSnapshot,
      patchedSdkRoot: sdkDir,
    },
    "kernel",
    "packages",
  );
  onTestFinished(() => processHandle.stop());
  const signal = AbortSignal.timeout(5000);
  const compile = (expression: string) => processHandle.compileExpression({ expression }, signal);
  await processHandle.ensureInitialized("package:example/main.dart", signal);
  const failure = compile("error");
  const success = compile("success");
  await expect(failure).rejects.toMatchObject({ code: "COMPILE_ERROR", message: "错误" });
  await expect(success).resolves.toBe(Buffer.from("success").toString("base64"));
  await expect(compile("exit")).rejects.toMatchObject({ code: "INTERNAL" });
  expect(processHandle.isAlive()).toBe(false);
});
