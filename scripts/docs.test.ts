import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { expect, test } from "vitest";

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
    .map((file) => {
      const text = readFileSync(resolve(root, file), "utf8").replace(
        /^ {0,3}```[^\n]*\n[\s\S]*?^ {0,3}```[ \t]*$/gm,
        "",
      );
      const anchors = new Set<string>();
      for (const [, title] of text.matchAll(/^#{1,6} +(.+)$/gm)) {
        if (!title) continue;
        const slug = title
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
          .replaceAll(" ", "-");
        let id = slug;
        for (let i = 1; anchors.has(id); i++) id = `${slug}-${i}`;
        anchors.add(id);
      }
      const links = new Map<string, string>();
      for (const [, href] of text.matchAll(/\]\(([^\s)]+)\)/g)) {
        if (!href || /^[a-z][\w+.-]*:/i.test(href)) continue;
        const [path] = href.split("#");
        const target = path
          ? relative(root, resolve(root, dirname(file), decodeURIComponent(path)))
          : file;
        links.set(href, target);
      }
      return [file, { links, anchors }] as const;
    }),
);

test("relative Markdown links resolve to repository files and headings", () => {
  const errors: string[] = [];
  for (const [file, { links }] of pages) {
    for (const [href, target] of links) {
      const anchor = href.split("#")[1];
      if (!paths.has(target)) errors.push(`${file}: replace missing or ignored path ${href}`);
      else if (
        anchor &&
        pages.has(target) &&
        !pages.get(target)?.anchors.has(decodeURIComponent(anchor))
      ) {
        errors.push(`${file}: update heading link ${href}`);
      }
    }
  }
  expect(errors).toEqual([]);
});

test.each(["architecture", "commands"])("docs/%s topics are listed in their overview", (dir) => {
  const index = dir === "architecture" ? "docs/architecture.md" : "docs/cli.md";
  const listed = new Set(pages.get(index)?.links.values());
  for (const file of pages.keys()) {
    if (dirname(file) !== `docs/${dir}`) continue;
    expect(listed.has(file), `Link ${file} from ${index}`).toBe(true);
  }
});
