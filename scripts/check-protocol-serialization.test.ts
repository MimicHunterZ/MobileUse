import { expect, it } from "vitest";
import { checkNonAstSource } from "./check-protocol-serialization.ts";

it("scans ObjC/C files lexically without false positives on comments, URLs, or FlutterPlatformView types", () => {
  expect(
    checkNonAstSource(
      "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/MobileUseFlutterObjC.m",
      `// NSJSONSerialization and ext in comment
      /* URLSession in block comment */
      static NSString *url = @"https://example.com/ext";
      typedef void (*DisposeIMP)(id, SEL, FlutterMethodCall *, FlutterResult);
      - (NSObject<FlutterMessageCodec> *)createArgsCodec { return nil; }`,
    ),
  ).toEqual([]);

  for (const [file, code] of [
    [
      "Bridge.m",
      "void leak(void) { [NSJSONSerialization dataWithJSONObject:nil options:0 error:nil]; }",
    ],
    ["Bridge.m", "void leak(int fd, const void *b) { send(fd, b, 4, 0); }"],
    ["Bridge.m", "void leak(FlutterMethodChannel *c) { (void)c; }"],
    ["Bridge.c", "void leak(int fd, const void *b) { send(fd, b, 4, 0); }"],
  ] as const) {
    expect(checkNonAstSource(file, code), `${file}: ${code}`).not.toHaveLength(0);
  }
});
