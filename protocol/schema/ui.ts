import { type Static, type TSchema, Type } from "@sinclair/typebox";
import {
  JsonObjectSchema,
  type JsonValue,
  type Rect,
  RectSchema,
  ScreenInfoSchema,
} from "./common.ts";

export const NodeActionKindValues = ["click", "longClick", "setText", "scroll"] as const;
export const NodeActionKindSchema = Type.Union(
  NodeActionKindValues.map((value) => Type.Literal(value)),
  { $id: "NodeActionKind" },
);
export type NodeActionKind = (typeof NodeActionKindValues)[number];

export const OffscreenDirectionValues = ["above", "below", "left", "right"] as const;
export const OffscreenDirectionSchema = Type.Union(
  OffscreenDirectionValues.map((value) => Type.Literal(value)),
  { $id: "OffscreenDirection" },
);
export type OffscreenDirection = (typeof OffscreenDirectionValues)[number];

export const NodeStateSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    checked: Type.Optional(Type.Boolean()),
    selected: Type.Optional(Type.Boolean()),
    focused: Type.Optional(Type.Boolean()),
    scrollable: Type.Optional(Type.Boolean()),
  },
  { $id: "NodeState", additionalProperties: false },
);
export type NodeState = Static<typeof NodeStateSchema>;

export const NodeVisibilityHiddenSchema = Type.Object(
  {
    kind: Type.Literal("hidden"),
  },
  { $id: "NodeVisibilityHidden", additionalProperties: false },
);

export const NodeVisibilityOffscreenSchema = Type.Object(
  {
    kind: Type.Literal("offscreen"),
    direction: Type.Optional(OffscreenDirectionSchema),
  },
  { $id: "NodeVisibilityOffscreen", additionalProperties: false },
);

export const NodeVisibilityBlockedSchema = Type.Object(
  {
    kind: Type.Literal("blocked"),
    byId: Type.Integer(),
    byName: Type.String(),
    inferred: Type.Optional(Type.Boolean()),
  },
  { $id: "NodeVisibilityBlocked", additionalProperties: false },
);

export const NodeVisibilitySchema = Type.Union(
  [NodeVisibilityHiddenSchema, NodeVisibilityOffscreenSchema, NodeVisibilityBlockedSchema],
  { $id: "NodeVisibility" },
);
export type NodeVisibility = Static<typeof NodeVisibilitySchema>;

export const OcclusionSchema = Type.Object({
  coverage: Type.Union([Type.Literal("partial"), Type.Literal("full")]),
  tested: RectSchema,
  remaining: Type.Array(RectSchema),
  blockers: Type.Array(
    Type.Object({
      byId: Type.Integer(),
      byName: Type.String(),
      source: Type.Union([Type.Literal("windowHitTest"), Type.Literal("swiftuiStack")]),
      inferred: Type.Boolean(),
    }),
    { minItems: 1 },
  ),
});
export type Occlusion = Static<typeof OcclusionSchema>;

export interface RawNode {
  id: number;
  className: string;
  simpleName: string;
  role?: string;
  text?: string;
  label?: string;
  hint?: string;
  value?: string;
  /** Developer-assigned stable id: Android resource entry name / Compose testTag / iOS accessibilityIdentifier. */
  testId?: string;
  bounds: Rect;
  state: NodeState;
  visibility?: NodeVisibility;
  actions: NodeActionKind[];
  origin: string;
  source?: string;
  ext?: Record<string, JsonValue> & { occlusion?: Occlusion };
  children?: RawNode[];
}

export const RawNodeSchema: TSchema = Type.Recursive(
  (Self) =>
    Type.Object(
      {
        id: Type.Integer(),
        className: Type.String(),
        simpleName: Type.String(),
        role: Type.Optional(Type.String()),
        text: Type.Optional(Type.String()),
        label: Type.Optional(Type.String()),
        hint: Type.Optional(Type.String()),
        value: Type.Optional(Type.String()),
        testId: Type.Optional(Type.String()),
        bounds: RectSchema,
        state: NodeStateSchema,
        visibility: Type.Optional(NodeVisibilitySchema),
        actions: Type.Array(NodeActionKindSchema),
        origin: Type.String(),
        source: Type.Optional(Type.String()),
        ext: Type.Optional(JsonObjectSchema),
        children: Type.Optional(Type.Array(Self)),
      },
      { additionalProperties: false },
    ),
  { $id: "RawNode" },
);

export interface PageNode {
  id: number;
  className: string;
  simpleName: string;
  /** Snapshot-local id of the root View owned by this page (e.g. DecorView / Fragment.view / VC.view). */
  rootId?: number;
  children?: PageNode[];
}

export const PageNodeSchema: TSchema = Type.Recursive(
  (Self) =>
    Type.Object(
      {
        id: Type.Integer(),
        className: Type.String(),
        simpleName: Type.String(),
        rootId: Type.Optional(Type.Integer()),
        children: Type.Optional(Type.Array(Self)),
      },
      { additionalProperties: false },
    ),
  { $id: "PageNode" },
);

export const UiGetTreeParamsSchema = Type.Object(
  {
    includeHidden: Type.Optional(Type.Boolean()),
    includeWindowFocus: Type.Optional(Type.Boolean()),
  },
  { $id: "UiGetTreeParams", additionalProperties: false },
);
export type UiGetTreeParams = Static<typeof UiGetTreeParamsSchema>;

export const UiGetTreeResultSchema = Type.Object(
  {
    screen: ScreenInfoSchema,
    maxLocalId: Type.Optional(Type.Integer({ minimum: 0 })),
    roots: Type.Array(RawNodeSchema),
    pages: Type.Optional(Type.Array(PageNodeSchema)),
    truncated: Type.Optional(Type.Boolean()),
  },
  { $id: "UiGetTreeResult", additionalProperties: false },
);
export type UiGetTreeResult = {
  screen: Static<typeof ScreenInfoSchema>;
  roots: RawNode[];
  maxLocalId?: number;
  pages?: PageNode[];
  truncated?: boolean;
};
