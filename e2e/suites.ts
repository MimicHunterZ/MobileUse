import assert from "node:assert/strict";
import type { Demo, Platform } from "./shared/scenarios.ts";

// Imported by Select checks before pnpm install. Keep this free of device and workspace imports.
interface Suite {
  scope: "daily" | "full" | "explicit";
  devices: "none" | "single" | "optionalPair" | "pair" | "pairAndAndroid";
  platform?: Platform;
}

const daily = { scope: "daily", devices: "single" } as const;
const full = { scope: "full", devices: "single" } as const;

export const suites = {
  android: {
    catalog: daily,
    eval: daily,
    forwards: daily,
    input: daily,
    locate: daily,
    // locate currently registers the same APK assertions.
    "locate-apk": { scope: "explicit", devices: "none" },
    logs: daily,
    run: daily,
    "run-snapshot": daily,
    snapshot: daily,
    touch: daily,
  },
  ios: {
    catalog: daily,
    controls: daily,
    eval: daily,
    geometry: full,
    isolation: { scope: "full", devices: "pairAndAndroid" },
    layout: daily,
    lifecycle: full,
    locate: full,
    logs: daily,
    mixed: daily,
    multi: { scope: "full", devices: "pair" },
    occlusion: full,
    package: { scope: "full", devices: "optionalPair" },
    pages: full,
    session: daily,
    startup: full,
    "swiftui-tap": daily,
    swipe: full,
  },
  flutter: {
    catalog: daily,
    eval: daily,
    input: daily,
    locate: daily,
    logs: daily,
    release: { scope: "full", devices: "none", platform: "android" },
    "run-input": daily,
  },
} as const satisfies Record<Demo, Record<string, Suite>>;

export type SuiteId = { [A in Demo]: `${A}/${keyof (typeof suites)[A] & string}` }[Demo];

export function availableSuites(app: Demo, platform: Platform) {
  assert(app === "flutter" || app === platform, "Invalid native host");
  const entries: [string, Suite][] = Object.entries(suites[app]);
  return new Map(entries.filter(([, spec]) => !spec.platform || spec.platform === platform));
}

export function suitePlan(app: Demo, platform: Platform, requested?: string[], full = false) {
  const available = availableSuites(app, platform);
  const selected =
    requested ??
    [...available.keys()].filter((name) => {
      const scope = available.get(name)?.scope;
      return scope === "daily" || (full && scope === "full");
    });
  assert(
    selected.length && selected.every((name) => available.has(name)),
    `Available suites: ${[...available.keys()].join(", ")}`,
  );
  assert.equal(new Set(selected).size, selected.length, "Duplicate suite");
  const devices = new Set(selected.map((name) => available.get(name)?.devices));
  const isolation = devices.has("pairAndAndroid");
  const requiresPair = isolation || devices.has("pair");
  return {
    app,
    platform,
    selected,
    offline: devices.size === 1 && devices.has("none"),
    isolation,
    requiresPair,
    acceptsPair: requiresPair || devices.has("optionalPair"),
  };
}
