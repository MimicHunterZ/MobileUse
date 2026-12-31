import { isAsyncFunction } from "node:util/types";
import {
  type FindCriteria,
  matchesFindCriteria,
  visitTree,
  walkTree,
} from "@mimichunterz/mobileuse-daemon";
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

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function compileMatcher(args: readonly unknown[], name: string): SnapshotPredicate {
  if (args.length !== 1) {
    throw new RpcProtocolError("INVALID_ARGS", `Expected one query argument for ${name}`);
  }
  const [criteria] = args;
  if (typeof criteria === "function") {
    const asyncError = () =>
      new RpcProtocolError(
        "INVALID_ARGS",
        `Async predicate is not supported in ${name}; use mobileuse.waitFor() instead`,
      );
    if (isAsyncFunction(criteria)) throw asyncError();
    return (node) => {
      const matched: unknown = criteria(node);
      if (isThenable(matched)) {
        // Absorb any rejection from the discarded thenable so catching INVALID_ARGS does not crash.
        void Promise.resolve(matched).catch(() => {});
        throw asyncError();
      }
      return Boolean(matched);
    };
  }
  const parsedArgs = scriptArgs("find", [], scriptOptions(name, [criteria]), "local");
  if (parsedArgs.path !== "find") throw new Error("Unexpected command path");
  const parsed = parseFind(parsedArgs);
  return (node) => matchesFindCriteria(node, parsed);
}

function findInRoots(roots: readonly SnapshotNode[], args: readonly unknown[]) {
  const matches = compileMatcher(args, "find");
  const out: SnapshotNode[] = [];
  for (const { node } of walkTree(roots)) {
    if (matches(node)) out.push(node);
  }
  return out;
}

function nodeFind(this: SnapshotNode, ...args: [criteria: SnapshotCriteria]): SnapshotNode[] {
  return findInRoots(this.children, args);
}

function nodeClosest(
  this: SnapshotNode,
  ...args: [criteria: SnapshotCriteria]
): SnapshotNode | undefined {
  const matches = compileMatcher(args, "closest");
  for (let node: SnapshotNode | undefined = this; node; node = node.parent) {
    if (matches(node)) return node;
  }
  return undefined;
}

function nodeToJSON(this: SnapshotNode): SerializedSnapshotNode {
  const { id, ref, parent, children, ...rest } = this;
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
  type BuildingNode = SnapshotNode & { children: SnapshotNode[] };
  visitTree<RawNode, BuildingNode | null>(
    rawRoots,
    null,
    ({ children: _, ...own }, parent) => {
      const node: BuildingNode = {
        ...own,
        ref: `@${own.id}`,
        ...(parent && { parent }),
        children: [],
        find: nodeFind,
        closest: nodeClosest,
        toJSON: nodeToJSON,
      };
      for (const method of ["find", "closest", "toJSON"] as const) {
        Object.defineProperty(node, method, { enumerable: false });
      }
      (parent?.children ?? roots).push(node);
      return node;
    },
    (_, node) => {
      if (!node) return;
      Object.freeze(node.children);
      Object.freeze(node);
    },
  );
  return Object.freeze(roots);
}

function wrapSnapshot(data: TreeGetJsonResult): Snapshot {
  const tree = wrapNodes(data.tree);
  return {
    ...data,
    tree,
    find(...args: [criteria: SnapshotCriteria]) {
      return findInRoots(tree, args);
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
