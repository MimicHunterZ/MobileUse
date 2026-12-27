import { readFileSync } from "node:fs";

function templateLines(path: string): readonly string[] {
  return readFileSync(new URL(`./templates/${path}`, import.meta.url), "utf8")
    .replace(/\r?\n$/, "")
    .split(/\r?\n/);
}

type Sections = Record<string, readonly string[]>;

function render(path: string, sections: Sections): string[] {
  const pending = new Map(Object.entries(sections));
  const lines = templateLines(path).flatMap((line) => {
    const name = /^\s*\/\/ @generated (.+)$/.exec(line)?.[1];
    if (!name) return [line];
    const block = pending.get(name);
    if (!block) throw new Error(`${path}: unknown or duplicate marker ${name}`);
    pending.delete(name);
    return block;
  });
  if (pending.size) throw new Error(`${path}: missing markers ${[...pending.keys()].join(", ")}`);
  return lines;
}

export const dartTemplates = {
  evalRuntime: (sections: Sections) => render("dart/eval_runtime.dart", sections),
  get decodeHelpers() {
    return templateLines("dart/decode_helpers.dart");
  },
};

export const kotlinTemplates = {
  get hostExtensions() {
    return templateLines("kotlin/HostExtensions.kt");
  },
  get jsonParser() {
    return templateLines("kotlin/JsonParser.kt");
  },
  get flutterJsonParser() {
    return templateLines("kotlin/FlutterJsonParser.kt");
  },
};

export const swiftTemplates = {
  get hostExtensions() {
    return templateLines("swift/HostExtensions.swift");
  },
  flutterJsonCodec: (sections: Sections) => render("swift/FlutterJsonCodec.swift", sections),
};
