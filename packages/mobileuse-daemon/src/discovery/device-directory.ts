import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DeviceDiscoveryBackend } from "./adb-backend.ts";
import type { AndroidDevice, DeviceWatch, DiscoveredDevice, IosDevice } from "./device.ts";
import { SharedTasks } from "./shared-task.ts";
import type { SimctlBackend } from "./simctl-backend.ts";

export const INITIAL_DEVICES_TIMEOUT_MS = 3000;

export class DeviceDirectory {
  private readonly devices = new Map<string, DiscoveredDevice>();
  private readonly onPublished: () => void;

  constructor(onPublished: () => void) {
    this.onPublished = onPublished;
  }

  public updateDevices(list: readonly DiscoveredDevice[]): void {
    const nextIds = new Set(list.map((d) => d.id));
    for (const existingId of this.devices.keys()) {
      if (!nextIds.has(existingId)) {
        this.devices.delete(existingId);
      }
    }
    for (const dev of list) {
      this.devices.set(dev.id, dev);
    }
    this.onPublished();
  }

  public listDevices(): DiscoveredDevice[] {
    return [...this.devices.values()];
  }

  public getDevice(deviceId: string): DiscoveredDevice | undefined {
    return this.devices.get(deviceId);
  }

  public resolveSingleDevice(explicitDeviceId?: string): DiscoveredDevice {
    if (explicitDeviceId) {
      const found = this.devices.get(explicitDeviceId);
      if (!found) {
        throw new RpcProtocolError("NOT_FOUND", `Device "${explicitDeviceId}" not found`, {
          kind: "device",
          deviceId: explicitDeviceId,
        });
      }
      return found;
    }

    const online = [...this.devices.values()].filter((d) => d.state === "online");
    if (online.length > 1) {
      throw new RpcProtocolError("AMBIGUOUS", "Multiple devices connected; specify -d/--device", {
        devices: online.map((d) => d.id),
      });
    }
    const single = online[0];
    if (!single) {
      throw new RpcProtocolError("NOT_FOUND", "No online devices connected", {
        kind: "device",
      });
    }
    return single;
  }
}

export class DeviceDiscovery {
  private readonly directory: DeviceDirectory;
  public readonly backend: DeviceDiscoveryBackend;
  public readonly simulators: SimctlBackend | undefined;
  private readonly inflight = new SharedTasks<void, void>();
  private watch: DeviceWatch | undefined;
  private android: AndroidDevice[] = [];
  private booted: IosDevice[] = [];
  private stopped = false;

  constructor(
    directory: DeviceDirectory,
    backend: DeviceDiscoveryBackend,
    simulators: SimctlBackend | undefined,
  ) {
    this.directory = directory;
    this.backend = backend;
    this.simulators = simulators;
  }

  public async start(timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.watch = this.backend.watchDevices((devices) => {
        if (this.stopped) return;
        this.android = devices;
        this.directory.updateDevices([...devices, ...this.booted]);
        clearTimeout(timer);
        resolve();
      });
    });
  }

  public async refreshDevices(deviceId: string | undefined, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const source = this.simulators;
    if (
      this.stopped ||
      !source ||
      (deviceId && this.directory.getDevice(deviceId)?.platform === "android")
    )
      return;
    await this.inflight.run(undefined, signal, async (active) => {
      const devices = await source.listDevices(active);
      // An abandoned refresh must not evict input clients or overwrite a newer publication.
      active.throwIfAborted();
      source.input.retainDevices(devices);
      this.booted = devices;
      this.directory.updateDevices([...this.android, ...devices]);
    });
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.watch?.close();
    this.watch = undefined;
    await Promise.all([
      this.inflight.stop(),
      this.backend.input?.close?.(),
      this.simulators?.input.close(),
      this.simulators?.stop(),
    ]);
  }

  public get watchedDevices(): readonly AndroidDevice[] {
    return this.android;
  }

  public get hasSimulators(): boolean {
    return this.booted.length > 0;
  }
}
