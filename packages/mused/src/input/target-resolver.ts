import type { HitPath, Rect, ScreenInfo } from "@mimichunterz/mobileuse-protocol";
import type { ConnectedApp } from "../session/registry.ts";

export interface TargetRefs {
  ref?: number;
  endRef?: number;
}

export interface TargetResolver {
  resolve(
    app: ConnectedApp,
    refs: TargetRefs,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<ResolvedTargets>;
}

export interface ResolvedTargets {
  screen: Pick<ScreenInfo, "width" | "height" | "rotation">;
  start?: TargetGeometry;
  end?: TargetGeometry;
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
  avoid: TouchShape[];
  remaining?: Rect[];
}
