import { posix } from "node:path";
import { marked } from "marked";

export function markdownPage(file: string, text: string) {
  const anchors = new Set<string>();
  const links = new Map<string, string>();
  const body = text.replace(/^---\r?\n[\s\S]*?\n---\s*\n/, "");
  marked.walkTokens(marked.lexer(body), (token) => {
    if (token.type === "heading") {
      const slug = token.text
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
        .replaceAll(" ", "-");
      let id = slug;
      for (let i = 1; anchors.has(id); i++) id = `${slug}-${i}`;
      anchors.add(id);
    }
    if (token.type !== "link" && token.type !== "image") return;
    const href: string = token.href;
    if (/^(https?:|mailto:)/i.test(href)) return;
    const [path] = href.split(/[?#]/);
    const decoded = decodeURIComponent(path ?? "");
    const target = posix.isAbsolute(decoded)
      ? decoded
      : decoded
        ? posix.join(posix.dirname(file), decoded).replace(/\/$/, "")
        : file;
    links.set(href, target);
  });
  return { links, anchors, body };
}

export function linkErrors(
  pages: Map<string, ReturnType<typeof markdownPage>>,
  paths: ReadonlySet<string>,
) {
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
  return errors;
}
