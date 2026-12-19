// Exercise the generated report's own tab and download handlers without a browser or device.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { runInNewContext } from "node:vm";
import { checkJson } from "@mimichunterz/mobileuse-snapshot-test";
import { parse } from "yaml";
import { writeReview } from "./review.ts";

const { output, text, yaml, ref } = JSON.parse(readFileSync(0, "utf8"));
const view = parse(yaml);
const full = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
const filename = basename(view.snapshotPath);
// Only the image dimensions are read; this test does not decode or display screenshots.
const header = Buffer.alloc(24);
header.writeUInt32BE(1080, 16);
header.writeUInt32BE(2400, 20);
const state = { key: "login", yaml, full, png: header.toString("base64") };
await writeReview(output, {
  cases: [{ id: "login", title: "登录", group: "demo", states: [state] }],
});
const html = readFileSync(output, "utf8");

let saved;
function element() {
  return {
    style: {},
    onclick: undefined,
    parentElement: { clientWidth: 500, clientHeight: 500 },
    classList: { toggle() {} },
    add() {},
    append() {},
    replaceChildren() {},
    click() {
      saved = this;
    },
  };
}
const ids = new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [id, element()]));
const tabs = Array.from(html.matchAll(/data-tab="(\w+)"/g), ([, tab]) => ({
  ...element(),
  dataset: { tab },
}));
ids.get("data").textContent = html.match(
  /<script type="application\/json" id="data">([\s\S]*?)<\/script>/,
)[1];
runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
  document: {
    getElementById: (id) => ids.get(id),
    createElement: element,
    querySelectorAll: (selector) => (selector === "[data-tab]" ? tabs : []),
    addEventListener() {},
  },
  Option: class {},
  ResizeObserver: class {
    observe() {}
  },
  window: {},
  location: { hash: "" },
  Blob,
  URL: { createObjectURL: (blob) => blob },
  setTimeout() {},
});

async function download(name) {
  saved = undefined;
  ids.get("save").onclick();
  assert.equal(saved.download, name);
  return saved.href.text();
}
assert.equal(ids.get("code").className, "text");
assert(ids.get("code").innerHTML.includes(`data-ref="${ref}">@${ref}</button>`));
assert.equal(
  await download("login.txt"),
  text.replace(
    /^snapshotId: .+\nsnapshotPath: .+/,
    `snapshotId: ${view.snapshotId}\nsnapshotPath: ${filename}`,
  ),
);
tabs.find((button) => button.dataset.tab === "yaml").onclick();
assert.deepEqual(parse(await download("login.yml")), { ...view, snapshotPath: filename });
tabs.find((button) => button.dataset.tab === "json").onclick();
checkJson(JSON.parse(ids.get("code").textContent), full);
checkJson(JSON.parse(await download(filename)), full);
