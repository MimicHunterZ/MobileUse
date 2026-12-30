import { strictEqual } from "node:assert";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

export function capturedLog(name: string, sha256: string) {
  const bytes = gunzipSync(readFileSync(new URL(`./fixtures/${name}.gz`, import.meta.url)));
  strictEqual(hash("sha256", bytes), sha256, name);
  return bytes;
}
