export type RunningApps = ReadonlyMap<number, string>;

export function parseRunningApps(listing: string): RunningApps {
  const apps = new Map<number, string>();
  for (const line of listing.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+\S+\s+UIKitApplication:([^\s[]+)\[/.exec(line);
    if (match?.[2]) apps.set(Number(match[1]), match[2]);
  }
  return apps;
}
