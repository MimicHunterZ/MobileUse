<div align="center">

# MobileUse

**Runtime debugging for mobile apps, built for coding agents.**

Inspect the interface. Find the source. Evaluate live state. Verify the result.

[![CLI on npm](https://img.shields.io/badge/npm-v0.1.2-CB3837?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@mimichunterz/mobileuse)
![Android API 24+](https://img.shields.io/badge/Android-API%2024%2B-34A853?style=flat-square&logo=android&logoColor=white)
![iOS simulator](https://img.shields.io/badge/iOS-Simulator-27272A?style=flat-square&logo=apple&logoColor=white)
![Flutter 3.35+](https://img.shields.io/badge/Flutter-3.35%2B-027DFD?style=flat-square&logo=flutter&logoColor=white)
[![Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-64748B?style=flat-square)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

</div>

MobileUse gives coding agents access to the runtime of the mobile apps they develop. A debug SDK exposes the live component hierarchy and runtime objects; the `mobileuse` CLI and its agent skill provide a consistent interface across Android, iOS and Flutter.

Instead of guessing which component is on screen or repeatedly adding logs and rebuilding the app, an agent can inspect the running UI, trace its creation site, execute a language-native query, interact with it, and observe the result.

## ✨ Capabilities

| | Capability | What the agent can do |
| :---: | --- | --- |
| 🔍 | **UI Inspection** | Read the actual component hierarchy, find controls by text, class or ID, and inspect visibility, actions and geometry. |
| 📍 | **Source Location** | Trace a UI node back to a creation call, resource declaration or creation stack. |
| ⚡ | **Runtime Evaluation** | Execute Kotlin, Swift or Dart in the running debug app; inspect live objects and modify state. |
| 🎯 | **UI Interaction** | Target controls by reference or coordinates, send gestures and keys, edit text fields, and inspect UI changes. |
| 📋 | **[Device Logs](.agents/skills/mobileuse/references/logs.md)** | Read system history, follow new records, or capture output at launch without integrating the SDK. |
| ⌘ | **Code Mode** | Orchestrate multiple commands in TypeScript, query a frozen snapshot locally, and return selected data. |

The SDK supports Android View and Compose, UIKit and SwiftUI, and native–Flutter mixed hierarchies.

## 🚀 Getting started

### Install

Requires Node.js 24 or later.

```bash
npm install -g @mimichunterz/mobileuse@0.1.2
mobileuse skill install
mobileuse --version
```

The npm package contains the CLI, the daemon and the matching agent skill. The daemon starts on demand. No separate MCP server is needed.

### Connect your app

Copy this prompt to your coding agent in the target application's workspace:

```text
Set up MobileUse in this project.

With Node.js 24+ installed, install the CLI and its matching Skill:
  npm install -g @mimichunterz/mobileuse@0.1.2
  mobileuse skill install
  mobileuse --version

Inspect the existing framework and build configuration and follow the
matching integration guide:
Android: https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/android/README.md
iOS: https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/ios/README.md
Flutter: https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/flutter/README.md

Follow the project's conventions, preserve existing changes, and
integrate the matching SDK only into Debug builds.
Use existing test devices or simulators. Build and run the app, verify
that MobileUse reads its live UI, and confirm production-build isolation.
Release your device lock and report actual results and unverified items.
```

## 🖥️ Using MobileUse

### Inspect the live UI

For [Kotlin evaluation](sdk/android/README.md#kotlin-片段编译), check `mobileuse --version`. Starting with protocol 2, run `mobileuse setup android` before acquiring a device lock. Setup may download files from Maven Central and does not renew the lock.

Select the device and the connected app, then acquire a device lock.

```bash
mobileuse devices
mobileuse apps -d '<device-id>'

export MOBILEUSE_DEVICE='<device-id>'
export MOBILEUSE_APP='<app-target>'

# Replace the placeholders with values returned by the commands above.
MOBILEUSE_LOCK=$(mobileuse lock | jq -er '.data.lockId') && export MOBILEUSE_LOCK
# Continue only after the lock is acquired successfully.

mobileuse tree
mobileuse find 'Login'
```

The examples below use this device, app and lock. Run them in the same shell and finish with `mobileuse unlock`. The lock assignment example uses `jq`.

The compact tree is designed for reading in an agent's context; complete JSON snapshots are retained as files for detailed inspection. Search also covers hidden, offscreen and collapsed nodes that are present in the collected hierarchy.

### Trace a control to source

```bash
mobileuse find 'Login'
mobileuse locate @12
```

Here and below, use the reference from your actual query after confirming it identifies the intended control.

Source locations include Compose call sites, Android XML layouts, UIKit creation stacks, SwiftUI creation markers, Storyboard/XIB declarations and Flutter widget creation sites. Precision depends on the framework's debug metadata and the configured source-marking options.

### Evaluate code in the running app

```bash
# Android
mobileuse eval --runtime native 'app.packageName'

# iOS simulator
mobileuse eval --runtime native 'Bundle.main.bundleIdentifier'

# Flutter
mobileuse eval --runtime flutter '1 + 2'
```

Use a control reference or an object handle to evaluate against a specific runtime instance. More complex snippets can be supplied with `--file`. The target language is selected through the runtime or the app's capabilities.

### Interact and observe changes

```bash
mobileuse tree
mobileuse tap @12
mobileuse doubletap @12
mobileuse longpress @12
mobileuse swipe up
mobileuse drag @12 @25
mobileuse key ENTER
```

Each example is a separate operation; choose targets appropriate to the current UI.

On Android and iOS simulators, a Debug SDK with editor support can edit the focused field in View, Compose, UIKit, SwiftUI or Flutter. Tap a search field, replace its contents, append at the cursor and invoke its search action. Use `mobileuse fill ""` to clear the field.

```bash
mobileuse tap @12
mobileuse fill "mobile"
mobileuse type " apps"
mobileuse key action
```

A real response from the iOS demo after tapping the upper button:

```text
tap @822 sent
snapshotId: snap_15
diff:
  ~ Text @924 "上层按钮"
  ~ AccessibilityNode @930 label="上层按钮" value="开始、上层按钮"
```

Input delivery and business outcomes are separate: the agent can inspect the diff or query runtime state to check whether the expected effect occurred, rather than automatically repeating the input.

### Code Mode

Run TypeScript on the development machine. Collect a snapshot once, search it locally, and return only the required result.

```bash
mobileuse run <<'TS'
const snapshot = await mobileuse.tree()
const buttons = snapshot.find({ text: "Login", exact: true })
const [button] = buttons

if (buttons.length !== 1 || !button) {
  return { matches: buttons.length }
}

return await mobileuse.locate(button.ref)
TS
```

Code Mode supports local modules, installed npm packages, control flow, asynchronous operations and structured results. Combine UI queries, interactions and application-native eval in one script.

When finished, release the lock acquired for the task:

```bash
mobileuse unlock
unset MOBILEUSE_LOCK
```

## 📱 Platform support

| Framework | Supported runtime | App integration | Source location |
| --- | --- | --- | --- |
| **Android View** | Android 7.0 / API 24+ | Debug Maven dependency | XML / resource evidence |
| **Jetpack Compose** | Android API 24+ | Debug Compose extension | Composable call sites |
| **UIKit** | iOS 15+ simulator | SwiftPM or Git CocoaPods | Creation stacks, Storyboard/XIB |
| **SwiftUI** | iOS 16+ simulator | SwiftPM or Git CocoaPods | Debug source markers |
| **Flutter** | Flutter 3.35+, Dart 3.9+, Android API 24+ / iOS 16+ simulator | Git dev dependency pinned to a published release tag | Widget creation locations |

Kotlin projects on Android, including Flutter Android hosts, require Kotlin 2.0.0 or later. Java-only apps do not need the Kotlin plugin.

Android supports both physical devices and emulators through ADB. iOS debugging and input are simulator-only and require a compatible macOS/Xcode environment. iOS native evaluation uses LLDB-DAP, and an existing debugger attachment must be detached before evaluation.

**Debug-only by design.** When integrated as documented, production builds exclude the debugging implementation and its initialization side effects.

Source location is evidence-based, not guaranteed for every node. Optional source-marking configurations and framework metadata determine the available precision. Flutter is not yet distributed through pub.dev. MobileUse is an early 0.x project; use matching CLI, SDK and skill versions.

## License

[Apache License 2.0](LICENSE).
