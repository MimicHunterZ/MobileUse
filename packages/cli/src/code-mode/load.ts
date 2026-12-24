import { registerHooks, stripTypeScriptTypes } from "node:module";
import type { JsonValue } from "@mimichunterz/mobileuse-protocol";
import { init, parse } from "es-module-lexer";
import type { Muse } from "./api.ts";

const newline = /\r\n|[\n\r\u2028\u2029]/;

function staticImports(url: string, code: string) {
  try {
    return parse(code)[0].filter(({ d, ss }) => d === -1 && code.startsWith("import", ss));
  } catch (error) {
    // Ask Node for its TypeScript diagnostic with the same line offset as the wrapper.
    stripTypeScriptTypes(`\n${code}`, { sourceUrl: url });
    throw error;
  }
}

async function wrapScript(url: string, code: string) {
  await init;
  let body = "";
  let declarations = "";
  let cursor = 0;
  const imports = staticImports(url, code);
  for (const { ss, se } of imports) {
    const statement = code.slice(ss, se);
    const preceding = code.slice(cursor, ss);
    // Preserve line and column offsets in both sections, including same-line statements.
    declarations += `${preceding.replace(/[^;\r\n\u2028\u2029]/g, " ")}${statement}`;
    body += `${preceding};${statement.slice(1).replace(/./g, " ")}`;
    cursor = se;
  }
  const source = `export default async function (muse) {\n${body}${code.slice(cursor)}\n}\n${declarations}`;
  return { source, imports };
}

export async function loadScript(url: string, code: string) {
  const { source, imports } = await wrapScript(url, code);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === url) return { url, shortCircuit: true };
      try {
        return next(specifier, context);
      } catch (error) {
        if (context.parentURL !== url || !(error instanceof Error)) throw error;
        // Node reports no user frame when static resolution fails.
        const matches = imports.filter(({ n }) => n === specifier);
        const statement = matches.find(
          ({ ss, se }) => matches.length === 1 || stripTypeScriptTypes(code.slice(ss, se)).trim(),
        );
        if (statement) {
          const prefix = code.slice(0, statement.ss).split(newline);
          const column = (prefix.at(-1)?.length ?? 0) + 1;
          error.stack += `\n    at ${url}:${prefix.length + 1}:${column}`;
        }
        throw error;
      }
    },
    load(specifier, context, next) {
      if (specifier !== url) return next(specifier, context);
      return {
        shortCircuit: true,
        format: "module-typescript",
        source,
      };
    },
  });
  try {
    const script: { default: (muse: Muse) => Promise<JsonValue | undefined> } = await import(url);
    return script.default;
  } finally {
    hooks.deregister();
  }
}

export function scriptLocation(url: string, source: string, code: string, error: Error) {
  const location: { source: string; name: string; stack?: string; line?: number; column?: number } =
    {
      source,
      name: error.name,
    };
  if (!error.stack) return location;
  const marker = error.stack.match(/^([ \t]*)\^+$/m);
  const lines = code.split(newline);
  location.stack = error.stack.replace(
    /(file:\/\/\S+?):(\d+)(?::(\d+))?(?=\)?$)/gm,
    (frame, file: string, line: string, column?: string) => {
      if (file !== url) return frame;
      const generated = Number(line);
      const closingBrace = lines.length + 2;
      const original =
        generated > closingBrace ? generated - closingBrace : Math.min(generated - 1, lines.length);
      location.line ??= original;
      if (column) location.column ??= Number(column);
      else if (generated === closingBrace) location.column ??= (lines.at(-1)?.length ?? 0) + 1;
      else if (marker) location.column ??= marker[0].indexOf("^") + 1;
      return `${source}:${original}${column ? `:${column}` : ""}`;
    },
  );
  return location;
}
