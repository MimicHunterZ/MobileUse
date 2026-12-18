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

export interface ForwardHandle {
  deviceId: string;
  socketName: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

export interface DeviceWatch {
  close(): void;
}
