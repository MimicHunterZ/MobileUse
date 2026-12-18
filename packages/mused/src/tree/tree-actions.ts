import {
  type ActionParams,
  ActionParamsSchema,
  checkSchema,
  type RawNode,
} from "@mimichunterz/mobileuse-protocol";

export function actionTokens(node: RawNode): string[] {
  const params = node.ext?.actionParams;
  if (!params || !checkSchema<ActionParams>(ActionParamsSchema, params)) return node.actions;
  const tokens: string[] = [];
  for (const action of node.actions) {
    tokens.push(action);
    switch (action) {
      case "swipe":
        if (params.swipe?.direction !== undefined) {
          tokens.push(`direction=${params.swipe.direction}`);
        }
        break;
      case "drag":
        if (params.drag?.axis !== undefined) tokens.push(`axis=${params.drag.axis}`);
        if (params.drag?.minimumDistance !== undefined) {
          tokens.push(`minimumDistance=${params.drag.minimumDistance}`);
        }
        break;
      case "longClick":
        if (params.longClick?.minimumDurationMs !== undefined) {
          tokens.push(`minimumDurationMs=${params.longClick.minimumDurationMs}`);
        }
        break;
      case "longPressDrag":
        if (params.longPressDrag?.minimumDurationMs !== undefined) {
          tokens.push(`minimumDurationMs=${params.longPressDrag.minimumDurationMs}`);
        }
        if (params.longPressDrag?.minimumDistance !== undefined) {
          tokens.push(`minimumDistance=${params.longPressDrag.minimumDistance}`);
        }
        break;
      default:
        break;
    }
  }
  return tokens;
}
