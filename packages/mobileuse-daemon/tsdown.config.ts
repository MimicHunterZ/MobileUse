import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    client: "src/client.ts",
    "daemon-bin": "src/daemon-bin.ts",
    "adb-watch": "src/discovery/adb-watch.ts",
  },
  format: ["esm"],
  dts: true,
  clean: true,
  onSuccess:
    process.platform === "darwin"
      ? [
          "bash native/build-touch.sh",
          "xcrun --sdk macosx clang -mmacosx-version-min=15.6 -fobjc-arc -Wall -Wextra -Werror -framework Foundation native/indigo.m native/indigo-gesture.m native/dtuhid.m -o dist/mobileuse-indigo",
          "xcrun --sdk macosx clang -mmacosx-version-min=15.6 -Wall -Wextra -Werror native/console.c -o dist/mobileuse-console",
          "xcrun --sdk iphonesimulator clang -target arm64-apple-ios15.0-simulator -fobjc-arc -Wall -Wextra -Werror -framework Foundation -framework IOKit native/hid-counter.m -o dist/mobileuse-hid-counter",
          "xcrun --sdk iphonesimulator clang -target arm64-apple-ios15.0-simulator -Wall -Wextra -Werror native/orientation.c -o dist/mobileuse-orientation",
        ].join(" && ")
      : "bash native/build-touch.sh",
});
