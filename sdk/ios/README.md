# 在 Xcode 中接入 MobileUse

在已有 App 的 **Debug 模拟器**构建中链接 MobileUse，即可用 `muse` 读取 UIKit、SwiftUI 和混排页面。无需修改 App 入口、生命周期或视图代码。真机构建和 Release 构建保持原样。

以下步骤适用于 Apple Silicon Mac、Xcode 和部署目标为 iOS 15.0 或更高的 Swift App。SwiftUI 采集面向 iOS 16.0 及以上模拟器，运行验证覆盖 iOS 16.0 和 26.5。使用包含 iOS SDK 的本地 MobileUse 源码、Node.js 24+ 和仓库 [package.json](../../package.json) 指定的 pnpm 版本。

## 1. 构建本地静态库和 CLI

先按[从源码运行](../../docs/development.md#从源码运行)准备开发机并构建 CLI。在 MobileUse 仓库根目录执行以下命令。Xcode 从[根 Swift 包](../../Package.swift)构建 `MobileUse` 产品，`libtool` 将它和依赖模块的目标文件合为一个静态库。

```sh
out="$PWD/.build/ios-sim"
xcodebuild -scheme MobileUse -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$out" ARCHS=arm64 build &&
xcrun libtool -static -o "$out/libMobileUse.a" \
  "$out"/Build/Products/Debug-iphonesimulator/MobileUse*.o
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

`apps` 应列出目标的 Bundle ID、PID 以及 `ui`、`runtime` 模块。`tree` 输出页面树、`snapshotId` 和完整 JSON 的 `snapshotPath`。`find` 和 `tree @ref` 都查询当前界面。同一控件跨查询复用编号。更多示例见 [tree 命令](../../.agents/skills/mobileuse/references/tree.md)与 [eval 命令](../../.agents/skills/mobileuse/references/eval.md)。

## 源码定位

在 Debug 模拟器构建中按需启用下面的来源。重新安装并启动 App，执行 `muse tree`，再持有效设备锁对同一应用执行 `muse locate @12`。编号取自当前树，字段含义见[命令契约](../../docs/architecture/runtime.md#ios-模拟器)。

### UIKit 代码创建

在 Xcode 的 Run Scheme 环境变量中设置 `MOBILEUSE_RECORD_CREATION=1` 后冷启动。也可以使用 `SIMCTL_CHILD_MOBILEUSE_RECORD_CREATION=1 xcrun simctl launch --terminate-running-process "$UDID" "$BUNDLE_ID"`。默认关闭。启用后 SDK 在 `UIView.init(frame:)` 路径上记录返回地址，视图存活期间保留创建栈，会增加创建时间和内存占用。保留当前 Debug 构建的调试信息。查询时 `mused` 使用 `xcrun atos -p` 解析当前模拟器进程中的应用帧，无需附加 LLDB。

### SwiftUI 与 Interface Builder

在构建前运行 [prepare.py](locate/prepare.py)，显式传入目标文件。使用 Python 3、Xcode 自带的 SwiftSyntax 和 SwiftParser。下面的命令从 MobileUse 仓库根执行，示例文件换成实际 App 文件。源码根决定返回的相对路径。

```sh
root="$PWD/demos/ios"
marks=$(python3 sdk/ios/locate/prepare.py --root "$root" --output "$PWD/.build/ios-marks" \
  "$root/Sources/Host/SwiftUISample.swift" \
  "$root/Locate/Main.storyboard" "$root/Locate/Card.xib")
```

脚本输出生成目录，原始文件不变。每次构建前重新生成并使用当次目录。路径包含生成内容摘要，副本变化时编译参数随之变化。只在 Debug 模拟器配置传入这些输入，Release 和真机使用原始文件。

**SwiftUI** 在 Xcode 的 App target 保留第 2 步静态库链接设置。向 Debug 模拟器的 Swift 编译参数添加以下配置。`MUSE_BUILD` 是第 1 步的 `out`，`MUSE_MARKS` 是本次生成目录，可在调用 `xcodebuild` 时传入 `MUSE_BUILD="$out" MUSE_MARKS="$marks"`。

```xcconfig
SWIFT_INCLUDE_PATHS[config=Debug][sdk=iphonesimulator*] = $(inherited) "$(MUSE_BUILD)/Build/Products/Debug-iphonesimulator"
OTHER_SWIFT_FLAGS[config=Debug][sdk=iphonesimulator*] = $(inherited) -Xcc "-fmodule-map-file=$(MUSE_BUILD)/Build/Intermediates.noindex/MobileUse.build/Debug-iphonesimulator/MobileUseRuntime.build/MobileUseRuntime.modulemap" -vfsoverlay "$(MUSE_MARKS)/overlay.json"
```

SwiftPM 宿主已链接 MobileUse 时，向 `swift build` 追加 `-Xswiftc -vfsoverlay -Xswiftc "$marks/overlay.json"`。编译器通过 VFS overlay 读取副本。工具在 `body` 和显式 `@ViewBuilder` 声明中识别独立的、大写名称开头的构造表达式及其修饰链。源码坐标取自原文件，标记通过独立环境值传递。变量引用、任意工厂函数及要求具体返回类型的表达式可能没有独立标记。若使用自定义构建步骤，确保编译器输入路径与 overlay 中的真实路径一致。

**Storyboard 和 XIB** 使用生成目录下的同名文件作为 Debug 资源编译输入，保留宿主已有的目标平台、设备、本地化及模块参数。示例在签名前将编译结果放入模拟器 App 包。每个资源只编译一份，避免原件与副本互相覆盖。

```sh
xcrun ibtool --target-device iphone --minimum-deployment-target 15.0 \
  --compile "$appBundle/Main.storyboardc" "$marks/Locate/Main.storyboard"
xcrun ibtool --target-device iphone --minimum-deployment-target 15.0 \
  --compile "$appBundle/Card.nib" "$marks/Locate/Card.xib"
```

工具给带文档 ID 和 frame 的控件追加 `mobileUseInterfaceBuilderSource` 运行时属性。SDK 通过 UIView 的关联对象读取它，优先于代码创建栈。已有同名属性时构建报错。含标记的资源必须与提供该属性的 Debug SDK 一起打包。

## 常见问题

| 现象 | 检查方法 |
|---|---|
| 链接时找不到 `libMobileUse.a` | 确认第 1 步生成了 `.build/ios-sim/libMobileUse.a`，并按 Xcode 构建日志核对展开后的路径。 |
| `devices` 没有目标设备 | 用 `xcrun simctl list devices booted` 确认模拟器已启动。当前仅支持模拟器发现。 |
| `apps` 没有目标 App | 核对 Run 使用 Debug、App 在前台，检查链接命令是否包含静态库和 `-ObjC`。应用激活后开始监听，退到后台时保留已有连接，退出后断连。 |
| `apps` 显示 `foreground: false` | 切回前台再执行 `tree`、`find`、`locate`、`eval` 或限定应用的输入。历史快照可直接读取文件。 |
| `eval` 返回 `DEVICE_BUSY` | 目标进程一次只能由一个调试器附着。若当前通过 Xcode 调试运行应用，先在 Xcode 执行 **Debug → Detach**，或改用不附着调试器的方式启动后再运行 `muse eval`。 |
| SwiftUI 页面提示缺少调试记录 | SDK 在首次构建界面前启用记录，并保留已有的 `SWIFTUI_VIEW_DEBUG` 值。检查 Scheme 的环境变量，移除预设的 `0` 等覆盖值后冷启动。 |
| SwiftUI 采集提示缺少符号或根子图 | [采集器](../../docs/architecture/ui-snapshot.md#swiftui)依赖系统私有接口。保留错误消息、Xcode 版本及模拟器系统构建号，核对该版本的调用约定和取图路径。 |
| SwiftUI 节点在树中可见，旧引用返回 `NOT_HITTABLE` 或 `AMBIGUOUS` | 原宿主内的弱属性已失效、缺席或存在多个候选时，重新用 `tree` 或 `find` 检查当前目标。身份核对无需绘制项或布局对象，宿主已使用掩码 `63` 时可保留原值。 |

SDK 维护者请参阅 [iOS SDK 开发验收](../../docs/research/ios-validation.md)和[交付记录](../../docs/research/ios-performance.md)。
