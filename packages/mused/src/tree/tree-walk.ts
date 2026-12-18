export function* walkTree<T extends { children?: T[] }>(roots: readonly T[]) {
  const pending = roots
    .map((node) => ({ node, parent: undefined as T | undefined, depth: 0 }))
    .reverse();
  for (let item = pending.pop(); item; item = pending.pop()) {
    yield item;
    for (const child of item.node.children?.toReversed() ?? []) {
      pending.push({ node: child, parent: item.node, depth: item.depth + 1 });
    }
  }
}

export function mapTree<T extends { children?: T[] }, U extends { children?: U[] }>(
  roots: T[],
  transform: (node: T) => U,
): U[] {
  const result: U[] = [];
  const path = [result];
  for (const { node, depth } of walkTree(roots)) {
    const copy = transform(node);
    const siblings = path[depth];
    if (!siblings) throw new Error("Missing parent in tree traversal");
    siblings.push(copy);
    if (node.children?.length) {
      copy.children = [];
      path[depth + 1] = copy.children;
    }
  }
  return result;
}
