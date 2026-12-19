import type { Platform } from "@mimichunterz/mobileuse-protocol";

export interface DiscoveredDevice {
  id: string;
  platform: Platform;
  transportId?: string;
  model: string;
  osVersion: string;
  state: "online" | "offline" | "unauthorized";
}

export interface DiscoveredSocket {
  deviceId: string;
  socketName: string;
  pid: number;
}

export type ForwardHandle = ({ path: string } | { host: string; port: number }) & {
  close(): Promise<void>;
};

export interface DeviceWatch {
  close(): void;
}
