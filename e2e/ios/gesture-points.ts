import { type Item, one, tagged } from "./nodes.ts";

type Operation = "tap" | "double" | "hold" | "drag" | "holdDrag" | "vertical" | "control";
export type Point = { x: number; y: number; operation: Operation; expected: string; ref: number };

export function gesturePoints(nodes: Item[], scale: number) {
  const tag = tagged(nodes);
  const points: Point[] = [];
  function add(key: string, operation: Operation, expected: string) {
    const node = tag(key);
    const { x, y, width, height } = node.bounds;
    points.push({
      x: (x + width / 2) / scale,
      y: (y + height / 2) / scale,
      operation,
      expected,
      ref: node.id,
    });
  }
  add("priority", "tap", "父优先");
  add("simultaneous", "tap", "子点击+父同时");
  add("exclusive", "tap", "单击");
  add("exclusive", "double", "双击");
  add("press", "tap", "轻点");
  add("press", "hold", "长按");
  add("drag", "tap", "点击");
  add("drag", "drag", "拖动");
  add("sequence", "drag", "无回调");
  add("sequence", "holdDrag", "长按拖动");
  add("scroll-drag", "drag", "横拖");
  add("scroll-drag", "vertical", "纵拖+滚动");
  const viewport = one(nodes.filter((n) => n.actions.includes("scroll")));
  const { x, y, width, height } = viewport.bounds;
  points.push({
    x: (x + width / 2) / scale,
    y: (y + height) / scale - 4,
    operation: "control",
    expected: "滚动",
    ref: viewport.id,
  });
  return points;
}
