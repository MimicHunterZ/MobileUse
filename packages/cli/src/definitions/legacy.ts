import { targetOptions } from "./options.ts";

function value<const Name extends string>(name: Name) {
  return { name, kind: "value" } as const;
}

const input = [...targetOptions, value("format")] as const;

export const legacy = {
  tree: {
    maxArgs: 1,
    options: [...targetOptions, { name: "full", kind: "flag" }, value("depth"), value("format")],
  },
  locate: { maxArgs: 1, options: targetOptions },
  eval: {
    maxArgs: 2,
    options: [...targetOptions, value("file"), value("thread"), value("runtime"), value("library")],
  },
  key: { maxArgs: 1, options: input },
  doubletap: { maxArgs: 1, options: [...input, value("interval")] },
  longpress: { maxArgs: 1, options: [...input, value("duration")] },
  swipe: { maxArgs: 2, options: [...input, value("distance"), value("duration")] },
  drag: {
    maxArgs: 2,
    options: [...input, value("distance"), value("duration"), value("hold"), value("pause")],
  },
} as const;
