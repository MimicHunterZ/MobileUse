import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "vitest";

import { historyErrors } from "./check-doc-history.ts";
import { linkErrors, markdownPage } from "./markdown.ts";
import { skillErrors } from "./skills/validate.ts";

const root = resolve(import.meta.dirname, "..");
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const draft = "docs/design/discussion.md";
const published = files.filter((file) => file !== draft && existsSync(resolve(root, file)));
const paths = new Set(published);
for (const file of published) {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) paths.add(dir);
}

const pages = new Map(
  published
    .filter((file) => file.endsWith(".md"))
    .map((file) => [file, markdownPage(file, readFileSync(resolve(root, file), "utf8"))] as const),
);

function draftLink(href: string) {
  return (
    /^https?:\/\/(github\.com|raw\.githubusercontent\.com)\/MimicHunterZ\/MobileUse\//i.test(
      href,
    ) && decodeURIComponent(new URL(href).pathname).endsWith(`/${draft}`)
  );
}

test("the local design draft stays outside the repository", () => {
  expect(files.includes(draft), `Untrack ${draft} with git rm --cached -- ${draft}`).toBe(false);
  for (const [file, page] of pages) {
    expect([...page.external].filter(draftLink), `Remove links to ${draft} from ${file}`).toEqual(
      [],
    );
  }
});

test("GitHub links cannot bypass the local draft exclusion", () => {
  const url = `https://github.com/MimicHunterZ/MobileUse/blob/main/${draft}#notes`;
  expect(draftLink(url)).toBe(true);
  expect(draftLink(url.replace("MimicHunterZ", "another-owner"))).toBe(false);
});

function adrErrors(files: Iterable<string>) {
  const owners = new Map<string, string>();
  const errors: string[] = [];
  for (const file of files) {
    if (dirname(file) !== "docs/adr") continue;
    const id = /^docs\/adr\/(\d{4})-.+\.md$/.exec(file)?.[1];
    if (!id) {
      errors.push(`${file}: name the decision NNNN-slug.md`);
      continue;
    }
    const owner = owners.get(id);
    if (owner) errors.push(`${file} and ${owner}: assign distinct ADR numbers instead of ${id}`);
    else owners.set(id, file);
  }
  return errors;
}

test("decision records have distinct four-digit identifiers", () => {
  expect(adrErrors(pages.keys())).toEqual([]);
});

test("a new decision cannot reuse a number under a different name or omit leading zeroes", () => {
  const errors = adrErrors(["docs/adr/0001-a.md", "docs/adr/0001-b.md", "docs/adr/2-c.md"]);
  expect(errors).toEqual([expect.stringContaining("0001-b.md"), expect.stringContaining("2-c.md")]);
});

test("relative Markdown links resolve to repository files and headings", () => {
  expect(linkErrors(pages, paths)).toEqual([]);
});

test("permalinks use paths and line numbers from the cited revision", () => {
  const base = "https://github.com/MimicHunterZ/MobileUse/blob/34144639/packages";
  const old = `${base}/mused/src/tree-service.ts`;
  const moved = `${base}/mobileuse-daemon/src/tree-service.ts`;
  const page = markdownPage(
    "notes.md",
    `[old](${old}#L1-L2) [moved](${moved}) [past EOF](${old}#L3)`,
  );
  const errors = historyErrors(page.external, (object) =>
    object === "34144639:packages/mused/src/tree-service.ts" ? "one\ntwo\n" : undefined,
  );
  expect(errors).toEqual([expect.stringContaining(moved), expect.stringContaining("#L3")]);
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
