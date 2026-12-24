import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "vitest";

import { linkErrors, markdownPage } from "./markdown.ts";
import { skillErrors } from "./skills/validate.ts";

const root = resolve(import.meta.dirname, "..");
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter((file) => file && existsSync(resolve(root, file)));
const paths = new Set(files);
for (const file of files) {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) paths.add(dir);
}

const pages = new Map(
  files
    .filter((file) => file.endsWith(".md"))
    .map((file) => [file, markdownPage(file, readFileSync(resolve(root, file), "utf8"))] as const),
);

test("relative Markdown links resolve to repository files and headings", () => {
  expect(linkErrors(pages, paths)).toEqual([]);
});

test.each([
  ["docs/architecture", "docs/architecture.md"],
  [".agents/skills/mobileuse/references", "docs/cli.md"],
])("%s topics are listed in their overview", (dir, index) => {
  const listed = new Set(pages.get(index)?.links.values());
  for (const file of pages.keys()) {
    if (dirname(file) !== dir) continue;
    expect(listed.has(file), `Link ${file} from ${index}`).toBe(true);
  }
});

test("the CLI overview leads to the complete standalone command index", () => {
  const skill = ".agents/skills/mobileuse/";
  const files = new Map<string, string>();
  for (const file of pages.keys()) {
    if (file.startsWith(skill))
      files.set(file.slice(skill.length), readFileSync(resolve(root, file), "utf8"));
  }
  expect(skillErrors(files)).toEqual([]);
  expect(pages.get("docs/cli.md")?.links.get(`../${skill}SKILL.md#命令索引`)).toBe(
    `${skill}SKILL.md`,
  );
});
