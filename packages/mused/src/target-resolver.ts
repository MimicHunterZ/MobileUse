import type { HitPath, Rect, ScreenInfo } from "@mimichunterz/mobileuse-protocol";
import type { ConnectedApp } from "./registry.ts";

export interface TargetResolver {
  resolve(app: ConnectedApp, ref: number, signal: AbortSignal): Promise<ResolvedTarget>;
}

export interface ResolvedTarget {
  snapshotId: string;
  screen: Pick<ScreenInfo, "width" | "height" | "rotation">;
  geometry: TargetGeometry;
  isCurrent(): boolean;
}

export interface TouchShape {
  bounds: Rect;
  clip?: Rect;
  paths: HitPath[];
}

export interface TargetGeometry {
  shape: TouchShape;
  window: Rect;
  touchable: boolean;
  modal: boolean;
  windows: Rect[];
  avoid: TouchShape[];
}
