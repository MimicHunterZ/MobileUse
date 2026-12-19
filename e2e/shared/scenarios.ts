import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Platform = "android" | "ios";
export type Demo = Platform | "flutter";

export interface Scene {
  id: string;
  title: string;
  group: string;
  description: string;
  report: boolean;
  toolkit?: "view" | "compose";
  host?: "basic" | "interactions" | "review";
  platform?: Platform;
  page?: string;
  menu?: boolean;
}

export function loadScenarios(demo: Demo, platform: Platform): Scene[] {
  const path = join(import.meta.dirname, "../../demos", demo, "scenarios.json");
  const entries: unknown = JSON.parse(readFileSync(path, "utf8"));
  assert(Array.isArray(entries) && entries.length, `Empty scenario catalog: ${path}`);
  const ids = new Set<string>();
  const scenes: Scene[] = [];
  for (const [index, entry] of entries.entries()) {
    const location = `${path}[${index}]`;
    assert(entry && typeof entry === "object", location);
    for (const key of ["id", "title", "group", "description"]) {
      assert(typeof entry[key] === "string" && entry[key].trim(), `${location}: invalid ${key}`);
    }
    assert(typeof entry.report === "boolean", `${location}: invalid report flag`);
    assert(!ids.has(entry.id), `${location}: duplicate scene ${entry.id}`);
    ids.add(entry.id);
    if (demo === "android") {
      assert(["view", "compose"].includes(entry.toolkit), `${location}: invalid toolkit`);
    } else if (demo === "ios") {
      assert(["basic", "interactions", "review"].includes(entry.host), `${location}: invalid host`);
    } else {
      if ("platform" in entry)
        assert(["ios", "android"].includes(entry.platform), `${location}: invalid platform`);
      if ("page" in entry)
        assert(typeof entry.page === "string" && entry.page.trim(), `${location}: invalid page`);
      if ("menu" in entry)
        assert(typeof entry.menu === "boolean", `${location}: invalid menu flag`);
      if (entry.platform && entry.platform !== platform) continue;
    }
    scenes.push(entry);
  }
  return scenes;
}
