import type { FindMatch, FindParams, RawNode } from "@mimichunterz/mobileuse-protocol";
import { formatVisibilityMeta } from "../tree/tree-service.ts";
import { walkTree } from "../tree/tree-walk.ts";

export type FindCriteria = Pick<FindParams, "text" | "className" | "testId" | "exact">;
export type FindMatchableNode = Pick<
  RawNode,
  "className" | "simpleName" | "text" | "hint" | "label" | "value" | "testId"
>;

function matchesText(node: FindMatchableNode, query: string, exact: boolean): boolean {
  const needle = exact ? query : query.toLowerCase();
  for (const field of [node.text, node.hint, node.label, node.value]) {
    if (field === undefined) continue;
    if (exact ? field === needle : field.toLowerCase().includes(needle)) return true;
  }
  return false;
}

export function matchesFindCriteria(node: FindMatchableNode, criteria: FindCriteria): boolean {
  if (criteria.className !== undefined) {
    if (node.className !== criteria.className && node.simpleName !== criteria.className)
      return false;
  }
  if (criteria.testId !== undefined && node.testId !== criteria.testId) return false;
  if (criteria.text !== undefined && !matchesText(node, criteria.text, criteria.exact === true)) {
    return false;
  }
  return true;
}

function toMatch(node: RawNode, parent: RawNode | undefined): FindMatch {
  const visibility = node.visibility ? formatVisibilityMeta(node.visibility, false) : null;
  return {
    ref: `@${node.id}`,
    className: node.simpleName,
    ...(node.text !== undefined ? { text: node.text } : {}),
    ...(node.hint !== undefined ? { hint: node.hint } : {}),
    ...(node.label !== undefined ? { label: node.label } : {}),
    ...(node.value !== undefined ? { value: node.value } : {}),
    ...(node.testId !== undefined ? { testId: node.testId } : {}),
    ...(node.state.enabled ? {} : { disabled: true as const }),
    actions: [...node.actions],
    ...(visibility ? { visibility } : {}),
    ...(parent ? { parent: `@${parent.id}` } : {}),
  };
}

/**
 * Matches every node of the uncompressed tree (hidden and offscreen included, reported through
 * `visibility`). Conditions combine with AND: `text` is a case-insensitive substring of text, hint,
 * label or value (equality with `exact`); `className` equals the simple or full class name;
 * `testId` matches exactly.
 */
export function findNodes(roots: readonly RawNode[], criteria: FindCriteria): FindMatch[] {
  const out: FindMatch[] = [];
  for (const { node, parent } of walkTree(roots)) {
    if (matchesFindCriteria(node, criteria)) out.push(toMatch(node, parent));
  }
  return out;
}
