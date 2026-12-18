# 在 Xcode 中接入 MobileUse

在已有 App 的 **Debug 模拟器**构建中链接 MobileUse，即可用 `muse` 读取 UIKit、SwiftUI 和混排页面。无需修改 App 入口、生命周期或视图代码。真机构建和 Release 构建保持原样。

以下步骤适用于 Apple Silicon Mac、Xcode 和部署目标为 iOS 15.0 或更高的 Swift App。使用包含 iOS SDK 的本地 MobileUse 源码、Node.js 24+ 和仓库 [package.json](../../package.json) 指定的 pnpm 版本。接入示例已在 Xcode 26.6、iOS 26.5 模拟器验证。

## 1. 构建本地静态库和 CLI

在 MobileUse 仓库根目录执行。Xcode 从[根 Swift 包](../../Package.swift)构建 `MobileUse` 产品，`libtool` 将它和依赖模块的目标文件合为一个静态库。

```sh
out="$PWD/.build/ios-sim"
xcodebuild -scheme MobileUse -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$out" ARCHS=arm64 build &&
xcrun libtool -static -o "$out/libMobileUse.a" \
  "$out"/Build/Products/Debug-iphonesimulator/MobileUse*.o

pnpm install --frozen-lockfile
pnpm run build
```

切换 SDK 版本或 Xcode 后重新构建静态库。其他开发机和 CI 如需构建同一 Debug 模拟器配置，也要先生成该文件。

## 2. 配置 App target

示例假设 App 的 `$(SRCROOT)` 和 `MobileUse` 仓库是同级目录。按实际位置调整路径。只需链接上一步的静态库，直接在 App target 的 **Link Binary With Libraries** 添加 Swift 包产品会同时影响 Release。

在 App target 使用的 `.xcconfig` 中加入以下一行。没有配置文件时，在 Xcode 新建 **Configuration Settings File**，在项目 **Info → Configurations → Debug** 展开后为 App target 选择该文件。

```xcconfig
OTHER_LDFLAGS[config=Debug][sdk=iphonesimulator*] = $(inherited) -ObjC "$(SRCROOT)/../MobileUse/.build/ios-sim/libMobileUse.a"
```

已有链接参数时保留原值。在 App target 的 **Build Settings → Other Linker Flags** 检查最终生效的参数。Debug 的 **Any iOS Simulator SDK** 应包含库路径和 `-ObjC`，后者保留自动初始化入口。Release 和真机配置应没有该库路径。

选择 iPhone 模拟器，用 Debug 配置重新构建并启动 App，保持目标页面在前台。

## 3. 用 muse 读取页面

在 MobileUse 仓库根目录的同一个终端依次执行，按输出替换尖括号中的值。`node "$cli"` 调用本地构建的 `muse`。

```sh
cli=packages/cli/dist/bin.mjs
node "$cli" devices
device="<iOS 模拟器的 id>"
node "$cli" apps -d "$device"
app="<目标 App 的 appId>"
node "$cli" lock -d "$device"
lock="<上一步返回的 data.lockId>"
node "$cli" tree --lock "$lock" -a "$app"
node "$cli" find "<页面上的文字>" --lock "$lock" -a "$app"
node "$cli" unlock --lock "$lock"
```

`apps` 应列出目标的 Bundle ID、PID 和 `ui` 模块。`tree` 输出页面树、`snapshotId` 和完整 JSON 的 `snapshotPath`。`find` 搜索同一份快照。页面变化后重新执行无引用的 `tree` 刷新。更多示例见 [tree 命令](../../docs/commands/tree.md)。

## 常见问题

| 现象 | 检查方法 |
|---|---|
| 链接时找不到 `libMobileUse.a` | 确认第 1 步生成了 `.build/ios-sim/libMobileUse.a`，并按 Xcode 构建日志核对展开后的路径。 |
| `devices` 没有目标设备 | 用 `xcrun simctl list devices booted` 确认模拟器已启动。当前仅支持模拟器发现。 |
| `apps` 没有目标 App | 核对 Run 使用 Debug、App 在前台，检查链接命令是否包含静态库和 `-ObjC`。应用激活后开始监听，退到后台时保留已有连接，退出后断连。 |
| `apps` 显示 `foreground: false` | 已有快照可用 `tree @ref` 或 `find` 查阅。先将应用切回前台再完整刷新或执行限定应用的输入。 |
| SwiftUI 页面提示缺少调试记录 | SDK 在首次构建界面前启用记录，并保留已有的 `SWIFTUI_VIEW_DEBUG` 值。检查 Scheme 的环境变量，移除预设的 `0` 等覆盖值后冷启动。 |

SDK 维护者请参阅 [iOS SDK 开发验收](../../docs/research/ios-validation.md)和[交付记录](../../docs/research/ios-performance.md)。
