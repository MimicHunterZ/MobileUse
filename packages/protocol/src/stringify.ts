// Keep the native fast path. V8's stack limit can be reached well below the frame byte limit.
export function stringifyJson(value: unknown, pretty: boolean): string {
  try {
    return JSON.stringify(value, null, pretty ? 2 : undefined);
  } catch (error) {
    if (!(error instanceof RangeError) || error.message !== "Maximum call stack size exceeded")
      throw error;
  }

  const chunks: string[] = [];
  const active = new Set<object>();
  const pending: (() => void)[] = [];
  const indent = (depth: number) => (pretty ? `\n${"  ".repeat(depth)}` : "");

  function write(item: unknown, depth: number) {
    if (!item || typeof item !== "object") {
      chunks.push(JSON.stringify(item) ?? "null");
      return;
    }
    if (active.has(item)) throw new TypeError("Converting circular structure to JSON");
    active.add(item);
    const array = Array.isArray(item);
    const entries: [string | number, unknown][] = array
      ? Array.from(item.entries())
      : Object.entries(item).filter(([, field]) => field !== undefined);
    chunks.push(array ? "[" : "{");
    pending.push(() => {
      if (entries.length) chunks.push(indent(depth));
      chunks.push(array ? "]" : "}");
      active.delete(item);
    });
    let index = entries.length;
    for (const [key, field] of entries.reverse()) {
      const i = --index;
      pending.push(() => {
        if (i) chunks.push(",");
        chunks.push(indent(depth + 1));
        if (!array) chunks.push(JSON.stringify(key), pretty ? ": " : ":");
        write(field, depth + 1);
      });
    }
  }

  write(value, 0);
  for (let next = pending.pop(); next; next = pending.pop()) next();
  return chunks.join("");
}
