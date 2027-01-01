export function* walkTree<T extends { children?: readonly T[] }>(roots: readonly T[]) {
  const stack = [{ nodes: roots, index: 0, parent: undefined as T | undefined }];
  for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
    const index = frame.index++;
    const node = frame.nodes[index];
    if (!node) {
      stack.pop();
      continue;
    }
    yield { node, index, parent: frame.parent, depth: stack.length - 1 };
    if (node.children?.length) stack.push({ nodes: node.children, index: 0, parent: node });
  }
}

export function visitTree<T extends { children?: readonly T[] }, State>(
  roots: readonly T[],
  initial: State,
  enter: (node: T, parent: State) => State | undefined,
  leave?: (node: T, state: State, parent: State) => void,
) {
  const stack = [{ nodes: roots, index: 0, state: initial, owner: undefined as T | undefined }];
  for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
    const node = frame.nodes[frame.index++];
    if (!node) {
      stack.pop();
      const parent = stack.at(-1);
      if (parent && frame.owner) leave?.(frame.owner, frame.state, parent.state);
      continue;
    }
    const state = enter(node, frame.state);
    // A pruned branch has no state and needs no matching leave call.
    if (state === undefined) continue;
    if (node.children?.length) {
      stack.push({ nodes: node.children, index: 0, state, owner: node });
    } else {
      leave?.(node, state, frame.state);
    }
  }
}

export function mapTree<T extends { children?: readonly T[] }, U extends { children?: U[] }>(
  roots: readonly T[],
  transform: (node: T) => U,
): U[] {
  const result: U[] = [];
  visitTree(roots, result, (node, siblings) => {
    const copy = transform(node);
    siblings.push(copy);
    if (!node.children?.length) return;
    copy.children = [];
    return copy.children;
  });
  return result;
}
