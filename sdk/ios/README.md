# iOS Debug 接入

最低部署版本为 iOS 15.0。仅在 Debug 构建中依赖根 Swift 包的 `MobileUse` 产品，并在宿主的 Debug 链接参数中加入 `-ObjC`，让静态链接保留自动初始化入口。Release 构建移除该产品依赖。应用入口、生命周期和业务视图均无需改动。

[验收宿主](../../e2e/ios/Package.swift) 通过构建环境选择依赖与链接参数。SDK 在首次构建 SwiftUI 界面前设置 `SWIFTUI_VIEW_DEBUG`。已有值原样保留，包括关闭记录的 `0`。该开关依赖 SwiftUI 内部实现，升级运行时后需复核调试记录。

## 模拟器发现

在已安装 Xcode 的 Mac 上，从仓库根目录构建 CLI 并查询设备。

```sh
pnpm run build
node packages/cli/dist/bin.mjs devices
node packages/cli/dist/bin.mjs apps -d "<UDID>"
```

已启动的 iOS 模拟器以 UDID 作为设备标识。普通启动接入 SDK 的 Debug 应用后，通过 `apps` 查看目标、应用标识、PID 和模块。应用进入后台或退出后，连接随之关闭。

## 自动初始化验收

使用 Apple Silicon Mac 和已启动的模拟器，将下列 UDID 替换为设备列表中的实际值。分别在 iOS 16.0 和 26.5 运行。

```sh
MUSE_IOS_SIMULATOR="<UDID>" python3 -B e2e/ios/startup.py
```

[验收脚本](../../e2e/ios/startup.py) 为纯 UIKit、SwiftUI App 和混排宿主分别构建同源 Debug 对照版、Release 版与接入 SDK 的 Debug 版。脚本核对部署版本、符号和依赖，安装并冷启动接入版。独立测试代码在入口执行前读取记录配置，在应用激活时检查已挂载宿主的调试根。默认情况下 UIKit 页面没有 SwiftUI 调试根，SwiftUI 与混排页面应存在调试根。额外一次启动验证宿主预设的记录配置。

## 应用会话与纯 UIKit 快照验收

先构建 CLI，再执行[会话脚本](../../e2e/ios/session.py)。脚本使用独立的 `MUSE_HOME`，在指定模拟器安装并依次启动 UIKit 和 SwiftUI 宿主，核对应用与进程归属、重复发现、心跳、端口冲突及退出后的会话清理。宿主不链接自动初始化验收的观察代码。脚本在纯 UIKit 页面加锁并执行一次 `tree`，读取 `snapshotPath`，通过 `find --id save` 取得按钮引用，再按按钮和页面引用展开同一份快照，最后解锁。包含 SwiftUI 宿主的页面目前返回 `UNSUPPORTED`。

```sh
MUSE_IOS_SIMULATOR="<UDID>" python3 -B e2e/ios/session.py
```
