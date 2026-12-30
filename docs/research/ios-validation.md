# iOS SDK 验证记录

已有 App 的接入和首次快照见 [iOS 接入指南](../../sdk/ios/README.md)。以下记录来自 iOS 16.0 和 26.5 上的[示例应用](../../demos/ios/)。iOS 15.0 仅验证了最低部署版本编译。

## 普通 Xcode 工程接入验证

按[接入指南](../../sdk/ios/README.md)在独立的单 target Swift App 验证。环境为 Apple Silicon、Xcode 26.6、iOS 26.5 模拟器，部署目标 iOS 15.0。页面同时包含 SwiftUI `Text` 和通过 `UIViewRepresentable` 挂载的 `UILabel`。应用源码没有导入 SDK。

- Debug 冷启动后，`apps` 返回与启动进程一致的 PID 和 `ui` 模块。用 `tree` 核对两个控件，再用 `find` 重新查询，核对同一文字节点的引用。用 `xcrun nm` 检查 App 主程序或 Xcode 生成的 `.debug.dylib`，可见 `+[MobileUseBootstrap load]` 和 `_MobileUseSetForeground`。
- Release 模拟器与未签名的真机目标均编译通过。链接命令未包含 `libMobileUse.a`，用 `xcrun nm`、`xcrun otool -L` 和 `strings` 检查主程序，未发现 SDK 符号、依赖或 `SWIFTUI_VIEW_DEBUG`。模拟器冷启动 Release 后，`apps` 中没有该应用。

## 自动初始化验收

当时为纯 UIKit、SwiftUI App 和混排宿主分别构建同源 Debug 对照版、Release 版与接入 SDK 的 Debug 版。核对部署版本、符号和依赖后，安装并冷启动接入版。独立测试代码在入口执行前读取记录配置，在应用激活时检查已挂载宿主的调试根。默认情况下 UIKit 页面没有 SwiftUI 调试根，SwiftUI 与混排页面应存在调试根。额外一次启动验证宿主预设的记录配置。

## 应用会话与快照验收

实验使用独立的 `MOBILEUSE_HOME`，在指定模拟器安装并依次启动 UIKit 和 SwiftUI 宿主，核对应用与进程归属、重复发现、心跳、端口冲突及退出后的会话清理。宿主不链接自动初始化验收的观察代码。

- UIKit 页面加锁后依次执行 `tree`、`find --id save`，再分别按按钮和页面引用执行 `tree @ref`。四次查询各有独立的 `snapshotId` 和 `snapshotPath`。同一按钮沿用原引用，首次采集的文件内容不变。
- SwiftUI 页面冷启动后，`find Save --exact` 重新采集，核对所有精确匹配的引用，包括两个同名文字节点和无障碍标签为 `Save` 的节点。再用 `find --id save` 定位禁用按钮，执行 `tree @ref --full --format json`，将返回的子树与这次 `tree @ref` 保存的完整 JSON 逐项比对。

SDK 默认使用 `SWIFTUI_VIEW_DEBUG=511`，保留宿主预设值。早期依赖绘制项或布局对象时，掩码 `63` 下的按钮可见但无法复核身份。接入 [AttributeGraph](swiftui-attributegraph.md#正式接入验收) 后，预设为 `63` 并冷启动，禁用按钮可以按引用展开。可用按钮没有源码标记时 `locate` 返回 `unavailable`，`tap` 返回 `delivery=sent`，静态页差异为空。

下表中的预设值用于在本次验收的运行时上复现采集错误，含义随 SwiftUI 内部实现而变。

| 预设值 | 场景 | `tree` 错误码 | 退出码 |
|---|---|---|---|
| `0` | 缺少调试记录 | `UNSUPPORTED` | 6 |
| `31` | 缺少环境信息 | `UNSUPPORTED` | 6 |
| `55` | 布局字段不全 | `UNSUPPORTED` | 6 |
| `35` | 无法合并布局 | `INTERNAL` | 1 |

## 双向混排验收

示例在 UIKit 页面嵌入多个 SwiftUI 宿主，再通过原生控制器嵌套独立宿主。分别按页面和按钮引用查询当前子树，核对原生输入、开关、滚动、嵌套动作以及[同位置控件的关联证据](../architecture/ui-snapshot.md#swiftui)。宿主更新后，用原引用核对输入框从 `Draft` 变为 `Edited`、开关从关闭变为开启。宿主恢复后再核对两者的初始值。守护进程退出后，脚本通过 `lsof` 定位测试进程自己的监听端口，另发一次 `ui.getTree` 核对 `maxLocalId`。关闭调试记录后，`tree` 和按纯 UIKit 标识执行的 `find` 都应返回 `UNSUPPORTED`。

## SwiftUI 布局与滚动验收

实验对照初始、滚动后、宿主旋转 5° 并沿横轴缩放至 75% 三个状态，核对[布局来源](../architecture/ui-snapshot.md#swiftui)、截图中的文字与原生标签、部分裁剪、缓存行、压缩视图和视口外引用。随后分别执行 `find Clipped --exact` 和 `tree @ref`，核对重新采集后同一文字节点的引用及其子树。

## 遮挡验收

启动带偏移窗口的混排应用，分别采集初始、显示模态窗口、恢复页面三个状态。每次采集后按引用查询目标和遮挡者，核对 [JSON 遮挡证据](../architecture/ui-snapshot.md#ios-遮挡证据)、引用归属与像素换算。覆盖透明视图、ZStack 声明顺序与层级反转、穿透、输入框提示、滚动裁剪、局部和联合覆盖、孔洞与窄边。

## 路径和手势验收

两个系统版本使用同一份 [Demo](../../demos/ios/Sources/Host/Demo.swift) 的启动参数选择场景。通过实际 `mobileuse` 输入，读取控件回调与列表位移。形状通过 Core Graphics 核对路径、填充规则和滚动视口裁剪。

## 双版本快照报告

[历史报告](tree-output.md#离线对照)记录了[10 个布局与状态场景](../../demos/ios/Sources/Host/Review.swift)和 [5 个交互场景](../../demos/ios/Sources/Host/Interactions.swift)。五个场景在同一进程内分别记录操作前后的快照。每个状态的 YAML 和完整 JSON 来自同一次 `tree`。搜索和按引用展开各自重新采集，核对引用和子树，并检查报告所用的原始 JSON 未被改写。交互场景在发送前确定点位与预期，发送后核对控件新增的回调。操作使用全屏 px，报告按屏幕比例折算为 pt。

### 历史 XCUITest 对照

下表记录了未链接 SDK 的同源 App 实际接收的输入及其与快照预测的差异。

| 离线报告 | 快照 | 独立输入记录 | 遮挡点击一致 | 自定义路径一致 | 手势一致 | 预测一致合计 |
|---|---:|---:|---:|---:|---:|---:|
| iOS 16.0 · iPhone 14 Pro | 20/20 | 47/47 | 20/22 | 12/12 | 11/13 | 43/47 |
| iOS 26.5 · iPhone 17 Pro | 20/20 | 47/47 | 22/22 | 12/12 | 12/13 | 46/47 |

本轮使用 macOS 26.5 和 Xcode 26.6，最低部署目标为 iOS 15.0。两版首个原生标签的截图矩形与挂载点在普通布局下完全一致，旋转缩放后最大偏差 1 px。iOS 16.0 在两侧各露出 6 pt 的按钮边缘各点击一次，均无新增回调。长按优先组合中的轻点也无新增回调。两版都预测子视图纵拖与父列表滚动同时发生，16.0 仅滚动列表，26.5 仅触发子视图回调。从普通行起手时两版均能滚动。局部剩余区域用于选择候选点，实际接收者以独立输入记录为准。

## 设备隔离、生命周期与 UIKit 验收

各组实验在同一台 Mac 上依次完成。每组使用独立的守护进程，SDK 同一时刻只接受一个会话。

- **设备隔离。** 使用两台已启动的 iOS 模拟器和一台已安装 Android Debug demo 的设备。验证缺少 adb、同一应用跨设备运行、同机切换应用、锁冲突、命令队列、重复发现和连接断开后的引用归属。
- **引用生命周期。** 先用 `find` 取得输入框引用，再执行 `tree`。切换文字、焦点、开关和滚动位置后，用原引用读到的文字从 `Draft` 变为 `Edited`。排队取消、采集中取消和超时均保留原绑定。应用退到后台并挂起 16 秒后，`tree`、`tree @ref` 和 `find` 均返回 `APP_NOT_FOREGROUND`，限定应用的输入未发送。恢复前台后可继续使用原引用，重启应用后旧引用返回 `STALE_REF`。
- **窗口与页面。** 覆盖窗口原点和层级、同级窗口切换、导航与标签页、模态弹窗和无可见窗口。应用仍处于前台但所有窗口隐藏时，`tree` 和 `tree @ref` 均返回 `APP_NOT_FOREGROUND`。窗口重新显示后，同一页面保留原引用。在支持分屏的 iPad 上还可核对同时存在两个前台场景时返回 `AMBIGUOUS`。
- **控件与虚拟节点。** 核对文字与无障碍属性、密码隐藏、状态与动作归属、嵌套虚拟节点的去重和引用展开，并检查采集未触发整表加载。
- **几何与裁剪。** 实验使用 ImageMagick，在初始、滚动后和横屏三个状态下对照模拟器截图，核对像素坐标、嵌套裁剪、视口外方向、压缩计数和列表复用。

## 性能与交付验收

[性能宿主](../../demos/ios/Sources/Host/Performance.swift)单独启用 `MOBILEUSE_PERFORMANCE`，通过标准输出记录采集、编码和内存数据。快照仍由 `mobileuse tree --format json` 经正式 RPC 取得。包体对照使用未加计时的 UIKit、SwiftUI 和混排宿主。最低版本编译、各版本运行覆盖、测量口径和原始数据见[交付记录](../research/ios-performance.md)。
