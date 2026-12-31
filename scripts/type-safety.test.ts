import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseSync } from "rolldown/utils";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "..");

function suppressions(file: string, source: string) {
  if (!/@ts-/i.test(source)) return [];
  const errors: string[] = [];
  for (const { value, start } of parseSync(file, source).comments) {
    const directive = /^\s*(?:[/*]+\s*)?(@ts-(?:nocheck|expect-error|ignore))/im.exec(value)?.[1];
    if (!directive || (directive === "@ts-expect-error" && file.endsWith(".test.ts"))) continue;
    const line = source.slice(0, start).split("\n").length;
    errors.push(
      `${file}:${line}: remove ${directive} and narrow the value or fix the type. Use @ts-expect-error only for negative type cases in .test.ts files.`,
    );
  }
  return errors;
}

test("TypeScript diagnostics stay enabled outside negative type tests", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z", "*.ts"], {
    cwd: root,
    encoding: "utf8",
  }).split("\0");
  const errors: string[] = [];
  for (const file of files) {
    if (!file) continue;
    const path = resolve(root, file);
    if (existsSync(path)) errors.push(...suppressions(file, readFileSync(path, "utf8")));
  }
  expect(errors).toEqual([]);
});

test("detects compiler directives in comments without matching examples in strings", () => {
  for (const directive of [
    "// @ts-noCheck",
    "// @ts-ignore",
    "//// @ts-expect-error",
    "/*** @ts-expect-error */",
    "// @ts-expect-error1",
  ]) {
    expect(suppressions("index.ts", `${directive}\nexport const id: number = "1";`)[0]).toContain(
      "narrow",
    );
  }
  expect(suppressions("index.ts", 'export const text = "// @ts-nocheck";')).toEqual([]);
  expect(suppressions("index.ts", "// Negative tests use @ts-expect-error.")).toEqual([]);
  expect(suppressions("index.test.ts", '// @ts-expect-error\nconst id: number = "1";')).toEqual([]);
});
