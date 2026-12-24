import { targetOptions } from "./options.ts";

function value<const Name extends string>(name: Name) {
  return { name, kind: "value" } as const;
}

const input = [...targetOptions, value("format")] as const;

export const legacy = {
  eval: {
    maxArgs: 2,
    options: [...targetOptions, value("file"), value("thread"), value("runtime"), value("library")],
  },
  key: { maxArgs: 1, options: input },
  doubletap: { maxArgs: 1, options: [...input, value("interval")] },
  longpress: { maxArgs: 1, options: [...input, value("duration")] },
} as const;
