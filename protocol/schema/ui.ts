import { type Static, type TSchema, Type } from "@sinclair/typebox";
import {
  JsonObjectSchema,
  type JsonValue,
  PointSchema,
  type Rect,
  RectSchema,
  ScreenInfoSchema,
} from "./common.ts";

export const NodeActionKindValues = [
  "click",
  "doubleClick",
  "longClick",
  "drag",
  "longPressDrag",
  "swipe",
  "pinch",
  "rotate",
  "scroll",
  "setText",
  "setProgress",
  "expand",
  "collapse",
  "dismiss",
] as const;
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

export const SwipeDirectionValues = ["up", "down", "left", "right"] as const;
export const SwipeDirectionSchema = Type.Union(
  SwipeDirectionValues.map((value) => Type.Literal(value)),
  { $id: "SwipeDirection" },
);
export type SwipeDirection = (typeof SwipeDirectionValues)[number];

export const DragAxisValues = ["horizontal", "vertical"] as const;
export const DragAxisSchema = Type.Union(
  DragAxisValues.map((value) => Type.Literal(value)),
  { $id: "DragAxis" },
);
export type DragAxis = (typeof DragAxisValues)[number];

export const LongClickActionParamsSchema = Type.Object(
  {
    minimumDurationMs: Type.Optional(Type.Number({ minimum: 0 })),
  },
  { $id: "LongClickActionParams", additionalProperties: false },
);
export type LongClickActionParams = Static<typeof LongClickActionParamsSchema>;

export const DragActionParamsSchema = Type.Object(
  {
    axis: Type.Optional(DragAxisSchema),
    minimumDistance: Type.Optional(Type.Number({ minimum: 0 })),
  },
  { $id: "DragActionParams", additionalProperties: false },
);
export type DragActionParams = Static<typeof DragActionParamsSchema>;

export const LongPressDragActionParamsSchema = Type.Object(
  {
    minimumDurationMs: Type.Optional(Type.Number({ minimum: 0 })),
    minimumDistance: Type.Optional(Type.Number({ minimum: 0 })),
  },
  { $id: "LongPressDragActionParams", additionalProperties: false },
);
export type LongPressDragActionParams = Static<typeof LongPressDragActionParamsSchema>;

export const SwipeActionParamsSchema = Type.Object(
  {
    direction: Type.Optional(SwipeDirectionSchema),
  },
  { $id: "SwipeActionParams", additionalProperties: false },
);
export type SwipeActionParams = Static<typeof SwipeActionParamsSchema>;

export const ActionParamsSchema = Type.Object(
  {
    longClick: Type.Optional(LongClickActionParamsSchema),
    drag: Type.Optional(DragActionParamsSchema),
    longPressDrag: Type.Optional(LongPressDragActionParamsSchema),
    swipe: Type.Optional(SwipeActionParamsSchema),
  },
  { $id: "ActionParams", additionalProperties: false },
);
export type ActionParams = Static<typeof ActionParamsSchema>;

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

const pathElement = <Verb extends string>(verb: Verb, size: number) =>
  Type.Object(
    {
      verb: Type.Literal(verb),
      coords: Type.Array(Type.Number(), { minItems: size, maxItems: size }),
    },
    { $id: `HitPath${verb}` },
  );

export const HitPathElementSchema = Type.Union(
  [
    pathElement("M", 2),
    pathElement("L", 2),
    pathElement("Q", 4),
    pathElement("C", 6),
    pathElement("Z", 0),
  ],
  { $id: "HitPathElement" },
);

export const HitPathSchema = Type.Object(
  {
    clip: RectSchema,
    evenOdd: Type.Boolean(),
    elements: Type.Array(HitPathElementSchema),
  },
  { $id: "HitPath" },
);
export type HitPath = Static<typeof HitPathSchema>;

const GestureTreeSchema = Type.Recursive(
  (Self) =>
    Type.Union([
      Type.Object({ kind: Type.Literal("tap"), count: Type.Integer() }),
      Type.Object({
        kind: Type.Literal("longPress"),
        seconds: Type.Number(),
        maximumDistance: Type.Number(),
      }),
      Type.Object({ kind: Type.Literal("drag"), minimumDistance: Type.Number() }),
      Type.Object({
        kind: Type.Union([
          Type.Literal("exclusive"),
          Type.Literal("sequence"),
          Type.Literal("simultaneous"),
        ]),
        children: Type.Tuple([Self, Self]),
      }),
      Type.Object({ kind: Type.Literal("pinch"), minimumScaleDelta: Type.Number() }),
      Type.Object({ kind: Type.Literal("rotate"), minimumAngleDelta: Type.Number() }),
      Type.Object({ kind: Type.Literal("physicalButtonPress") }),
      Type.Object({ kind: Type.Literal("unknown") }),
    ]),
  { $id: "GestureTree" },
);
export type GestureTree = Static<typeof GestureTreeSchema>;

export const GestureBindingSchema = Type.Object({
  priority: Type.Union([
    Type.Literal("default"),
    Type.Literal("high"),
    Type.Literal("simultaneous"),
    Type.Literal("unknown"),
  ]),
  mask: Type.Optional(Type.Integer()),
  tree: GestureTreeSchema,
});
export type GestureBinding = Static<typeof GestureBindingSchema>;

export const OcclusionSchema = Type.Object({
  coverage: Type.Union([Type.Literal("partial"), Type.Literal("full"), Type.Literal("path")]),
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

export const TouchGeometrySchema = Type.Object(
  {
    clip: Type.Optional(RectSchema),
    blockerIds: Type.Optional(Type.Array(Type.Integer())),
    clipsChildren: Type.Optional(Type.Boolean()),
    windowDisplayId: Type.Optional(Type.Integer()),
    windowTouchable: Type.Optional(Type.Boolean()),
    windowModal: Type.Optional(Type.Boolean()),
  },
  { $id: "TouchGeometry", additionalProperties: false },
);
export type TouchGeometry = Static<typeof TouchGeometrySchema>;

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
  ext?: Record<string, JsonValue> & {
    touch?: TouchGeometry;
    occlusion?: Occlusion;
    hitPath?: HitPath;
    gesture?: GestureBinding;
    actionParams?: ActionParams;
  };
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
  isContainer?: boolean;
  isPresented?: boolean;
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
        isContainer: Type.Optional(Type.Boolean()),
        isPresented: Type.Optional(Type.Boolean()),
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

const captureId = Type.String({ minLength: 1 });
const localId = Type.Integer({ minimum: 1, maximum: 2147483647 });

export const UiPrepareTapParamsSchema = Type.Object(
  { captureId, localId, rootId: localId, imeRegions: Type.Optional(Type.Array(RectSchema)) },
  { $id: "UiPrepareTapParams", additionalProperties: false },
);
export type UiPrepareTapParams = Static<typeof UiPrepareTapParamsSchema>;

export const UiPrepareTapResultSchema = Type.Object(
  { captureId, localId, screen: ScreenInfoSchema, point: PointSchema },
  { $id: "UiPrepareTapResult", additionalProperties: false },
);
export type UiPrepareTapResult = Static<typeof UiPrepareTapResultSchema>;
