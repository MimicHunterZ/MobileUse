# iOS SDK 接入

适用于 UIKit（iOS 15+）和 SwiftUI（iOS 16+）模拟器。需要支持 Swift 6 的 Xcode，调试功能仅在 Debug 模拟器中启用，无需修改业务入口。Flutter 工程请使用 [Flutter 插件](../flutter/README.md)。

## 原生依赖

沿用宿主的依赖管理方式，锁定 SDK 的已发布版本，不要同时接入 SwiftPM 和 CocoaPods。

### SwiftPM

1. Xcode → **Add Package Dependencies**，输入 `https://github.com/MimicHunterZ/MobileUse.git`。
2. 依赖规则选择 **Exact Version 0.1.2**，将产品 `MobileUse` 添加到目标 App，核对 `Package.resolved`。
3. 在该 target 的 Debug 配置、**Any iOS Simulator SDK** 下追加 `-ObjC`，保留原值和 `$(inherited)`。

```xcconfig
OTHER_LDFLAGS[config=Debug][sdk=iphonesimulator*] = $(inherited) -ObjC
```

### CocoaPods

在 Podfile 中找到目标 App 的 `target`，添加以下依赖。

```ruby
pod 'MobileUse', :git => 'https://github.com/MimicHunterZ/MobileUse.git',
    :tag => 'v0.1.2', :configurations => ['Debug']
```

按工程既有方式运行 `pod install`，检查 `Podfile.lock` 并打开 `.xcworkspace` 构建。保留继承的链接参数及 `-ObjC`。自定义 Debug 配置须与 Swift 和 Objective-C 的 `DEBUG` 条件一致。

## 验证接入

在现有 iOS 模拟器构建并运行 Debug App，保持前台。确认应用能够被发现并读取真实 UIKit 或 SwiftUI 控件。

持锁执行 `mobileuse logs --mark --app <bundleId>`。`data.state` 为 `active` 后，可按 `data.endCursor` 回查该进程写入统一日志的消息。使用 `Logger` 或 `os_log` 验证。需要查看 `print` 或 stderr 时，在应用运行前执行 `mobileuse logs --launch <bundleId>`，或在支持的 Xcode Run Scheme 中启用标准流转发。启动记录、已运行应用的限制及过滤方式见 [Xcode 控制台日志](../../.agents/skills/mobileuse/references/logs.md#ios-模拟器与-xcode-控制台)。

核对生产构建隔离：Release 模拟器和 Debug 真机不包含调试实现，不启动服务、不设置 `SWIFTUI_VIEW_DEBUG`。检查主程序、调试 dylib 和嵌入框架，确认无 `MobileUseBootstrap`、`MobileUseSetForeground` 及源码标记；允许仅含兼容符号的空模块或空框架。真机仅需构建并核对产物，不需要安装。

## 源码定位

基础 UI 采集无需额外配置。只有需要返回控件创建位置时才启用相应配置，且仅用于 Debug 模拟器。

### UIKit 代码创建

在 Xcode Run Scheme 设置环境变量 `MOBILEUSE_RECORD_CREATION=1`，冷启动 App 并保留 Debug 符号。也可通过 `SIMCTL_CHILD_MOBILEUSE_RECORD_CREATION=1 xcrun simctl launch --terminate-running-process "$UDID" "$BUNDLE_ID"` 启动。默认关闭，启用后会增加视图创建时间和内存占用。

### SwiftUI 与 Interface Builder

<details>
<summary>配置 SwiftUI、Storyboard 和 XIB 精确源码定位</summary>

**无需另外下载 MobileUse 源码。** SDK 的 Git 依赖包含完整的定位工具（`prepare.py`、`Package.swift` 和 `Sources/MarkViews`）。安装 SDK 后，根据依赖管理方式找到工具目录：

- SwiftPM：Xcode 解析包依赖后，在当前工程实际使用的 `SourcePackages/checkouts` 下找到 MobileUse 的 checkout，使用其中的 `sdk/ios/locate`。
- CocoaPods：执行 `pod install` 后，使用 Podfile 所在目录下的 `Pods/MobileUse/sdk/ios/locate`。

核对依赖路径和锁定版本。不要单独下载 `prepare.py`，也不要直接在依赖缓存中运行它。将 `tools` 设为上面找到的完整目录，从宿主源码根目录执行（Python 3、Xcode SwiftSyntax/SwiftParser 需可用）：

```sh
tools='<实际解析的 SDK 定位工具目录>'
root="$(pwd -P)"
work="$(mktemp -d)"
cp -R "$tools" "$work/locate"
marks=$(python3 "$work/locate/prepare.py" --root "$root" --output "$work/marks" \
  "$root/Sources/Host/SwiftUISample.swift" \
  "$root/Locate/Main.storyboard" "$root/Locate/Card.xib")
```

用工程里实际存在、需要定位的 Swift、Storyboard 或 XIB 文件替换示例参数。原文件不变，每次构建前重新生成并使用当次输出。

**SwiftUI：** 对能 `import MobileUse` 的目标，仅在 Debug 模拟器配置中追加下面的编译参数，并在构建时传入 `MOBILEUSE_MARKS="$marks"`：

```xcconfig
OTHER_SWIFT_FLAGS[config=Debug][sdk=iphonesimulator*] = $(inherited) -vfsoverlay "$(MOBILEUSE_MARKS)/overlay.json"
```

overlay 的 `roots[].name` 必须与实际 Swift 编译输入路径一致；若存在 `/tmp` 与 `/private/tmp` 等符号链接别名，调整生成的 overlay 路径而不改原始文件及 `external-contents`。工具只对受支持的 `body` / `@ViewBuilder` 内独立的大写构造表达式及修饰链提供标记，不保证变量引用和任意工厂函数具有独立位置。

**Storyboard / XIB：** 以生成的同名副本替代原件作为 Debug 资源编译输入，保留工程原本的平台、设备、本地化与模块参数。例如在签名前将构建结果放入模拟器 App 包：

```sh
xcrun ibtool --target-device iphone --minimum-deployment-target 15.0 \
  --compile "$appBundle/Main.storyboardc" "$marks/Locate/Main.storyboard"
xcrun ibtool --target-device iphone --minimum-deployment-target 15.0 \
  --compile "$appBundle/Card.nib" "$marks/Locate/Card.xib"
```

将 `appBundle` 设为本次 Debug 模拟器构建的 App 包路径。每个资源只编译一份；标记副本必须与 Debug SDK 一起打包，已有同名运行时属性时构建会报错。Release 和真机只能使用原始文件。完成构建后清理临时产物，不保留指向临时路径的工程配置。

</details>

## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| 未发现设备 | `xcrun simctl list devices booted`，确认已启动模拟器。 |
| 发现设备但看不到 App | 确认 Debug、应用前台、SDK 已链接，以及静态链接的 `-ObjC`。 |
| `eval` 返回 `DEVICE_BUSY` | 在 Xcode 中 **Debug → Detach** 或不附着调试器启动。 |
| SwiftUI 缺少调试记录 | 检查 Scheme 中的 `SWIFTUI_VIEW_DEBUG` 设置，移除 `0` 等覆盖值后冷启动。 |
| SwiftUI 采集遇到符号或根子图错误 | 保留报错、Xcode 版本与模拟器系统构建号。不要忽略采集失败继续操作。 |
