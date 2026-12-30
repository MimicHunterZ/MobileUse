import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkedDiff, node, ref, type Session, saved } from "./fixture.ts";

export const modes = [
  "center+0",
  "thumb+0",
  "track+0",
  "button+0",
  "center+110",
  "thumb+110",
  "track+110",
  "button+110",
  "hold+110",
  "center+300",
  "track+300",
  "button+300",
  "hold+300",
];
export function directProbe(
  kind: string,
  { session, callbacks }: { session: Session; callbacks: string },
) {
  const { pid, query, tree } = session;
  const [what, ms] = kind.split("+");
  const file = join(dirname(callbacks), `delivery-${pid}`);
  const base = tree();
  const target = node(base, what === "button" ? "toggle-button" : "toggle");
  const toggle = node(base, "toggle");
  const { x, y, width, height } = target.bounds;
  const location = what === "thumb" ? 0.25 : what === "track" ? 0.83 : undefined;
  const at =
    location === undefined
      ? ref(target)
      : `${Math.floor(x + width * location)},${Math.floor(y + height / 2)}`;
  if (Number(ms) > 0) writeFileSync(join(dirname(callbacks), `backlog-${pid}`), String(ms));
  const issued = Date.now();
  const result = what === "hold" ? query("longpress", at, "--duration", "210") : query("tap", at);
  const replied = Date.now();
  assert.equal(result.delivery, "sent");
  const delta = checkedDiff(result, base);
  const captured = node(saved(delta), "toggle");
  const current = node(tree(), "toggle");
  const events = existsSync(callbacks) ? readFileSync(callbacks, "utf8") : "";
  const detail = `${kind} frame=${captured.state.checked} tree=${current.state.checked} callbacks=${events}`;
  console.log(
    "recovery",
    JSON.stringify({
      kind,
      action: "single",
      pid,
      issued,
      replied,
      collected: Date.now(),
      point: result.point,
      bounds: target.bounds,
      changed: delta.changed[ref(toggle)],
      detail,
    }),
  );
  console.log("delivery", pid, existsSync(file) ? readFileSync(file, "utf8") : "no touch received");
  assert.equal(events, what === "button" ? "button" : "on", detail);
  assert.equal(current.state.checked, true, detail);
  assert.equal(captured.state.checked, true, detail);
  assert.equal(delta.changed[ref(toggle)]?.state?.checked, true, detail);
}
