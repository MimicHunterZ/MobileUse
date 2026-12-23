interface DeviceInfo {
  id: string;
  model: string;
  osVersion: string;
  state: "online" | "offline" | "unauthorized";
}

export interface AndroidDevice extends DeviceInfo {
  platform: "android";
  transportId: string;
}

export interface IosDevice extends DeviceInfo {
  platform: "ios";
  transportId?: never;
}

export type DiscoveredDevice = AndroidDevice | IosDevice;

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
