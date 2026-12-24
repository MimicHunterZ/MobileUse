import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderSkill } from "./render.ts";

const root = resolve(import.meta.dirname, "../..");
const files = renderSkill((path) => readFileSync(join(root, "packages/cli/skill", path), "utf8"));
for (const [path, content] of files) {
  const target = join(root, ".agents/skills/mobileuse", path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}
