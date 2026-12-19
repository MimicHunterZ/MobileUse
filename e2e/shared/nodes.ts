import type { RawNode } from "@mimichunterz/mobileuse-protocol";

export function flatten(roots: RawNode[]): RawNode[] {
  const nodes: RawNode[] = [];
  const stack = roots.toReversed();
  while (stack.length) {
    const node = stack.pop() as RawNode;
    nodes.push(node);
    if (!node.children) continue;
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i] as RawNode);
  }
  return nodes;
}

export function requireNode(node: RawNode | undefined, description: string): RawNode {
  if (!node) throw new Error(`Missing node: ${description}`);
  return node;
}
