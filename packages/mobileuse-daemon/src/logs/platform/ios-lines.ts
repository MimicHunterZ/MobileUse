import { constants } from "node:buffer";

export function utf8Lines(
  read: (line: string) => void,
  loss: (reason: string) => void,
  maxBytes: number | undefined,
) {
  let decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let size = 0;
  let invalid = false;

  function clear() {
    decoder = new TextDecoder("utf-8", { fatal: true });
    pending = "";
    size = 0;
    invalid = false;
  }

  function consume(bytes: Buffer, partial: boolean) {
    if (invalid) {
      invalid = partial;
      return;
    }
    size += bytes.length;
    const overBudget = maxBytes !== undefined && size > maxBytes;
    try {
      if (overBudget) throw new RangeError();
      const text = decoder.decode(bytes, { stream: partial });
      if (pending.length + text.length > constants.MAX_STRING_LENGTH) throw new RangeError();
      pending += text;
    } catch (error) {
      loss(
        overBudget
          ? "Console line exceeds the configured app log buffer"
          : error instanceof RangeError
            ? "iOS log line exceeds the Node string limit"
            : "Malformed UTF-8 in iOS log line",
      );
      clear();
      invalid = partial;
      return;
    }
    if (partial) return;
    read(pending);
    pending = "";
    size = 0;
  }

  return {
    clear,
    push(chunk: Buffer) {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start);
        if (end < 0) return consume(chunk.subarray(start), true);
        consume(chunk.subarray(start, end), false);
        start = end + 1;
      }
    },
    finish() {
      if (size) consume(Buffer.alloc(0), false);
    },
  };
}
