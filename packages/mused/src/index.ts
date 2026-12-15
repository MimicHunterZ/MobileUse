import { PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { MUSED_VERSION } from "./server.ts";

export {
  AdbBackend,
  type DeviceDiscoveryBackend,
  type DeviceWatch,
  type DiscoveredDevice,
  type DiscoveredSocket,
  type ForwardHandle,
  parseDeviceLines,
  TrackDevicesParser,
} from "./adb-backend.ts";
export { AppLink, type AppLinkOptions } from "./app-link.ts";
export { formatRemainingDuration, parseDurationMs } from "./duration.ts";
export { findNodes } from "./find.ts";
export {
  DEFAULT_LOCK_TTL_MS,
  type DeviceLockRecord,
  type DeviceLockView,
  LockManager,
} from "./lock-manager.ts";
export { ensureMuseHome, type MusePaths, resolveMusePaths } from "./paths.ts";
export { RefSpace } from "./ref-space.ts";
export { type AppSummaryView, type ConnectedApp, Registry } from "./registry.ts";
export { MUSED_VERSION, MusedServer, type MusedServerOptions } from "./server.ts";
export { SimctlBackend } from "./simctl-backend.ts";
export {
  buildDisplayTree,
  type DisplayNode,
  type JsonTreeNode,
  serializeTreeJson,
  serializeTreeText,
  serializeTreeYaml,
  type TreeSnapshot,
  truncateText,
} from "./tree-service.ts";

export function getDaemonMetadata(): { version: string; protocol: number } {
  return {
    version: MUSED_VERSION,
    protocol: PROTOCOL_VERSION,
  };
}
