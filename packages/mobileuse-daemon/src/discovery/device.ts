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

export function parseSocketPid(name: string): number | undefined {
  const digits = /^mobileuse_([1-9]\d{0,9})$/.exec(name)?.[1];
  if (!digits) return undefined;
  const pid = Number(digits);
  return pid <= 0x7fff_ffff ? pid : undefined;
}

export interface TcpEndpoint {
  readonly host: string;
  readonly port: number;
  readonly path?: never;
}

interface Forward {
  close(): Promise<void>;
}

export interface UnixForwardHandle extends Forward {
  readonly path: string;
  readonly host?: never;
  readonly port?: never;
}

export type TcpForwardHandle = TcpEndpoint & Forward;

export type ForwardHandle = UnixForwardHandle | TcpForwardHandle;

export interface DeviceWatch {
  close(): void;
}
