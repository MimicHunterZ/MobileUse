# iOS Debug 接入

最低部署版本为 iOS 15.0。仅在 Debug 构建中依赖根 Swift 包的 `MobileUse` 产品，并在宿主的 Debug 链接参数中加入 `-ObjC`，让静态链接保留自动初始化入口。Release 构建移除该产品依赖。应用入口、生命周期和业务视图均无需改动。

[验收宿主](../../e2e/ios/Package.swift) 通过构建环境选择依赖与链接参数。SDK 在首次构建 SwiftUI 界面前设置 `SWIFTUI_VIEW_DEBUG`。已有值原样保留，包括关闭记录的 `0`。该开关依赖 SwiftUI 内部实现，升级运行时后需复核调试记录。

## 模拟器发现

在已安装 Xcode 的 Mac 上，从仓库根目录构建 CLI 并查询设备。

```sh
pnpm run build
node packages/cli/dist/bin.mjs devices
```

已启动的 iOS 模拟器以 UDID 作为设备标识。设备发现和设备锁可独立使用，应用会话与只读快照的进度见[开发计划](../../docs/plan.md)。

## 自动初始化验收

使用 Apple Silicon Mac 和已启动的模拟器，将下列 UDID 替换为设备列表中的实际值。分别在 iOS 16.0 和 26.5 运行。

```sh
MUSE_IOS_SIMULATOR="<UDID>" python3 -B e2e/ios/startup.py
```

[验收脚本](../../e2e/ios/startup.py) 为纯 UIKit、SwiftUI App 和混排宿主分别构建同源 Debug 对照版、Release 版与接入 SDK 的 Debug 版。脚本核对部署版本、符号和依赖，安装并冷启动接入版。独立测试代码在入口执行前读取记录配置，在应用激活时检查已挂载宿主的调试根。默认情况下 UIKit 页面没有 SwiftUI 调试根，SwiftUI 与混排页面应存在调试根。额外一次启动验证宿主预设的记录配置。
