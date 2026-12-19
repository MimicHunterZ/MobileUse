# iOS SDK 开发验收

已有 App 的接入和首次快照见 [iOS 接入指南](../../sdk/ios/README.md)。以下脚本使用仓库内的[验收宿主](../../demos/ios/Package.swift)，通过构建环境选择依赖与链接参数。所有命令在仓库根目录执行。

使用 Apple Silicon Mac 和 Xcode。先构建 CLI，用 `devices` 查看已启动的模拟器 UDID。双版本验收记录使用 iOS 16.0 和 26.5，iOS 15.0 仅验证最低部署版本编译。

```sh
pnpm install --frozen-lockfile
pnpm run build
node packages/cli/dist/bin.mjs devices
```

## 普通 Xcode 工程接入验证

按[接入指南](../../sdk/ios/README.md)在独立的单 target Swift App 验证。环境为 Apple Silicon、Xcode 26.6、iOS 26.5 模拟器，部署目标 iOS 15.0。页面同时包含 SwiftUI `Text` 和通过 `UIViewRepresentable` 挂载的 `UILabel`。应用源码没有导入 SDK。

- Debug 冷启动后，`apps` 返回与启动进程一致的 PID 和 `ui` 模块。`tree` 同时读到两个控件，`find` 命中同一份快照的文字节点。用 `xcrun nm` 检查 App 主程序或 Xcode 生成的 `.debug.dylib`，可见 `+[MobileUseBootstrap load]` 和 `_MobileUseSetForeground`。
- Release 模拟器与未签名的真机目标均编译通过。链接命令未包含 `libMobileUse.a`，用 `xcrun nm`、`xcrun otool -L` 和 `strings` 检查主程序，未发现 SDK 符号、依赖或 `SWIFTUI_VIEW_DEBUG`。模拟器冷启动 Release 后，`apps` 中没有该应用。

## 自动初始化验收

使用 Apple Silicon Mac 和已启动的模拟器，将下列 UDID 替换为设备列表中的实际值。分别在 iOS 16.0 和 26.5 运行。

```sh
pnpm e2e ios --device "$UDID" --suite startup
```

[验收脚本](../../e2e/ios/startup.e2e.ts) 为纯 UIKit、SwiftUI App 和混排宿主分别构建同源 Debug 对照版、Release 版与接入 SDK 的 Debug 版。脚本核对部署版本、符号和依赖，安装并冷启动接入版。独立测试代码在入口执行前读取记录配置，在应用激活时检查已挂载宿主的调试根。默认情况下 UIKit 页面没有 SwiftUI 调试根，SwiftUI 与混排页面应存在调试根。额外一次启动验证宿主预设的记录配置。

## 应用会话与快照验收

执行[会话脚本](../../e2e/ios/session.e2e.ts)。脚本使用独立的 `MUSE_HOME`，在指定模拟器安装并依次启动 UIKit 和 SwiftUI 宿主，核对应用与进程归属、重复发现、心跳、端口冲突及退出后的会话清理。宿主不链接自动初始化验收的观察代码。

- UIKit 页面加锁后执行一次 `tree`，读取 `snapshotPath`，通过 `find --id save` 取得按钮引用，再按按钮和页面引用展开同一份快照，最后解锁。
- SwiftUI 页面冷启动后，`find Save --exact` 返回完整快照中所有精确匹配的节点，包括两个同名文字节点和快照中标签为 `Save` 的无障碍节点。脚本用 `find --id save` 定位禁用按钮，按按钮引用执行 `tree @ref --full --format json`，与同一快照中的子树比对。

脚本还会分别预设 `SWIFTUI_VIEW_DEBUG` 并冷启动 SwiftUI 宿主。下表中的值仅用于在本次验收的运行时上复现错误，含义随 SwiftUI 内部实现而变。

| 预设值 | 场景 | `tree` 错误码 | 退出码 |
|---|---|---|---|
| `0` | 缺少调试记录 | `UNSUPPORTED` | 6 |
| `31` | 缺少环境信息 | `UNSUPPORTED` | 6 |
| `55` | 布局字段不全 | `UNSUPPORTED` | 6 |
| `35` | 无法合并布局 | `INTERNAL` | 1 |

```sh
pnpm e2e ios --device "$UDID" --suite session
```

## 双向混排验收

在 iOS 16.0 和 26.5 的 iPhone 模拟器上分别运行[混排脚本](../../e2e/ios/mixed.e2e.ts)。

```sh
pnpm e2e ios --device "$UDID" --suite mixed
```

脚本在 UIKit 页面嵌入多个 SwiftUI 宿主，再通过原生控制器嵌套独立宿主。它按页面和按钮引用展开同一份快照，核对原生输入、开关、滚动、嵌套动作以及[同位置控件的关联证据](../architecture/ui-snapshot.md#swiftui)。宿主切换并恢复状态时，旧引用继续读取冻结值。守护进程退出后，脚本通过 `lsof` 定位测试进程自己的监听端口，另发一次 `ui.getTree` 核对 `maxLocalId`。关闭调试记录后，`tree` 和按纯 UIKit 标识执行的 `find` 都应返回 `UNSUPPORTED`。

## SwiftUI 布局与滚动验收

在 iOS 16.0 和 26.5 的 iPhone 模拟器上分别运行[布局脚本](../../e2e/ios/layout.e2e.ts)，需要 ImageMagick 的 `magick` 命令。

```sh
pnpm e2e ios --device "$UDID" --suite layout
```

脚本对照初始、滚动后、宿主旋转 5° 并沿横轴缩放至 75% 三个状态，核对[布局来源](../architecture/ui-snapshot.md#swiftui)、截图中的文字与原生标签、部分裁剪、缓存行、压缩视图和视口外引用。每个状态只采集一次，完整 JSON 与截图保存在 `artifacts/<run>/layout/`。

## 遮挡验收

在 iOS 16.0 和 26.5 的 iPhone 模拟器上分别运行[遮挡脚本](../../e2e/ios/occlusion.e2e.ts)。

```sh
pnpm e2e ios --device "$UDID" --suite occlusion
```

脚本普通启动带偏移窗口的混排应用，分别采集初始、显示模态窗口、恢复页面三个状态，完整 JSON 保存在 `artifacts/<run>/occlusion/`。每次采集后按引用查询目标和遮挡者，核对 [JSON 遮挡证据](../commands/tree.md#ios-遮挡证据)、引用归属与像素换算。覆盖透明视图、ZStack 声明顺序与层级反转、穿透、输入框提示、滚动裁剪、局部和联合覆盖、孔洞与窄边。此脚本只读取快照。

## 路径和手势验收

在 iOS 16.0 和 26.5 上分别运行。目录验收使用同一份 [Demo](../../demos/ios/Sources/Host/Demo.swift) 的启动参数选择场景。通过实际 `muse` 输入，读取控件回调与列表位移。形状还会由 [Core Graphics 校验程序](../../e2e/ios/PathCheck.swift) 验证路径、填充规则和滚动视口裁剪。

```sh
pnpm e2e ios --device "$UDID" --suite swiftui-tap
pnpm e2e ios --device "$UDID" --case gestures
```

## 双版本快照报告

```sh
pnpm review ios --device "$UDID"
```

[目录测试](../../e2e/ios/catalog.e2e.ts)运行 [10 个布局与状态场景](../../demos/ios/Sources/Host/Review.swift)和 [5 个交互场景](../../demos/ios/Sources/Host/Interactions.swift)。五个场景在同一进程内分别记录操作前后的快照。每份报告状态的完整 JSON、搜索结果和引用展开均来自同一次采集。交互场景在发送前确定点位与预期，发送后核对控件新增的回调。操作使用全屏 px，报告按屏幕比例折算为 pt。输出及复查见[设备验收](../../e2e/README.md)。

### 历史 XCUITest 对照

下表保留旧版[独立输入测试](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/ios/TouchTests/TouchTests.swift)的原始结果。当时以未链接 SDK 的同源 App 对照快照预测。现行命令直接验证 MobileUse 的输入和应用实际响应。

| 离线报告 | 快照 | 独立输入记录 | 遮挡点击一致 | 自定义路径一致 | 手势一致 | 预测一致合计 |
|---|---:|---:|---:|---:|---:|---:|
| [iOS 16.0 · iPhone 14 Pro](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-16.0-review.html) | 20/20 | 47/47 | 20/22 | 12/12 | 11/13 | 43/47 |
| [iOS 26.5 · iPhone 17 Pro](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-26.5-review.html) | 20/20 | 47/47 | 22/22 | 12/12 | 12/13 | 46/47 |

本轮使用 macOS 26.5 和 Xcode 26.6，最低部署目标为 iOS 15.0。两版首个原生标签的截图矩形与挂载点在普通布局下完全一致，旋转缩放后最大偏差 1 px。iOS 16.0 在两侧各露出 6 pt 的按钮边缘各点击一次，均无新增回调。长按优先组合中的轻点也无新增回调。两版都预测子视图纵拖与父列表滚动同时发生，16.0 仅滚动列表，26.5 仅触发子视图回调。从普通行起手时两版均能滚动。局部剩余区域用于选择候选点，实际接收者以独立输入记录为准。

## 设备隔离、生命周期与 UIKit 验收

在同一台 Mac 上依次运行各组验收。每组使用独立的守护进程，SDK 同一时刻只接受一个会话。

- [设备隔离](../../e2e/ios/isolation.e2e.ts) 需要两台已启动的 iOS 模拟器和一台已安装 Android Debug demo 的设备。验证缺少 adb、同一应用跨设备运行、同机切换应用、锁冲突、命令队列、重复发现和连接断开后的引用归属。
- [快照生命周期](../../e2e/ios/lifecycle.e2e.ts) 在测试宿主内切换文字、焦点、开关和滚动位置，核对刷新、排队取消、采集中取消、超时、后台恢复与进程重建。退到后台后挂起宿主 16 秒，跨过一次心跳间隔和超时。验证原记录可展开和搜索，限定应用的输入被拒绝，后台完整刷新返回 `APP_NOT_FOREGROUND`，原引用在后台和恢复前台后均可用。另验证采集请求发出后取消或超时会作废旧引用。
- [窗口与页面](../../e2e/ios/pages.e2e.ts) 覆盖窗口原点和层级、同级窗口切换、导航与标签页、模态弹窗和无可见窗口。应用仍处于前台但所有窗口隐藏时，SDK 收到采集请求后返回 `APP_NOT_FOREGROUND`，旧引用失效。支持分屏的 iPad 可额外设置 `MUSE_IOS_MULTISCENE=1`，验证同时存在两个前台场景时返回 `AMBIGUOUS`。
- [控件与虚拟节点](../../e2e/ios/controls.e2e.ts) 核对文字与无障碍属性、密码隐藏、状态与动作归属、嵌套虚拟节点的去重和引用展开，并检查采集未触发整表加载。
- [几何与裁剪](../../e2e/ios/geometry.e2e.ts) 需要 ImageMagick 的 `magick` 命令。脚本在初始、滚动后和横屏三个状态下对照模拟器截图，核对像素坐标、嵌套裁剪、视口外方向、压缩计数和列表复用。

```sh
pnpm e2e ios --device "$UDID" --second-device "$OTHER_UDID" --android-device "$SERIAL" --suite isolation
pnpm e2e ios --device "$UDID" --suite lifecycle
pnpm e2e ios --device "$UDID" --suite pages
pnpm e2e ios --device "$UDID" --suite controls
pnpm e2e ios --device "$UDID" --suite geometry
MUSE_IOS_MULTISCENE=1 pnpm e2e ios --device "$IPAD_UDID" --suite pages
```

## 性能与交付验收

先运行 `pnpm run check` 构建 CLI、检查生成协议和 TypeScript。在同一台 Mac 上依次选择 iOS 16.0 和 26.5 的 iPhone 模拟器，运行[性能脚本](../../e2e/ios/performance.py)。脚本用 `lsof` 核对宿主进程的 TCP 监听状态，执行期间不要切换前台应用。

```sh
MUSE_IOS_SIMULATOR="<UDID>" python3 -B e2e/ios/performance.py
```

[性能宿主](../../demos/ios/Sources/Host/Performance.swift)单独启用 `MOBILEUSE_PERFORMANCE`，通过标准输出记录采集、编码和内存数据。快照仍由 `muse tree --format json` 经正式 RPC 取得。脚本按设备将逐次记录写入 `e2e/ios/.build/performance/<UDID>/results.json`。包体对照使用未加计时的 UIKit、SwiftUI 和混排宿主。最低版本编译、各版本运行覆盖、测量口径和原始数据见[交付记录](../research/ios-performance.md)。
