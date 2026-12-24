import { parse } from "yaml";
import { linkErrors, markdownPage } from "../markdown.ts";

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

export function skillErrors(files: Map<string, string>) {
  const pages = new Map([...files].map(([path, body]) => [path, markdownPage(path, body)]));
  const errors = linkErrors(pages, new Set(files.keys()));
  const metadata = metadataError(files.get("SKILL.md") ?? "");
  if (metadata) errors.push(`SKILL.md: ${metadata}`);
  const index = pages.get("SKILL.md");
  for (const [path, page] of pages) {
    if (path !== "SKILL.md" && !index?.links.has(path))
      errors.push(`SKILL.md: missing command link to ${path}`);
    if (/^ {0,3}\[TODO:.*\]\s*$/m.test(page.body)) errors.push(`${path}: unfinished placeholder`);
  }
  return errors;
}
