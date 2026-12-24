import { commonOptions, deviceOption, lockOption, targetOptions } from "./options.ts";

function value<const Name extends string>(name: Name) {
  return { name, kind: "value" } as const;
}

const input = [...targetOptions, value("format")] as const;
const base = { maxArgs: 0, options: commonOptions } as const;

export const legacy = {
  "daemon status": base,
  "daemon stop": base,
  devices: base,
  apps: { maxArgs: 0, options: [...commonOptions, deviceOption] },
  lock: {
    maxArgs: 0,
    options: [
      ...commonOptions,
      deviceOption,
      value("ttl"),
      { ...value("note"), value: { minLength: 0 } },
    ],
  },
  unlock: {
    maxArgs: 0,
    options: [...commonOptions, deviceOption, lockOption, { name: "force", kind: "flag" }],
  },
  locks: base,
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
  tap: { maxArgs: 1, options: input },
  doubletap: { maxArgs: 1, options: [...input, value("interval")] },
  longpress: { maxArgs: 1, options: [...input, value("duration")] },
  swipe: { maxArgs: 2, options: [...input, value("distance"), value("duration")] },
  drag: {
    maxArgs: 2,
    options: [...input, value("distance"), value("duration"), value("hold"), value("pause")],
  },
} as const;
