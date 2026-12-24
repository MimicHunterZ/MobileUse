import { marked } from "marked";
import { parse } from "yaml";
import { linkErrors, markdownPage } from "../markdown.ts";
import { commands } from "./render.ts";

function metadataError(text: string) {
  const yaml = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1];
  if (!yaml) return "missing YAML frontmatter";
  try {
    const metadata = parse(yaml);
    if (metadata?.name !== "mobileuse") return "expected name mobileuse";
    const description = metadata.description;
    if (
      typeof description !== "string" ||
      !description.trim() ||
      description.trim().length > 1024 ||
      /[<>]|^\[TODO:/.test(description.trim())
    )
      return "invalid description";
    const extra = Object.keys(metadata).filter(
      (key) => !["name", "description", "license", "allowed-tools", "metadata"].includes(key),
    );
    if (extra.length) return `unexpected metadata: ${extra.join(", ")}`;
  } catch (error) {
    return String(error);
  }
  return undefined;
}

function commandLinks(body: string) {
  const tokens = marked.lexer(body).filter((token) => token.type !== "space");
  const headings = tokens.filter(
    (token) => token.type === "heading" && token.depth === 2 && token.text === "命令索引",
  );
  const [heading] = headings;
  const list = heading && headings.length === 1 && tokens[tokens.indexOf(heading) + 1];
  const links = new Map<string, string>();
  if (list && list.type === "list") {
    for (const item of list.items) {
      marked.walkTokens(item.tokens, (token) => {
        if (token.type === "link") links.set(token.text, token.href);
      });
    }
  }
  return links;
}

export function skillErrors(files: Map<string, string>) {
  const pages = new Map([...files].map(([path, body]) => [path, markdownPage(path, body)]));
  const errors = linkErrors(pages, new Set(files.keys()));
  const metadata = metadataError(files.get("SKILL.md") ?? "");
  if (metadata) errors.push(`SKILL.md: ${metadata}`);
  const links = commandLinks(pages.get("SKILL.md")?.body ?? "");
  for (const name of Object.keys(commands)) {
    const path = `references/${name.replaceAll(" ", "-")}.md`;
    if (links.get(name) !== path)
      errors.push(`SKILL.md: expected ${name} in index linking to ${path}`);
    if (!pages.has(path)) errors.push(`${path}: missing command reference`);
  }
  for (const [path, page] of pages) {
    if (/^ {0,3}\[TODO:.*\]\s*$/m.test(page.body)) errors.push(`${path}: unfinished placeholder`);
  }
  return errors;
}
