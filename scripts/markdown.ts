import { posix } from "node:path";
import { marked } from "marked";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";

export function markdownPage(file: string, text: string) {
  const anchors = new Set<string>();
  const links = new Map<string, string>();
  const external = new Set<string>();
  const body = text.replace(/^---\r?\n[\s\S]*?\n---\s*\n/, "");
  function addLink(href: string) {
    if (/^(https?:|mailto:)/i.test(href)) {
      external.add(href);
      return;
    }
    const [path] = href.split(/[?#]/);
    const decoded = decodeURIComponent(path ?? "");
    const target = posix.isAbsolute(decoded)
      ? decoded
      : decoded
        ? posix.join(posix.dirname(file), decoded).replace(/\/$/, "")
        : file;
    links.set(href, target);
  }
  function visitHtml(node: DefaultTreeAdapterTypes.Node) {
    if ("attrs" in node) {
      for (const { name, value } of node.attrs) {
        if (name === "id" || (node.tagName === "a" && name === "name")) anchors.add(value);
        if (
          name === "href" ||
          name === "src" ||
          name === "poster" ||
          (node.tagName === "object" && name === "data")
        )
          addLink(value.trim());
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visitHtml);
  }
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
    if (token.type === "link" || token.type === "image") addLink(token.href);
    if (token.type === "html") visitHtml(parseFragment(token.raw));
  });
  return { links, anchors, body, external };
}

export function linkErrors(
  pages: Map<string, ReturnType<typeof markdownPage>>,
  paths: ReadonlySet<string>,
) {
  const errors: string[] = [];
  for (const [file, { links }] of pages) {
    for (const [href, target] of links) {
      const hash = href.indexOf("#");
      const anchor = hash < 0 ? undefined : href.slice(hash + 1);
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
