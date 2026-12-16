import type { HitPath, Rect, ScreenInfo } from "@mimichunterz/mobileuse-protocol";
import type { ConnectedApp } from "./registry.ts";

// TODO(#57): LiveResolver 复用 Android 实时几何校验，选点和发送仍由 mused 统一处理。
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
