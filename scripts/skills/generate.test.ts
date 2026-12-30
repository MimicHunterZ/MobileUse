import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const cliTest = { timeout: 30_000 };

function workspace() {
  const cwd = mkdtempSync(join(tmpdir(), "mobileuse-skill-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of [
    "package.json",
    "scripts",
    "packages/cli/src",
    "packages/cli/skill",
    "protocol/schema",
  ]) {
    cpSync(join(root, path), join(cwd, path), { recursive: true });
  }
  for (const path of [
    "node_modules",
    "protocol/node_modules",
    "packages/mobileuse-daemon",
    "packages/rpc",
  ]) {
    symlinkSync(join(root, path), join(cwd, path), "dir");
  }
  const generate = (expected: number, args: string[]) => {
    const { status, stderr } = spawnSync(
      process.execPath,
      ["scripts/skills/generate.ts", ...args],
      { cwd, encoding: "utf8" },
    );
    expect(status, stderr).toBe(expected);
    return stderr;
  };
  const output = join(cwd, ".agents/skills/mobileuse");
  return {
    run: (...args: string[]) => generate(0, args),
    fail: (...args: string[]) => generate(1, args),
    definitions: join(cwd, "packages/cli/src/definitions/commands.ts"),
    protocol: join(cwd, "protocol/schema/daemon.ts"),
    catalog: join(cwd, "scripts/skills/render.ts"),
    source: join(cwd, "packages/cli/skill"),
    output,
    index: join(output, "SKILL.md"),
    page: join(output, "references/find.md"),
  };
}

test("pre-build check reports missing, modified and extra files without writing", cliTest, () => {
  const { run, fail, index, page, output } = workspace();
  expect(fail("--check")).toContain("references/find.md");
  run();
  run("--check");
  const generated = readFileSync(index, "utf8");
  expect(generated).not.toContain(output);
  const time = statSync(index).mtimeMs;
  run();
  expect(readFileSync(index, "utf8")).toBe(generated);
  expect(statSync(index).mtimeMs).toBe(time);
  rmSync(page);
  writeFileSync(index, "edit [outside](../../../package.json)");
  const extra = join(output, "notes.md");
  writeFileSync(extra, "notes");
  const errors = fail("--check");
  for (const path of ["SKILL.md", "references/find.md", "notes.md"]) expect(errors).toContain(path);
  expect(errors).toContain("../../../package.json");
  expect(readFileSync(index, "utf8")).toBe("edit [outside](../../../package.json)");
  expect(readFileSync(extra, "utf8")).toBe("notes");
  expect(() => statSync(page)).toThrow();
});

test("only update intact generated files after a definition changes", cliTest, () => {
  const { run, fail, definitions, index, page, output } = workspace();
  run();
  const original = readFileSync(index, "utf8");
  const generated = readFileSync(page, "utf8");
  const source = readFileSync(definitions, "utf8");
  writeFileSync(definitions, source.replace(/(find:\s*\{\s*summary: )"[^"]+"/, '$1"New search"'));
  expect(fail("--check")).toContain("references/find.md");
  const edited = generated.replace("# find", "# notes");
  writeFileSync(page, edited);
  const extra = join(output, "notes.md");
  writeFileSync(extra, generated);
  const errors = fail();
  expect(errors).toContain("notes.md");
  expect(errors).toContain("references/find.md");
  expect(readFileSync(page, "utf8")).toBe(edited);
  expect(readFileSync(extra, "utf8")).toBe(generated);
  expect(readFileSync(index, "utf8")).toBe(original);
  rmSync(extra);
  rmSync(page);
  symlinkSync(index, page);
  expect(fail()).toContain("references/find.md");
  expect(readFileSync(index, "utf8")).toBe(original);
  rmSync(page);
  rmSync(index);
  mkdirSync(index);
  expect(fail()).toContain("SKILL.md");
  expect(() => statSync(page)).toThrow();
  rmSync(index, { recursive: true });
  writeFileSync(page, generated);
  run();
  run("--check");
  for (const path of [page, index]) expect(readFileSync(path, "utf8")).toContain("New search");
});

test("command changes require matching sources and only remove intact old pages", cliTest, () => {
  const { run, fail, catalog, source, index, output } = workspace();
  run();
  const previous = readFileSync(index, "utf8");
  const definition = readFileSync(catalog, "utf8");
  const extra = (path: string) => `\ncommands["${path}"] = commands.find;\n`;
  const path = "references/look-up.md";
  const guide = join(source, path);
  const page = join(output, path);
  appendFileSync(catalog, extra("look up"));
  expect(fail()).toContain(path);
  writeFileSync(guide, "## 新操作\n");
  appendFileSync(catalog, extra("look-up"));
  expect(fail("--check")).toContain("look up");
  expect(fail()).toContain("look-up");
  expect(readFileSync(index, "utf8")).toBe(previous);
  writeFileSync(catalog, definition + extra("look up"));
  run();
  expect(readFileSync(index, "utf8")).toContain("[look up](references/look-up.md)");
  const renamed = "references/search.md";
  const newGuide = join(source, renamed);
  writeFileSync(catalog, definition + extra("search"));
  cpSync(guide, newGuide);
  expect(fail("--check")).toContain(path);
  expect(fail()).toContain(path);
  expect(readFileSync(guide, "utf8")).toContain("新操作");
  rmSync(guide);
  const errors = fail("--check");
  expect(errors).toContain(path);
  expect(errors).toContain(renamed);
  run();
  expect(() => statSync(page)).toThrow();
  expect(readFileSync(index, "utf8")).toContain("[search](references/search.md)");
  const newPage = join(output, renamed);
  const generated = readFileSync(newPage, "utf8");
  writeFileSync(catalog, definition);
  rmSync(newGuide);
  appendFileSync(newPage, "notes");
  expect(fail()).toContain(renamed);
  expect(readFileSync(newPage, "utf8")).toBe(`${generated}notes`);
  writeFileSync(newPage, generated);
  run();
  run("--check");
  expect(() => statSync(newPage)).toThrow();
  expect(readFileSync(index, "utf8")).toBe(previous);
});

test("guides must resolve against the distributed pages and headings alone", cliTest, () => {
  const { run, fail, source, index } = workspace();
  const guide = join(source, "references/find.md");
  appendFileSync(
    guide,
    `
[heading](../SKILL.md#命令索引)
<a href="../SKILL.md#命令索引">入口</a>

\`<img src="example.png">\`

<!-- <img src="draft.png"> -->
`,
  );
  run();
  const before = readFileSync(index, "utf8");
  appendFileSync(
    guide,
    `
[missing](#removed)
[heading](../SKILL.md#命令索引#missing)

<a href="../../../../docs/cli.md">导航</a>

<div><IMG SRC='outside&#46;png'></div>

[repo][external]

[external]: ../../../../package.json
`,
  );
  for (const errors of [fail("--check"), fail()]) {
    expect(errors).toContain("references/find.md");
    expect(errors).toContain("#removed");
    expect(errors).toContain("#命令索引#missing");
    expect(errors).toContain("../../../../docs/cli.md");
    expect(errors).toContain("outside.png");
    expect(errors).toContain("../../../../package.json");
  }
  expect(readFileSync(index, "utf8")).toBe(before);
});

test("invalid metadata and broken command indexes are rejected before publication", cliTest, () => {
  const { run, fail, source, index } = workspace();
  run();
  const original = readFileSync(index, "utf8");
  const entry = join(source, "SKILL.md");
  const guide = readFileSync(entry, "utf8");
  writeFileSync(entry, guide.replace("name: mobileuse", "name: another"));
  expect(fail()).toContain("SKILL.md");
  writeFileSync(entry, guide.replace(/^description:.+$/m, "description: '  '"));
  expect(fail("--check")).toContain("description");
  const links = original.match(/\[[^\]\n]+\]\(references\/[^)]+\)/g);
  writeFileSync(entry, `${guide}\n${links?.join(" ")}\n\n\`\`\`\n`);
  for (const errors of [fail(), fail("--check")]) expect(errors).toContain("references/find.md");
  expect(readFileSync(index, "utf8")).toBe(original);
});

test("input failures follow the protocol and only doubletap exposes progress", cliTest, () => {
  const { run, fail, protocol, index, output } = workspace();
  run();
  const read = (action: string) => readFileSync(join(output, "references", `${action}.md`), "utf8");
  const schema = readFileSync(protocol, "utf8");
  writeFileSync(
    protocol,
    schema
      .replaceAll('release: Type.Literal("confirmed")', 'release: Type.Literal("released")')
      .replace(
        "completedTaps: Type.Optional(Type.Literal(1))",
        "completedTaps: Type.Optional(Type.Literal(3))",
      ),
  );
  const errors = fail("--check");
  expect(errors).toContain("SKILL.md");
  expect(errors).toContain("references/doubletap.md");
  expect(errors).toContain("references/gesture.md");
  run();
  expect(readFileSync(index, "utf8")).toContain("`released`");
  expect(read("doubletap")).toContain("`3`");
  expect(readFileSync(index, "utf8")).toContain("| `unknown` | 不返回 |");
  expect(read("doubletap")).not.toContain("| `unknown` | 不返回 |");
  for (const action of ["tap", "key", "type", "fill", "longpress", "drag", "swipe", "gesture"]) {
    expect(read(action)).not.toContain("completedTaps");
  }
});
