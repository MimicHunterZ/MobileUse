import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { markdownPage } from "./markdown.ts";

const root = resolve(import.meta.dirname, "..");
const pinned = /^https:\/\/github\.com\/MimicHunterZ\/MobileUse\/blob\/([a-f0-9]{7,40})\//i;

export function historyErrors(
  links: Iterable<string>,
  read: (object: string) => string | undefined,
) {
  const errors: string[] = [];
  for (const href of links) {
    const prefix = pinned.exec(href);
    if (!prefix) continue;
    const { pathname, hash } = new URL(href);
    const file = decodeURIComponent(pathname.split("/").slice(5).join("/"));
    const content = read(`${prefix[1]}:${file}`);
    if (content === undefined) {
      errors.push(`Check local Git history and the path at that revision: ${href}`);
      continue;
    }
    if (!hash.startsWith("#L")) continue;
    const lines = /^#L(\d+)(?:-L(\d+))?$/.exec(hash);
    const first = Number(lines?.[1]);
    const last = Number(lines?.[2] ?? first);
    const count = content ? content.replace(/\n$/, "").split("\n").length : 0;
    if (!(first >= 1 && first <= last && last <= count))
      errors.push(`Use a line range within the original ${count} lines: ${href}`);
  }
  return errors;
}

function readBlob(object: string) {
  const result = spawnSync("git", ["cat-file", "blob", object], {
    cwd: root,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  if (result.error) throw result.error;
  return result.status === 0 ? result.stdout : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const file of globSync("docs/research/**/*.md", { cwd: root })) {
    const page = markdownPage(file, readFileSync(resolve(root, file), "utf8"));
    for (const error of historyErrors(page.external, readBlob)) {
      console.error(`${file}: ${error}`);
      process.exitCode = 1;
    }
  }
}
