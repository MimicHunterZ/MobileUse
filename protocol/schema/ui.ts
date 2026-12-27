import { type Static, type TSchema, Type } from "@sinclair/typebox";
import {
  JsonObjectSchema,
  type JsonValue,
  type Rect,
  RectSchema,
  ScreenInfoSchema,
} from "./common.ts";
import { strictObject } from "./objects.ts";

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

export const LongClickActionParamsSchema = strictObject("LongClickActionParams", {
  minimumDurationMs: Type.Optional(Type.Number({ minimum: 0 })),
});
export type LongClickActionParams = Static<typeof LongClickActionParamsSchema>;

export const DragActionParamsSchema = strictObject("DragActionParams", {
  axis: Type.Optional(DragAxisSchema),
  minimumDistance: Type.Optional(Type.Number({ minimum: 0 })),
});
export type DragActionParams = Static<typeof DragActionParamsSchema>;

export const LongPressDragActionParamsSchema = strictObject("LongPressDragActionParams", {
  minimumDurationMs: Type.Optional(Type.Number({ minimum: 0 })),
  minimumDistance: Type.Optional(Type.Number({ minimum: 0 })),
});
export type LongPressDragActionParams = Static<typeof LongPressDragActionParamsSchema>;

export const SwipeActionParamsSchema = strictObject("SwipeActionParams", {
  direction: Type.Optional(SwipeDirectionSchema),
});
export type SwipeActionParams = Static<typeof SwipeActionParamsSchema>;

export const ActionParamsSchema = strictObject("ActionParams", {
  longClick: Type.Optional(LongClickActionParamsSchema),
  drag: Type.Optional(DragActionParamsSchema),
  longPressDrag: Type.Optional(LongPressDragActionParamsSchema),
  swipe: Type.Optional(SwipeActionParamsSchema),
});
export type ActionParams = Static<typeof ActionParamsSchema>;

export const NodeStateSchema = strictObject("NodeState", {
  enabled: Type.Boolean(),
  checked: Type.Optional(Type.Boolean()),
  selected: Type.Optional(Type.Boolean()),
  focused: Type.Optional(Type.Boolean()),
  scrollable: Type.Optional(Type.Boolean()),
});
export type NodeState = Static<typeof NodeStateSchema>;

export const NodeVisibilityHiddenSchema = strictObject("NodeVisibilityHidden", {
  kind: Type.Literal("hidden"),
});

export const NodeVisibilityOffscreenSchema = strictObject("NodeVisibilityOffscreen", {
  kind: Type.Literal("offscreen"),
  direction: Type.Optional(OffscreenDirectionSchema),
});

export const NodeVisibilityBlockedSchema = strictObject("NodeVisibilityBlocked", {
  kind: Type.Literal("blocked"),
  byId: Type.Integer(),
  byName: Type.String(),
  inferred: Type.Optional(Type.Boolean()),
});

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

export const GestureTreeSchema = Type.Recursive(
  (Self) =>
    Type.Union([
      Type.Object({ kind: Type.Literal("tap"), count: Type.Integer() }, { $id: "GestureTap" }),
      Type.Object(
        { kind: Type.Literal("longPress"), seconds: Type.Number(), maximumDistance: Type.Number() },
        { $id: "GestureLongPress" },
      ),
      Type.Object(
        { kind: Type.Literal("drag"), minimumDistance: Type.Number() },
        { $id: "GestureDrag" },
      ),
      Type.Object(
        { kind: Type.Literal("exclusive"), children: Type.Tuple([Self, Self]) },
        { $id: "GestureExclusive" },
      ),
      Type.Object(
        { kind: Type.Literal("sequence"), children: Type.Tuple([Self, Self]) },
        { $id: "GestureSequence" },
      ),
      Type.Object(
        { kind: Type.Literal("simultaneous"), children: Type.Tuple([Self, Self]) },
        { $id: "GestureSimultaneous" },
      ),
      Type.Object(
        { kind: Type.Literal("pinch"), minimumScaleDelta: Type.Number() },
        { $id: "GesturePinch" },
      ),
      Type.Object(
        { kind: Type.Literal("rotate"), minimumAngleDelta: Type.Number() },
        { $id: "GestureRotate" },
      ),
      Type.Object(
        { kind: Type.Literal("physicalButtonPress") },
        { $id: "GesturePhysicalButtonPress" },
      ),
      Type.Object({ kind: Type.Literal("unknown") }, { $id: "GestureUnknown" }),
    ]),
  { $id: "GestureTree" },
);
export type GestureTree = Static<typeof GestureTreeSchema>;

export const GesturePrioritySchema = Type.Union(
  [
    Type.Literal("default"),
    Type.Literal("high"),
    Type.Literal("simultaneous"),
    Type.Literal("unknown"),
  ],
  { $id: "GesturePriority" },
);
export const GestureBindingSchema = Type.Object(
  {
    priority: GesturePrioritySchema,
    mask: Type.Optional(Type.Integer({ format: "int64" })),
    tree: GestureTreeSchema,
  },
  { $id: "GestureBinding" },
);
export type GestureBinding = Static<typeof GestureBindingSchema>;

export const OcclusionCoverageSchema = Type.Union(
  [Type.Literal("partial"), Type.Literal("full"), Type.Literal("path")],
  { $id: "OcclusionCoverage" },
);
export const OcclusionSourceSchema = Type.Union(
  [Type.Literal("windowHitTest"), Type.Literal("swiftuiStack")],
  { $id: "OcclusionSource" },
);
export const OcclusionBlockerSchema = Type.Object(
  {
    byId: Type.Integer(),
    byName: Type.String(),
    cells: Type.Optional(Type.Array(RectSchema, { minItems: 1 })),
    source: OcclusionSourceSchema,
    inferred: Type.Boolean(),
  },
  { $id: "OcclusionBlocker" },
);
export const OcclusionSchema = Type.Object(
  {
    coverage: OcclusionCoverageSchema,
    tested: RectSchema,
    remaining: Type.Array(RectSchema),
    blockers: Type.Array(OcclusionBlockerSchema, { minItems: 1 }),
  },
  { $id: "OcclusionEvidence" },
);
export type Occlusion = Static<typeof OcclusionSchema>;

export const TouchGeometrySchema = strictObject("TouchGeometry", {
  clip: Type.Optional(RectSchema),
  blockerIds: Type.Optional(Type.Array(Type.Integer())),
  clipsChildren: Type.Optional(Type.Boolean()),
});
export type TouchGeometry = Static<typeof TouchGeometrySchema>;

export const TouchWindowSchema = strictObject("TouchWindow", {
  displayId: Type.Integer(),
  touchable: Type.Boolean(),
});
export type TouchWindow = Static<typeof TouchWindowSchema>;

export const IosNodeInfoSchema = Type.Object(
  {
    windowLevel: Type.Optional(Type.Number()),
    sceneId: Type.Optional(Type.String()),
    geometry: Type.Optional(Type.String()),
    enabledSource: Type.Optional(Type.String()),
    actionSource: Type.Optional(Type.String()),
    textSource: Type.Optional(Type.String()),
    mountCandidates: Type.Optional(Type.Integer()),
    mountSource: Type.Optional(Type.String()),
    stackIndex: Type.Optional(Type.Integer()),
    zIndex: Type.Optional(Type.Number()),
    paintOrder: Type.Optional(Type.String()),
    allowsHitTesting: Type.Optional(Type.Boolean()),
    placeholder: Type.Optional(Type.Boolean()),
  },
  { $id: "IosNodeInfo", additionalProperties: false, readOnly: false },
);

export const FlutterNodeInfoSchema = Type.Object(
  {
    local: Type.Optional(Type.Boolean()),
    platformViewId: Type.Optional(Type.Integer({ format: "int64" })),
    noBox: Type.Optional(Type.Boolean()),
    clipRect: Type.Optional(RectSchema),
  },
  { $id: "FlutterNodeInfo", additionalProperties: false, readOnly: false },
);

export const NodeMetadataSchema = Type.Object({
  ios: Type.Optional(IosNodeInfoSchema),
  flutter: Type.Optional(FlutterNodeInfoSchema),
  touch: Type.Optional(TouchGeometrySchema),
  window: Type.Optional(TouchWindowSchema),
  occlusion: Type.Optional(OcclusionSchema),
  hitPath: Type.Optional(HitPathSchema),
  gesture: Type.Optional(GestureBindingSchema),
  actionParams: Type.Optional(ActionParamsSchema),
});

export type RawNode = Static<typeof NodeMetadataSchema> & {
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
  ext?: Record<string, JsonValue>;
  children?: RawNode[];
};

const nodeFields = {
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
};

export const RawNodeSchema: TSchema = Type.Recursive(
  (Self) =>
    Type.Object(
      {
        ...nodeFields,
        source: Type.Optional(Type.String()),
        ...NodeMetadataSchema.properties,
        ext: Type.Optional(JsonObjectSchema),
        children: Type.Optional(Type.Array(Self)),
      },
      { additionalProperties: false },
    ),
  { $id: "RawNode", readOnly: false },
);

export type PageNode = {
  id: number;
  className: string;
  simpleName: string;
  /** Session id of the root View owned by this page (e.g. DecorView / Fragment.view / VC.view). */
  rootId?: number;
  isContainer?: boolean;
  isPresented?: boolean;
  children?: PageNode[];
};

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

export const UiGetTreeParamsSchema = strictObject("UiGetTreeParams", {
  includeHidden: Type.Optional(Type.Boolean()),
  afterInput: Type.Optional(Type.Boolean()),
  targetIds: Type.Optional(
    Type.Array(Type.Integer({ minimum: 1, maximum: 0x7fffffff }), { minItems: 1 }),
  ),
});
export type UiGetTreeParams = Static<typeof UiGetTreeParamsSchema>;

export const UiGetTreeResultSchema = strictObject("UiGetTreeResult", {
  screen: ScreenInfoSchema,
  maxLocalId: Type.Optional(Type.Integer({ minimum: 0, maximum: 0x7fffffff })),
  roots: Type.Array(RawNodeSchema),
  pages: Type.Optional(Type.Array(PageNodeSchema)),
  truncated: Type.Optional(Type.Boolean()),
});
export type UiGetTreeResult = {
  screen: Static<typeof ScreenInfoSchema>;
  roots: RawNode[];
  maxLocalId?: number;
  pages?: PageNode[];
  truncated?: boolean;
};

const name = Type.String({ minLength: 1 });
const line = Type.Integer({ minimum: 1 });

export const UiLocateParamsSchema = strictObject("UiLocateParams", {
  localId: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
});
export type UiLocateParams = Static<typeof UiLocateParamsSchema>;

export const ComposeCallSiteSchema = strictObject("ComposeCallSite", {
  file: name,
  packageHash: Type.Integer(),
  line,
  offset: Type.Integer({ minimum: 0 }),
  length: Type.Integer({ minimum: 0 }),
  call: Type.String({ pattern: "\\S" }),
});
export const XmlSourceOriginSchema = Type.Union([Type.Literal("project"), Type.Literal("aar")], {
  $id: "XmlSourceOrigin",
});
const iosPath = (suffix: string) =>
  Type.String({
    pattern: `^(?:(?!\\.{1,2}/)[^/\\\\\\x00-\\x1f]+/)*[^/\\\\\\x00-\\x1f]+\\.${suffix}$`,
  });

export const SwiftUICallSiteSchema = strictObject("SwiftUICallSite", {
  file: iosPath("swift"),
  line,
  column: line,
  call: name,
});

const flutterSite = { line, column: line, call: name, local: Type.Boolean() };
export const FlutterCallSiteSchema = strictObject("FlutterCallSite", {
  file: name,
  ...flutterSite,
  depth: Type.Integer({ minimum: 0 }),
});

// Engine-local channel data, consumed before the SDK publishes the tree.
export const FlutterElementTableSchema = strictObject("FlutterElementTable", {
  isolateId: name,
  viewId: Type.Integer({ minimum: 0 }),
  byNode: Type.Array(Type.Integer({ minimum: 1 })),
  retained: Type.Array(Type.Integer({ minimum: 1 })),
});
export const FlutterSourceSiteSchema = strictObject("FlutterSourceSite", {
  fileIndex: Type.Integer({ minimum: 0 }),
  ...flutterSite,
});
export const FlutterSourceTableSchema = strictObject("FlutterSourceTable", {
  files: Type.Array(name),
  sites: Type.Array(FlutterSourceSiteSchema),
  byNode: Type.Array(Type.Integer({ minimum: 0 })),
});

export const FlutterChannel = {
  channel: "io.github.mimichunterz.mobileuse/tree",
  snapshot: "snapshot",
  ready: "ready",
  evalResolve: "evalResolve",
  evalRelease: "evalRelease",
  evalClose: "evalClose",
  iosArguments: { unit: "pt", flat: true },
} as const;

export const FlutterSnapshotNodeSchema = Type.Recursive(
  (Self) =>
    Type.Object({
      ...nodeFields,
      flutter: FlutterNodeInfoSchema,
      touch: NodeMetadataSchema.properties.touch,
      parentId: Type.Optional(Type.Integer()),
      children: Type.Optional(Type.Array(Self)),
    }),
  { $id: "FlutterSnapshotNode", additionalProperties: false },
);
export const FlutterSnapshotSchema = Type.Object(
  {
    nodes: Type.Array(FlutterSnapshotNodeSchema),
    elements: FlutterElementTableSchema,
    sources: FlutterSourceTableSchema,
  },
  { $id: "FlutterSnapshot" },
);

export const sharedLocationSchemas = [
  strictObject("ComposeLocation", {
    kind: Type.Literal("compose"),
    resolution: Type.Literal("live"),
    calls: Type.Array(ComposeCallSiteSchema, { minItems: 1 }),
  }),
  strictObject("XmlLocation", {
    kind: Type.Literal("xml"),
    resolution: Type.Literal("live"),
    resource: name,
    apkPath: Type.Optional(name),
    candidateLine: Type.Optional(line),
  }),
  strictObject("XmlSourceLocation", {
    kind: Type.Literal("xmlSource"),
    resolution: Type.Literal("live"),
    resource: name,
    origin: XmlSourceOriginSchema,
    owner: name,
    sourcePath: Type.String({
      maxLength: 2048,
      pattern:
        "^(?:(?!\\.{1,2}/)[^/\\\\:\\x00-\\x1f\\x7f-\\x9f]+/)*layout(?:-[a-zA-Z0-9+_-]+)?/[a-z][a-z0-9_]*\\.xml$",
    }),
    line,
  }),
  strictObject("SwiftUILocation", {
    kind: Type.Literal("swiftUI"),
    resolution: Type.Literal("snapshot"),
    calls: Type.Array(SwiftUICallSiteSchema, { minItems: 1 }),
  }),
  strictObject("FlutterLocation", {
    kind: Type.Literal("flutter"),
    resolution: Type.Literal("snapshot"),
    calls: Type.Array(FlutterCallSiteSchema, { minItems: 1 }),
  }),
  strictObject("InterfaceBuilderLocation", {
    kind: Type.Literal("interfaceBuilder"),
    resolution: Type.Literal("live"),
    sourcePath: iosPath("(?:storyboard|xib)"),
    line,
    objectId: name,
  }),
  strictObject("LocationUnavailable", { kind: Type.Literal("unavailable"), reason: name }),
] as const;

export const UiLocateResultSchema = Type.Union(
  [
    ...sharedLocationSchemas,
    strictObject("UIKitCreationStack", {
      kind: Type.Literal("uiKitStack"),
      resolution: Type.Literal("live"),
      addresses: Type.Array(Type.String({ pattern: "^0x[0-9a-f]{1,16}$" }), { minItems: 1 }),
    }),
  ],
  { $id: "UiLocateResult" },
);
export type UiLocateResult = Static<typeof UiLocateResultSchema>;
