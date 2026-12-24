# 在 Xcode 中接入 MobileUse

## 复制给 Coding Agent

将下面整段复制给能操作宿主工程和模拟器的 Coding Agent。只读取页面时无须改业务代码或 App 入口。源码定位按目标页面选配。

```text
请在当前 iOS 工程实际接入 MobileUse，构建、运行并验收。先查看工程指引、Git 状态、生成工程的源配置、workspace/project、scheme、App target、构建配置和锁文件，识别 UIKit、SwiftUI、Flutter 及现有依赖管理方式。保留用户改动和既有参数，只改所需目标。若多个 App 无法区分，先问我。

检查 Xcode（Swift 6）、iOS 部署目标 ≥ 15、已安装的模拟器（SwiftUI / Flutter 选 iOS 16+）及 muse --version。CLI 只在开发机验收时需要，切勿把 npm、pnpm 或 CLI 构建加入宿主。缺少 CLI 时在开发机用 Node.js 24+ 安装 @mimichunterz/mobileuse，执行 muse skill install。按已发布的 CLI 版本 V 核对 Git 标签 v<V>。不要自行下载模拟器或抬高部署目标。

仓库 URL 为 https://github.com/MimicHunterZ/MobileUse.git。按现有工程只选一条路径，已有接入先核对，避免重复链接。
- Flutter 工程优先走插件。在 pubspec.yaml 的 dev_dependencies 下加入 mobileuse_flutter，git 的 url 用上述地址，ref 用 v<V>（例如 v0.1.1），path 用 sdk/flutter/mobileuse_flutter。运行 flutter pub get，检查 pubspec.lock，通过 Flutter 正常构建和注册。不要再加原生包。
- 原生默认用 SwiftPM。给 App target 添加上述仓库的精确版本 V（例如 0.1.1）和产品 MobileUse。仅在 App 的 Debug 模拟器链接参数中追加 -ObjC，保留 $(inherited) 和已有值，检查最终链接命令。
- 原生 CocoaPods 工程在 App target 中加入 pod 'MobileUse', :git => 'https://github.com/MimicHunterZ/MobileUse.git', :configurations => ['Debug'], :tag => 'v<V>'。从 v0.1.1 起提供根 MobileUse.podspec。沿用工程的 pod install 方式，核对 Podfile.lock，构建 .xcworkspace，保留 Pods 继承的链接参数和 -ObjC。没有可用的 Pod 来源时选 SwiftPM。

只在 Debug 模拟器启用调试实现。按目标控件选择定位方式。UIKit 代码创建的视图用 SIMCTL_CHILD_MOBILEUSE_RECORD_CREATION=1 xcrun simctl launch --terminate-running-process "$UDID" "$BUNDLE_ID" 冷启动并保留调试信息。Flutter 用 flutter run 的 Widget 创建追踪。SwiftUI 或 Storyboard/XIB 需要精确位置时，从已解析的 MobileUse 仓库或 Pods/MobileUse 下复制 sdk/ios/locate 到临时目录，避免写入依赖缓存。用 python3 "$WORK/locate/prepare.py" --root "$ROOT" --output "$OUT" "$SOURCE" 生成副本。仅给 Debug 模拟器的对应 Swift target 追加 -vfsoverlay "<本次输出路径>/overlay.json"，若 /tmp 与 /private/tmp 等路径别名不一致，把临时 overlay 中 roots[].name 对齐实际编译输入。IB 仅编译对应资源副本一次。不要改原始文件，重新构建安装后重新取树和引用。

用已安装的模拟器运行 Debug，保持页面在前台。执行 muse devices、muse apps -d "$UDID"，核对 appId、PID 和 foreground。执行 muse lock -d "$UDID"，取 data.lockId 为 LOCK。运行 muse tree --lock "$LOCK" -a "$BUNDLE_ID"，核对业务控件。完整快照的节点 id 前加 @ 即为引用。用当前树中的真实编号执行 muse locate @编号 --lock "$LOCK" -a "$BUNDLE_ID"，核对 data.location 与源码。unavailable 时报告原因，不算定位成功。在 finally 中执行 muse unlock --lock "$LOCK"，只释放自己取得的锁。

检查 Release 模拟器和 Debug 真机 SDK 构建。用 nm 和 strings 检查主程序、调试 dylib 与嵌入框架没有 MobileUseBootstrap、MobileUseSetForeground 或 SWIFTUI_VIEW_DEBUG，确认资源仍用原件，Release 无监听或定位标记。不要向真机安装。汇报改动、依赖版本或提交、可复现命令、目标设备和应用、树和定位证据、隔离检查及未验证项。清理临时产物，避免留下依赖临时路径的持久配置。
```

## 原生依赖

[SwiftPM 产品](../../Package.swift)和[原生 Pod](../../MobileUse.podspec)均使用 Swift 6，支持 iOS 15 起的 App。SwiftUI 采集需要 iOS 16 及以上模拟器。Flutter 宿主单独使用 [Flutter 插件](../flutter/README.md)。开发机可用已安装的 `muse`，也可[从源码运行 CLI](../../docs/development.md#从源码运行)。

SwiftPM 在 Xcode 中选择 **Add Package Dependencies**，按上面的版本添加 `MobileUse`。在 App target 的 Debug 配置下为 **Any iOS Simulator SDK** 追加以下链接参数，保留已有值。静态链接需要 `-ObjC` 保留自动启动入口。

```xcconfig
OTHER_LDFLAGS[config=Debug][sdk=iphonesimulator*] = $(inherited) -ObjC
```

CocoaPods 在已有的 App target 中加入以下 Git 依赖，执行 `pod install` 并打开生成的 `.xcworkspace`。首个包含原生 Podspec 的标签为 `v0.1.1`。

```ruby
pod 'MobileUse', :git => 'https://github.com/MimicHunterZ/MobileUse.git',
    :tag => 'v0.1.1', :configurations => ['Debug']
```

本地开发可用 `:path => '../MobileUse'` 替换 Git 地址与标签，路径相对 Podfile。使用自定义配置名时匹配实际 Debug 配置，核对 Swift 和 Objective-C 的 `DEBUG` 条件。SwiftPM 可能在其他配置构建空模块，动态 Pod 也可能在 Debug 真机产物中保留空框架。检查应用主程序、调试 dylib 和嵌入框架中的 `MobileUseBootstrap`、`MobileUseSetForeground`、`SWIFTUI_VIEW_DEBUG`，以及资源中的 `mobileUseInterfaceBuilderSource`。仅 Debug 模拟器应有调试实现。自动启动和页面查询无需显式调用 SDK。

## 用 muse 读取页面

运行 Debug 模拟器 App，按实际输出替换尖括号中的值。

```sh
muse devices
device="<iOS 模拟器的 id>"
muse apps -d "$device"
app="<目标 App 的 appId>"
muse lock -d "$device"
lock="<上一步返回的 data.lockId>"
muse tree --lock "$lock" -a "$app"
muse find "<页面上的文字>" --lock "$lock" -a "$app"
muse unlock --lock "$lock"
```

`apps` 应列出目标的 Bundle ID、PID 以及 `ui`、`runtime` 模块。`tree` 输出页面树、`snapshotId` 和完整 JSON 的 `snapshotPath`。`find` 和 `tree @ref` 都查询当前界面。同一控件跨查询复用编号。更多示例见 [tree 命令](../../.agents/skills/mobileuse/references/tree.md)与 [eval 命令](../../.agents/skills/mobileuse/references/eval.md)。

## 源码定位

在 Debug 模拟器构建中按需启用下面的来源。重新安装并启动 App，执行 `muse tree`，再持有效设备锁对同一应用执行 `muse locate @12 --lock "$lock" -a "$app"`。编号取自当前树，字段含义见[命令契约](../../docs/architecture/runtime.md#ios-模拟器)。

### UIKit 代码创建

在 Xcode 的 Run Scheme 环境变量中设置 `MOBILEUSE_RECORD_CREATION=1` 后冷启动。也可以使用 `SIMCTL_CHILD_MOBILEUSE_RECORD_CREATION=1 xcrun simctl launch --terminate-running-process "$UDID" "$BUNDLE_ID"`。默认关闭。启用后 SDK 在 `UIView.init(frame:)` 路径上记录返回地址，视图存活期间保留创建栈，会增加创建时间和内存占用。保留当前 Debug 构建的调试信息。查询时 `mused` 使用 `xcrun atos -p` 解析当前模拟器进程中的应用帧，无需附加 LLDB。

### SwiftUI 与 Interface Builder

在构建前运行 [prepare.py](locate/prepare.py)，显式传入目标文件。使用 Python 3、Xcode 自带的 SwiftSyntax 和 SwiftParser。将 `repo` 设为 Xcode 解析出的 SwiftPM checkout 根目录、`Pods/MobileUse` 或本地仓库根。复制工具到临时目录，避免 SwiftPM 在依赖目录写入 `.build`。示例从 App 源码根执行，按实际情况只列出需要定位的文件。

```sh
root="$(pwd -P)"
work="$(mktemp -d)"
cp -R "$repo/sdk/ios/locate" "$work/locate"
marks=$(python3 "$work/locate/prepare.py" --root "$root" --output "$work/marks" \
  "$root/Sources/Host/SwiftUISample.swift" \
  "$root/Locate/Main.storyboard" "$root/Locate/Card.xib")
```

脚本输出生成目录，原始文件不变。每次构建前重新生成并使用当次目录。路径包含生成内容摘要，副本变化时编译参数随之变化。只在 Debug 模拟器配置传入这些输入，Release 和真机使用原始文件。

**SwiftUI** 需要编译目标能 `import MobileUse`。在该目标的 Debug 模拟器配置中追加以下参数，构建时向 `xcodebuild` 传入 `MUSE_MARKS="$marks"`。仅在已生成副本时启用这条配置，构建完成后清理临时目录。

```xcconfig
OTHER_SWIFT_FLAGS[config=Debug][sdk=iphonesimulator*] = $(inherited) -vfsoverlay "$(MUSE_MARKS)/overlay.json"
```

路径必须与 Swift 编译命令中的输入一致。脚本会解析符号链接，例如将 `/tmp` 解析为 `/private/tmp`。从真实路径打开工程，或将临时 `overlay.json` 的 `roots[].name` 改成编译命令中的路径，保持 `external-contents` 不变。编译器通过 VFS overlay 读取副本。工具在 `body` 和显式 `@ViewBuilder` 声明中识别独立的、大写名称开头的构造表达式及其修饰链。源码坐标取自原文件，标记通过独立环境值传递。变量引用、任意工厂函数及要求具体返回类型的表达式可能没有独立标记。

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
| `devices` 没有目标设备 | 用 `xcrun simctl list devices booted` 确认模拟器已启动。当前仅支持模拟器发现。 |
| `apps` 没有目标 App | 核对 Run 使用 Debug、App 在前台，核对 App target 的 SDK 链接，静态链接时检查 `-ObjC`。应用激活后开始监听，退到后台时保留已有连接，退出后断连。 |
| `apps` 显示 `foreground: false` | 切回前台再执行 `tree`、`find`、`locate`、`eval` 或限定应用的输入。历史快照可直接读取文件。 |
| `eval` 返回 `DEVICE_BUSY` | 目标进程一次只能由一个调试器附着。若当前通过 Xcode 调试运行应用，先在 Xcode 执行 **Debug → Detach**，或改用不附着调试器的方式启动后再运行 `muse eval`。 |
| SwiftUI 页面提示缺少调试记录 | SDK 在首次构建界面前启用记录，并保留已有的 `SWIFTUI_VIEW_DEBUG` 值。检查 Scheme 的环境变量，移除预设的 `0` 等覆盖值后冷启动。 |
| SwiftUI 采集提示缺少符号或根子图 | [采集器](../../docs/architecture/ui-snapshot.md#swiftui)依赖系统私有接口。保留错误消息、Xcode 版本及模拟器系统构建号，核对该版本的调用约定和取图路径。 |
| SwiftUI 节点在树中可见，旧引用返回 `NOT_HITTABLE` 或 `AMBIGUOUS` | 原宿主内的弱属性已失效、缺席或存在多个候选时，重新用 `tree` 或 `find` 检查当前目标。身份核对无需绘制项或布局对象，宿主已使用掩码 `63` 时可保留原值。 |

SDK 维护者请参阅 [iOS SDK 开发验收](../../docs/research/ios-validation.md)和[交付记录](../../docs/research/ios-performance.md)。
