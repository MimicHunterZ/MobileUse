import { registerHooks, stripTypeScriptTypes } from "node:module";
import type { JsonValue } from "@mimichunterz/mobileuse-protocol";
import { init, parse } from "es-module-lexer";
import type { MobileUse } from "./api.ts";

const newline = /\r\n|[\n\r\u2028\u2029]/;

export function isCompileError(error: unknown) {
  if (!(error instanceof SyntaxError)) return false;
  if (
    "code" in error &&
    (error.code === "ERR_INVALID_TYPESCRIPT_SYNTAX" ||
      error.code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX")
  )
    return true;

  // import() also evaluates dependencies. Inspect only the throw site, and for
  // the shared JSON parser its direct caller, never a loader further down the stack.
  const stack = error.stack;
  if (typeof stack !== "string") return false;
  const header = `${error.name}: ${error.message}\n`;
  const start = stack.indexOf(header);
  if (start < 0) return false;
  const frames = stack.slice(start + header.length).trimStart();
  return (
    frames.startsWith("at compileSourceTextModule (node:internal/modules/esm/") ||
    frames.startsWith("at wrapSafe (node:internal/modules/cjs/") ||
    frames.startsWith(
      "at parse (<anonymous>)\n    at ModuleLoader.jsonStrategy (node:internal/modules/esm/translators:",
    ) ||
    /^at \S*[iI]nstantiate \(node:internal\/modules\/esm\/module_job:/.test(frames)
  );
}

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
  const source = `export default async function (mobileuse) {\n${body}${code.slice(cursor)}\n}\n${declarations}`;
  return { source, imports };
}

export async function loadScript(url: string, code: string) {
  const { source, imports } = await wrapScript(url, code);
  const resolved = new Map<string, string>();
  function locateImport(error: unknown, specifier: string | undefined) {
    if (!(error instanceof Error) || !specifier) return;
    const matches = imports.filter(({ n }) => n === specifier);
    const statement = matches.find(
      ({ ss, se }) => matches.length === 1 || stripTypeScriptTypes(code.slice(ss, se)).trim(),
    );
    if (!statement) return;
    const prefix = code.slice(0, statement.ss).split(newline);
    const column = (prefix.at(-1)?.length ?? 0) + 1;
    error.stack += `\n    at ${url}:${prefix.length + 1}:${column}`;
  }
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === url) return { url, shortCircuit: true };
      if (context.parentURL !== url) return next(specifier, context);
      try {
        const result = next(specifier, context);
        resolved.set(result.url, specifier);
        return result;
      } catch (error) {
        locateImport(error, specifier);
        throw error;
      }
    },
    load(specifier, context, next) {
      if (specifier !== url) {
        try {
          return next(specifier, context);
        } catch (error) {
          locateImport(error, resolved.get(specifier));
          throw error;
        }
      }
      return {
        shortCircuit: true,
        format: "module-typescript",
        source,
      };
    },
  });
  try {
    const script: { default: (mobileuse: MobileUse) => Promise<JsonValue | undefined> } =
      await import(url);
    return script.default;
  } catch (error) {
    // Node links builtins after the load hook has returned.
    if (error instanceof Error && "code" in error && error.code === "ERR_UNKNOWN_BUILTIN_MODULE") {
      for (const [module, specifier] of resolved) {
        if (module.startsWith("node:") && error.message.endsWith(`: ${module}`))
          locateImport(error, specifier);
      }
    }
    throw error;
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
  if (typeof error.stack !== "string") return location;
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
