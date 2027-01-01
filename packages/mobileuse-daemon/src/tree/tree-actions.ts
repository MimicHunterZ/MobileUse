import {
  ActionParamsSchema,
  type NodeActionKind,
  type RawNode,
} from "@mimichunterz/mobileuse-protocol";

// SDKs may serialize the same fields in a different order. Keep text, YAML and diffs stable.
const parameterOrder = new Map(
  Object.entries(ActionParamsSchema.properties).map(([action, schema]) => [
    action,
    Object.keys(schema.properties),
  ]),
);

export function actionTokens(node: RawNode): string[] {
  if (!node.actionParams) return node.actions;
  const params: Partial<Record<NodeActionKind, Record<string, string | number>>> =
    node.actionParams;
  const tokens: string[] = [];
  for (const action of node.actions) {
    tokens.push(action);
    const values = params[action];
    if (!values) continue;
    for (const key of parameterOrder.get(action) ?? []) {
      if (values[key] !== undefined) tokens.push(`${key}=${values[key]}`);
    }
  }
  return tokens;
}
