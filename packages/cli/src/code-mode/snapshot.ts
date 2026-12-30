import { isAsyncFunction } from "node:util/types";
import { type FindCriteria, matchesFindCriteria } from "@mimichunterz/mobileuse-daemon";
import type { RawNode, TreeGetJsonResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type ScriptOptions, scriptArgs, scriptOptions } from "../argv.ts";
import { parseFind } from "../commands/find.ts";
import type { CallControl, Execution } from "./execution.ts";

export type SnapshotPredicate = (node: SnapshotNode) => boolean;
export type SnapshotCriteria = FindCriteria | SnapshotPredicate;

export interface SerializedSnapshotNode extends Omit<RawNode, "children"> {
  readonly ref: string;
  readonly parent?: string;
  readonly children: readonly string[];
}

export interface SnapshotNode extends Omit<RawNode, "children"> {
  readonly ref: string;
  readonly parent?: SnapshotNode;
  readonly children: readonly SnapshotNode[];
  find(criteria: SnapshotCriteria): SnapshotNode[];
  closest(criteria: SnapshotCriteria): SnapshotNode | undefined;
  toJSON(): SerializedSnapshotNode;
}

export interface Snapshot extends Omit<TreeGetJsonResult, "tree"> {
  readonly tree: readonly SnapshotNode[];
  find(criteria: SnapshotCriteria): SnapshotNode[];
}

type NodeMatcher = (node: SnapshotNode) => boolean;

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function compileMatcher(args: readonly unknown[], name: string): NodeMatcher {
  if (args.length !== 1) {
    throw new RpcProtocolError("INVALID_ARGS", `Expected one query argument for ${name}`);
  }
  const [criteria] = args;
  if (typeof criteria === "function") {
    if (isAsyncFunction(criteria)) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `Async predicate is not supported in ${name}; use mobileuse.waitFor() instead`,
      );
    }
    return (node) => {
      const matched: unknown = criteria(node);
      if (isThenable(matched)) {
        // Absorb any rejection from the discarded thenable so catching INVALID_ARGS does not crash.
        void Promise.resolve(matched).catch(() => {});
        throw new RpcProtocolError(
          "INVALID_ARGS",
          `Async predicate is not supported in ${name}; use mobileuse.waitFor() instead`,
        );
      }
      return Boolean(matched);
    };
  }
  const parsedArgs = scriptArgs("find", [], scriptOptions("find", [criteria]), "local");
  if (parsedArgs.path !== "find") throw new Error("Unexpected command path");
  const parsed = parseFind(parsedArgs);
  return (node) => matchesFindCriteria(node, parsed);
}

function findInRoots(roots: readonly SnapshotNode[], args: readonly unknown[], name: string) {
  const matches = compileMatcher(args, name);
  const out: SnapshotNode[] = [];
  const stack: { nodes: readonly SnapshotNode[]; index: number }[] = [{ nodes: roots, index: 0 }];
  for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
    const node = frame.nodes[frame.index++];
    if (!node) {
      stack.pop();
      continue;
    }
    if (matches(node)) out.push(node);
    if (node.children.length > 0) stack.push({ nodes: node.children, index: 0 });
  }
  return out;
}

function findClosest(start: SnapshotNode, args: readonly unknown[]) {
  const matches = compileMatcher(args, "closest");
  for (let current: SnapshotNode | undefined = start; current; current = current.parent) {
    if (matches(current)) return current;
  }
  return undefined;
}

function nodeFind(this: SnapshotNode, ...args: [criteria: SnapshotCriteria]): SnapshotNode[] {
  return findInRoots(this.children, args, "find");
}

function nodeClosest(
  this: SnapshotNode,
  ...args: [criteria: SnapshotCriteria]
): SnapshotNode | undefined {
  return findClosest(this, args);
}

function nodeToJSON(this: SnapshotNode): SerializedSnapshotNode {
  const {
    id,
    ref,
    parent,
    children,
    find: _find,
    closest: _closest,
    toJSON: _toJSON,
    ...rest
  } = this;
  return {
    id,
    ref,
    ...rest,
    ...(parent !== undefined ? { parent: parent.ref } : {}),
    children: children.map((child) => child.ref),
  };
}

function wrapNodes(rawRoots: readonly RawNode[]): readonly SnapshotNode[] {
  const roots: SnapshotNode[] = [];
  Object.defineProperty(roots, "toJSON", { value: () => rawRoots });
  const stack: {
    rawNodes: readonly RawNode[];
    index: number;
    parent: SnapshotNode | undefined;
    target: SnapshotNode[];
  }[] = [{ rawNodes: rawRoots, index: 0, parent: undefined, target: roots }];

  for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
    const raw = frame.rawNodes[frame.index++];
    if (!raw) {
      Object.freeze(frame.target);
      if (frame.parent) Object.freeze(frame.parent);
      stack.pop();
      continue;
    }
    const { children: rawChildren, ...own } = raw;
    const children: SnapshotNode[] = [];
    const node: SnapshotNode = {
      ...own,
      ref: `@${raw.id}`,
      ...(frame.parent !== undefined ? { parent: frame.parent } : {}),
      children,
      find: nodeFind,
      closest: nodeClosest,
      toJSON: nodeToJSON,
    };
    for (const method of ["find", "closest", "toJSON"] as const) {
      Object.defineProperty(node, method, { enumerable: false });
    }
    frame.target.push(node);
    if (rawChildren?.length) {
      stack.push({ rawNodes: rawChildren, index: 0, parent: node, target: children });
    } else {
      Object.freeze(children);
      Object.freeze(node);
    }
  }

  return roots;
}

function wrapSnapshot(data: TreeGetJsonResult): Snapshot {
  const tree = wrapNodes(data.tree);
  return {
    ...data,
    tree,
    find(...args: [criteria: SnapshotCriteria]) {
      return findInRoots(tree, args, "find");
    },
  };
}

export async function snapshot(
  execution: Execution,
  options: ScriptOptions,
  control?: CallControl,
): Promise<Snapshot> {
  const data = await execution.call("tree", [], options, control);
  if (!("tree" in data)) throw new Error("Expected a JSON tree");
  return wrapSnapshot(data);
}
