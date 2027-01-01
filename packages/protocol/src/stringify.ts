// Keep the native fast path. V8's stack limit can be reached well below the frame byte limit.
export function stringifyJson(value: unknown, pretty: boolean): string {
  try {
    return JSON.stringify(value, null, pretty ? 2 : undefined);
  } catch (error) {
    if (!(error instanceof RangeError) || error.message !== "Maximum call stack size exceeded")
      throw error;
  }

  return stringifyJsonIterative(value, pretty ? (depth) => `\n${"  ".repeat(depth)}` : undefined);
}

// Embedded in the offline report. Keep the writer independent of module scope.
export function stringifyJsonIterative(
  value: unknown,
  indent: ((depth: number) => string) | undefined,
): string {
  const chunks: string[] = [];
  const active = new Set<object>();
  const pending: (() => void)[] = [];

  function prepare(value: unknown, key: string) {
    if (
      (value !== null && typeof value === "object") ||
      typeof value === "function" ||
      typeof value === "bigint"
    ) {
      const toJSON = Reflect.get(Object(value), "toJSON");
      if (typeof toJSON === "function") value = Reflect.apply(toJSON, value, [key]);
    }
    if (typeof value === "function" || typeof value === "symbol") return undefined;
    if (value instanceof Number) return +value;
    if (value instanceof String) return String(value);
    if (value instanceof Boolean) return Boolean.prototype.valueOf.call(value);
    if (typeof value === "bigint" || value instanceof BigInt)
      throw new TypeError("Do not know how to serialize a BigInt");
    return value;
  }

  function write(item: unknown, depth: number) {
    if (!item || typeof item !== "object" || Reflect.get(JSON, "isRawJSON")?.(item)) {
      chunks.push(JSON.stringify(item) ?? "null");
      return;
    }
    if (active.has(item)) throw new TypeError("Converting circular structure to JSON");
    active.add(item);
    // A getter can change the remaining properties. Snapshot keys or length, never the values.
    const keys = Array.isArray(item) ? undefined : Object.keys(item);
    const length = keys?.length ?? Math.trunc(Reflect.get(item, "length"));
    if (length > 0xffffffff) throw new RangeError("Invalid array length");
    let first = true;
    let index = 0;
    chunks.push(keys ? "{" : "[");
    pending.push(function advance() {
      while (index < length) {
        const key = keys?.[index] ?? String(index);
        index++;
        const field = prepare(Reflect.get(item, key), key);
        if (keys && field === undefined) continue;
        if (!first) chunks.push(",");
        first = false;
        if (indent) chunks.push(indent(depth + 1));
        if (keys) chunks.push(JSON.stringify(key), indent ? ": " : ":");
        pending.push(advance);
        write(field, depth + 1);
        return;
      }
      if (indent && !first) chunks.push(indent(depth));
      chunks.push(keys ? "}" : "]");
      active.delete(item);
    });
  }

  const root = prepare(value, "");
  if (root === undefined) throw new TypeError("Result is not a JSON value");
  write(root, 0);
  for (let next = pending.pop(); next; next = pending.pop()) next();
  return chunks.join("");
}
