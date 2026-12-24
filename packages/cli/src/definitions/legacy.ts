import { targetOptions } from "./options.ts";

function value<const Name extends string>(name: Name) {
  return { name, kind: "value" } as const;
}

const input = [...targetOptions, value("format")] as const;

export const legacy = {
  key: { maxArgs: 1, options: input },
  doubletap: { maxArgs: 1, options: [...input, value("interval")] },
  longpress: { maxArgs: 1, options: [...input, value("duration")] },
} as const;
