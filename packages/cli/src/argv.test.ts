import { expect, expectTypeOf, it } from "vitest";
import { type CommandArgs, scriptArgs } from "./argv.ts";

it("keeps a script command's path, operands and options together", () => {
  const find = scriptArgs("find", [], { text: "Save", className: "Button" }, "local");
  expectTypeOf(find).toEqualTypeOf<CommandArgs<"find">>();
  expect(find).toMatchObject({ path: "find", operands: ["Save"], values: { class: "Button" } });

  const tracks = [
    [
      [0, 10, 20],
      [5, 30, 40],
    ],
  ];
  const inline = scriptArgs("gesture", ["@9", JSON.stringify(tracks)], {}, { timeout: "2s" });
  expect(inline.operands).toEqual([9, tracks]);

  const gesture = scriptArgs("gesture", ["@9"], { end: "cancel" }, { timeout: "2s" });
  expectTypeOf(gesture).toEqualTypeOf<CommandArgs<"gesture">>();
  expect(gesture).toMatchObject({
    path: "gesture",
    operands: [9],
    values: { end: "cancel", format: "json" },
    timeoutMs: 2000,
  });
});
