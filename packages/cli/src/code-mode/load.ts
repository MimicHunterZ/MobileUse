import { registerHooks } from "node:module";
import type { JsonValue } from "@mimichunterz/mobileuse-protocol";

export async function loadScript(url: string, code: string) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return specifier === url ? { url, shortCircuit: true } : next(specifier, context);
    },
    load(specifier, context, next) {
      if (specifier !== url) return next(specifier, context);
      return {
        shortCircuit: true,
        format: "module-typescript",
        source: `export default async function () {\n${code}\n}`,
      };
    },
  });
  try {
    const script: { default: () => Promise<JsonValue | undefined> } = await import(url);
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
  const lines = code.split(/\r\n|[\n\r\u2028\u2029]/);
  location.stack = error.stack.replace(
    /(file:\/\/\S+?):(\d+)(?::(\d+))?/g,
    (frame, file: string, line: string, column?: string) => {
      if (file !== url) return frame;
      // The async function header occupies the first line of the virtual module.
      const original = Math.min(Number(line) - 1, lines.length);
      location.line ??= original;
      if (column) location.column ??= Number(column);
      else if (Number(line) - 1 > lines.length) location.column ??= (lines.at(-1)?.length ?? 0) + 1;
      else if (marker) location.column ??= marker[0].indexOf("^") + 1;
      return `${source}:${original}${column ? `:${column}` : ""}`;
    },
  );
  return location;
}
