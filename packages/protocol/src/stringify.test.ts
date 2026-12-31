import { expect, it } from "vitest";
import { stringifyJsonIterative } from "./stringify.ts";

it("fixes array length and object keys before reading mutable siblings in order", () => {
  const reads: string[] = [];
  const items: unknown[] = [
    {
      toJSON(key: string) {
        reads.push(key);
        items.length = 1;
        return false;
      },
    },
    2,
    3,
  ];
  const record: { first: unknown[]; removed?: number; last: number; added?: number } = {
    get first() {
      reads.push("first");
      delete record.removed;
      record.added = 4;
      return items;
    },
    removed: 2,
    get last() {
      reads.push("last");
      return items.length;
    },
  };

  expect(stringifyJsonIterative(record, undefined)).toBe('{"first":[false,null,null],"last":1}');
  expect(reads).toEqual(["first", "0", "last"]);
});

it("revisits shared containers after closing them and rejects active ancestors", () => {
  const item = { missing: undefined, child: ["ok"] };
  const result: unknown[] = [item, item];
  expect(stringifyJsonIterative(result, (depth) => `\n${"  ".repeat(depth)}`)).toBe(
    JSON.stringify(result, null, 2),
  );
  result.push({ cycle: result });
  expect(() => stringifyJsonIterative(result, undefined)).toThrow(
    "Converting circular structure to JSON",
  );
});
