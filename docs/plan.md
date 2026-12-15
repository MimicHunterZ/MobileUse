# MobileUse 里程碑与进度

> 架构设计单一真源见 [architecture.md](architecture.md)，CLI 规范见 [cli.md](cli.md)，[UI 快照架构](architecture/ui-snapshot.md)与 [tree 命令契约](commands/tree.md)分别记录采集机制和对外行为。本文独立记录各里程碑范围、任务拆分与当前进度。

## 总览

| 里程碑 | 状态 | 验收目标 |
|---|---|---|
| **M0 骨架** | 已完成 | monorepo、协议 schema + 三端 codegen、`packages/rpc`、CI，三端生成类型可编译 |
| **M1 Android View 只读** | 已完成 | demo App 跑通「加锁 → 看树 → 子树 → 搜索」，`e2e/` 结构断言通过 |
| **M1.2 Android 多框架混排与 Compose 只读** | 已完成 | `NodeProvider` 混排 SPI 完备 + `mobileuse-compose` 落地；View ↔ Compose 双向混排 demo 与 `e2e/` 通过 |
| **M1.5 Android 点击** | 未开始 | demo App 跑通「加锁 → 看树 → 搜索 → 点击」，含 `via` / `hit` 与交互后 `@ref` 失效 |
| **M2 Android 完整** | 未开始 | 覆盖截图、属性、断言、diff、原生对象探针、源码定位、动态日志断点与设备命令 |
| **M3 iOS** | [模拟器只读快照已验收](https://github.com/MimicHunterZ/MobileUse/issues/12) | UIKit、SwiftUI 和混排页面已通过双版本验收，交互和真机管理待实施 |
| **Flutter 只读** | Android 与 iOS 模拟器单插件接入 | 纯 Flutter 与内嵌 `PlatformView` 页面的 `tree` 输出带 `bounds` / `actions` / `blocked`，Android 与 iOS（16.0 / 26.5）端到端验收通过 |

---

## M0 骨架（已完成）

- [x] pnpm workspace + TypeScript / tsdown / vitest / Biome 工具链
- [x] `protocol/schema`（TypeBox 单一真源）+ 自研 Kotlin / Swift 零依赖 codegen（含 `codegen:check`）
- [x] `packages/protocol`（TS 类型 + 运行时校验）与 `packages/rpc`（4 字节长度分帧、心跳、超时、取消、统一错误码）
- [x] Android Gradle 多模块骨架（`mobileuse-protocol` / `mobileuse-core` / `mobileuse-sdk` / `demo-app`）
- [x] iOS SPM target 骨架（`MobileUseProtocol` / `MobileUseCore` / `MobileUseRuntime` / `MobileUseUIKit` / `MobileUse`）
- [x] GitHub Actions CI

---

## M1 Android 只读（已完成）

### 已完成
- [x] **协议与三端契约**：`RawNode`（文本字段分离 + `testId`）、`PageNode`、`UiGetTreeParams`（早期的 `keepRefs` 已在 M1.2 移除）、`STALE_REF`、`DaemonMethod` / `SdkMethod` 统一入 schema
- [x] **Android SDK 内核**：`LocalSocketTransport`（abstract socket + uid 校验 + 单会话抢占）、`RpcRouter`、`ForegroundTracker`、`MainThread`、`ScreenHelper`、`NodeRegistry`（快照内 identity 弱引用双表 + 虚拟句柄去重）、ServiceLoader 自动发现 `MobileUseModule` / `NodeProvider` / `NodeAdapter`
- [x] **Android `ui.getTree` 采集**：
  - `WindowRoots`（`WindowManagerGlobal.mViews` + 可见窗口过滤 + 降级 `ActivityLifecycleCallbacks` + 模态窗口判定）
  - `ViewProvider`（三态可见性 `hidden` / `offscreen` / `blocked`、内置 View 描述器、`NodeAdapter` 类继承/接口匹配与虚拟子节点、外部 `NodeProvider` 委派）
  - `A11ySupport`（普通 View 无障碍语义兜底 + `AccessibilityNodeProvider` 虚拟子树展开）
  - `PageCollector`（Activity + AndroidX Fragment 页面层级，与 View 树共享 `NodeRegistry`）
- [x] **`mused` 核心**：
  - `AdbBackend`（`adb track-devices -l` 实时设备监听 + 精准清理 `localabstract:mobileuse_*`）
  - `AppLink`（按需扫描 `/proc/net/unix`、单向心跳 `ping`/`pong`）
  - `LockManager`（设备锁、续期、TTL、串行队列、`DEVICE_BUSY`）
  - `RefSpace`（按 App 全局递增 `@ref`、旧快照 `STALE_REF`、越界 `NOT_FOUND`）
  - `tree-service`（单遍后序压缩、`--full` / `--depth`、裸 YAML 1.2 与 JSON + `counters` 输出、初版环形缓存，M1.2 已改为单份）
  - `find`（完整树多条件 AND 搜索）
- [x] **CLI**：`daemon status|stop`、`devices`、`apps`、`lock` / `unlock` / `locks`、`tree`、`find`，统一 JSON 信封与退出码映射
- [x] M1 阶段通过 `pnpm run check`（当时包含 28 项 TypeScript 测试）、Android 与 Swift 编译和单元测试，以及 [Android 设备端到端测试](../e2e/android.test.ts)。

### M1 收尾记录
- [x] `tree` CR 修复项：`tree @ref` 支持外部 `NodeProvider` 挂载点、虚拟节点与页面节点（M1.2 起直接读取冻结快照）；`modalBlocker` 透传到下层子树；多 App 按需扫描触发条件；`origin` 切换挂载点判定；JSON `screen` 与 `bounds` 单位统一；裁剪与遮挡推断（`z` 序 + 跨父级覆盖层）；`PageCollector` 过滤不可见 Fragment；`A11ySupport` `stateDescription` 优先级；`SnapshotContext` 接入取消与单测补充
- [x] 在 API 37 模拟器上验证 `pages`、`NodeAdapter`、`NodeProvider`、`A11ySupport` 和 `tree @ref` 子树展开。
- [ ] 在 Android 真机上复核上述场景。

---

## M1.2 Android 多框架混排与 Compose 只读（已完成）

> 已在 API 37 模拟器、Compose 1.7.8 上验证。当前实现见 [UI 快照架构](architecture/ui-snapshot.md)，示例见 [Android 设备报告](../e2e/mobileuse-android-demo-review.html)。

- [x] **当前快照**：按 [ADR 0001](adr/0001-current-snapshot.md) 每个 App 仅缓存一份完整快照。由 [SnapshotStore](architecture/ui-snapshot.md#6-引用与快照生命周期) 统一管理刷新、发布、引用查询和失效，验证排队取消、采集失败和断连重连。
- [x] **快照采集与展示**：区分 `origin` 和 `source`，上报 `maxLocalId`，采集超时时拒绝发布不完整的树。已验证深层树的协议校验、完整 YAML 输出和局部展开时的页面根保留。
- [x] **多框架混排**：通过 `TraversalContext` 统一分发，使用轻量 `NodeHandle`，支持窗口排序、跨窗口遮挡、逐层坐标变换和分屏原点。
- [x] **`mobileuse-compose` 新模块**：ServiceLoader 自动发现、`ComposeProvider` 认领 `AndroidComposeView`、未合并语义树采集、轻量 `ComposeNodeHandle` 与 `AndroidView` 双向回交
- [x] **demo 与验收**：`demo-app` 增加 View ↔ Compose 双向混排页面，补齐单测与 `e2e/android.test.ts`（含 `pages`、`NodeAdapter`、`NodeProvider`、`A11ySupport`、混排与子树验收）

---

## M1.5 Android 点击（未开始）

- [ ] **协议**：`ui.getTapPoint`、`ui.observeTouchStart`、`ui.observeTouchEnd`、`ui.perform`（如需要），以及 `mused` / CLI 交互方法与参数（`@ref` / `x,y` / `--find`）
- [ ] **Android SDK**：
  - `ui.getTapPoint`：可见区域裁切（屏幕、父裁剪、上层拦截者、软键盘/WindowInsets）、最大矩形中心缩进、命中复核与网格采样、`OFFSCREEN` 方向提示
  - 触摸观察：包装 Activity/Dialog `Window.Callback` 与 `PopupDecorView`，通过 hidden API bypass 读 `ViewGroup.mFirstTouchTarget` 链定位真实消费者（支持滚动拦截更新 + 超时自动撤销 + 失败降级 `inferred: true`）
- [ ] **`mused`**：
  - `InputRouter` + `AdbInputBackend`（坐标换算、`via` / `hit` 上报、`TAP_MISSED` / `NOT_DELIVERED` / `OFFSCREEN`）
  - 交互成功后调用 `SnapshotStore.invalidate(connection)` 作废当前快照，后续使用旧 `@ref` 返回 `STALE_REF`
- [ ] **CLI**：`tap`（及按需扩展 `longpress` / `swipe` / `type` / `key`）
- [ ] **验收**：demo App 跑通「加锁 → 看树 → 搜索 → 点击」含命中观察、遮挡 `TAP_MISSED`、`OFFSCREEN` 与交互后 `STALE_REF` 的 `e2e/` 测试

---

## M2 Android 完整（未开始）

- [ ] **Compose 交互与定位补齐**：Compose 语义 bounds 触摸推断（`inferred: true`）、`perform(setText)` 与 `SourceInformation`
- [ ] **看与验命令**：
  - `muse props <@ref>`（`ui.getNodes`，完整属性 + 统一物理像素 `bounds` + `ext`）
  - `muse screenshot [-o file]`（设备侧全屏截图落盘与滚动清理、`FLAG_SECURE` 明确报错）
  - `muse assert`（多条件 AND、`--exists` / `--gone`、`--wait` 轮询）
  - `muse diff`（先确定比较范围、基线来源、节点匹配规则与命令参数）
- [ ] **完整交互命令**：`longpress`、`swipe`、`type`（SDK 语义 `perform(setText)` 支持中文 + 焦点回退）、`key`
- [ ] **深入能力**：
  - 原生对象探针与锚点（纯 Kotlin 反射 `inspect` / `set` / `call`、跨轮次对象句柄、`Proxy` 回调与 `resolveRef` 锚点，放弃内嵌 JS 引擎，见 [ADR 0008](adr/0008-drop-embedded-js-engine.md) 与 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34)）
  - `source` 分级定位（免插件基础层：层级归属 + Compose `SourceInformation` + View 布局资源；可选 Debug ASM 插件按需跟进，见 [#6](https://github.com/MimicHunterZ/MobileUse/issues/6)、[#7](https://github.com/MimicHunterZ/MobileUse/issues/7)、[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)）与 `muse locate`
  - `mused` 托管的自动放行断点（Android JDWP 单线程短挂起读变量并自动恢复、命中上限与超时 `detach`，见 [ADR 0009](adr/0009-mused-managed-native-debugging.md) 与 [#36](https://github.com/MimicHunterZ/MobileUse/issues/36)）
  - `muse call <module.method>` 通用扩展透传与运行态事件流（见 [#35](https://github.com/MimicHunterZ/MobileUse/issues/35)）
- [ ] **设备与环境命令**：`install`、`open [--restart]`、`pull`、`logs [-f]`（绕过锁串行队列的 NDJSON 流）、`doctor`
- [ ] **验收**：Android 完整命令与 Compose demo 金样 `e2e/` 通过

---

## M3 iOS（实施中）

### 模拟器只读快照

[规格与依赖关系 #12](https://github.com/MimicHunterZ/MobileUse/issues/12) 以真实 `muse` CLI、`mused` 和普通启动的 Debug App 为验收入口。iOS 16.0 主验收，26.5 回归。SDK 最低部署目标保持 15.0，模拟器与真机目标编译、实际运行覆盖分别记录。

| 阶段 | 子任务 |
|---|---|
| 正式连接与首份快照 | [模拟器发现 #13](https://github.com/MimicHunterZ/MobileUse/issues/13)、[Debug 自动接入 #14](https://github.com/MimicHunterZ/MobileUse/issues/14)、[RPC 与应用发现 #15](https://github.com/MimicHunterZ/MobileUse/issues/15)、[纯 UIKit 冻结快照 #16](https://github.com/MimicHunterZ/MobileUse/issues/16) |
| UIKit 与快照生命周期 | [设备隔离 #17](https://github.com/MimicHunterZ/MobileUse/issues/17)、[刷新与恢复 #18](https://github.com/MimicHunterZ/MobileUse/issues/18)、[窗口与页面 #19](https://github.com/MimicHunterZ/MobileUse/issues/19)、[控件与虚拟节点 #20](https://github.com/MimicHunterZ/MobileUse/issues/20)、[几何与裁剪 #21](https://github.com/MimicHunterZ/MobileUse/issues/21) |
| SwiftUI 与双向混排 | [调试树与语义 #22](https://github.com/MimicHunterZ/MobileUse/issues/22)、[混排与动作归属 #23](https://github.com/MimicHunterZ/MobileUse/issues/23)、[布局与滚动 #24](https://github.com/MimicHunterZ/MobileUse/issues/24) |
| 遮挡与手势证据 | [遮挡判断 #25](https://github.com/MimicHunterZ/MobileUse/issues/25)、[路径与手势 #26](https://github.com/MimicHunterZ/MobileUse/issues/26) |
| 交付验收 | [双版本回归与独立对照 #27](https://github.com/MimicHunterZ/MobileUse/issues/27)、[性能、兼容性与交付 #28](https://github.com/MimicHunterZ/MobileUse/issues/28) |

已在 iOS 16.0 和 26.5 模拟器通过 #13–#16 的首轮验收。通过[会话脚本](../e2e/ios/session.py)普通启动纯 UIKit 应用，依次执行 `devices`、`apps`、`lock`、`tree`、`find`、`tree @ref --full` 和 `unlock`。通过搜索结果和页面引用展开同一份冻结快照，核对 `snapshotId`、`snapshotPath`、完整 JSON 和压缩视图。

[设备隔离与 UIKit 验收](research/ios-validation.md#设备隔离生命周期与-uikit-验收)覆盖两台 iOS 模拟器与 Android 设备并存，同机多应用通过切换前台验证隔离（#17）。iOS 16.0 和 26.5 均通过快照生命周期、窗口与页面、控件与虚拟节点、几何与裁剪验收（#18–#21）。其中 #19 的双前台场景在 iPadOS 16 分屏下验证了 `AMBIGUOUS`，iPadOS 26.5 使用默认全屏模式。

iOS 16.0 和 26.5 的 iPhone 模拟器均通过 [SwiftUI 调试树与语义验收](research/ios-validation.md#应用会话与快照验收)（#22），覆盖冷启动、同名文字搜索、禁用按钮的引用展开以及调试记录、环境与布局异常。两版均已通过 [UIKit 与 SwiftUI 双向混排验收](research/ios-validation.md#双向混排验收)（#23），覆盖多宿主、同位置关联与歧义、嵌套动作、状态恢复和深层子树展开。两版均通过 [SwiftUI 布局与滚动验收](research/ios-validation.md#swiftui-布局与滚动验收)（#24），覆盖布局来源、懒加载、视口裁剪及宿主旋转缩放后的文字和原生标签位置。

两版 iPhone 模拟器均通过 [UIKit 与 SwiftUI 遮挡验收](research/ios-validation.md#遮挡验收)（#25），覆盖窗口局部命中、跨窗口模态、同宿主声明顺序与层级、穿透、提示文字、矩形联合覆盖及剩余区域。

[路径和手势验收](research/ios-validation.md#路径和手势验收)（#26）已在 Xcode 26.6 的 iPhone 14 Pro（iOS 16.0）和 iPhone 17 Pro（iOS 26.5）模拟器完成。两版各采集 5 份普通启动快照，9 条手势声明的优先级、掩码、组合和距离均符合样例。两版自定义路径均为 12/12，双椭圆中心在奇偶填充时命中底层，非零填充时命中上层。裁剪页另核对宽 240 pt 的菱形只露出左侧 120 pt 时的路径与视口。

独立同源应用各执行 47 次输入，iOS 16.0 有 43 次与预测一致，26.5 有 46 次。16.0 的两次窄边点击和长按优先组合中的轻点均无新增回调。子视图纵拖时，16.0 仅列表滚动，首项 y 从 621.2 pt 移至 334.5 pt，26.5 仅触发子视图回调，首项保持 633.5 pt。两版从普通行纵拖均滚动。

[双版本报告](research/ios-validation.md#双版本快照报告)（#27）保留 40 份快照和 94 条输入对照。[交付验收](research/ios-performance.md)（#28）记录模拟器采集与持续渲染开销、包体、Release 隔离、最低版本编译、多设备与异常恢复、Android 回归。iOS 15.0 仅完成模拟器及真机目标编译。后续已完成核心节点 SPI 重构，`MobileUseCore` 对齐 Android 落地 `NodeRegistry`、`NodeHandle`、`SnapshotContext`、`TraversalContext`、`NodeProvider` 与 `NodeAdapter`，`SwiftUIProvider` 拆分为解析模型、外部挂载表与冻结器接入 SPI，供后续 iOS Flutter 复用。

原型保留在本地分支 `codex/swiftui-snapshot-prototype`。通过 `git show e388be0:docs/research/ios-ui-snapshot.md` 查阅跨版本调研记录。原型使用通知和临时文件，正式 SDK 通过 RPC 采集。普通启动时冻结预测，之后用同源独立应用执行交互对照，单列预测与实际回调的差异。

### 后续阶段　iOS 完整能力

- [ ] `DevicectlBackend`（iOS 17+ 真机管理）、`UsbmuxBackend`（端口段探测与转发）及 `SimctlBackend` 实时日志。
- [ ] `ui.getTapPoint`、触摸观察和 `perform(setText)`。模拟器对照 IndigoHID 桥、`idb_companion` 与 `WdaBackend`。部分遮挡和实际命中见 [#11](https://github.com/MimicHunterZ/MobileUse/issues/11)。
- [ ] 轻量结构定位、UIKit KVC 与对象指针锚点、`UIApplication.sendEvent(_:)` 触摸观察（放弃内嵌 JSC + ObjC 全量脚本桥，见 [ADR 0008](adr/0008-drop-embedded-js-engine.md) 与 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34)）；setter swizzle、backtrace 与 `Symbolicator`（`imageUUID` + `loadAddress` → `atos`）降为低优先级可选（见 [#35](https://github.com/MimicHunterZ/MobileUse/issues/35)）。
- [ ] `mused` 托管的 `lldb-dap` / LLDB 自动放行断点与纯 Swift 表达式求值（见 [ADR 0009](adr/0009-mused-managed-native-debugging.md) 与 [#36](https://github.com/MimicHunterZ/MobileUse/issues/36)）。
- [ ] 模拟器和真机跑通 M1/M2 同等命令并补充端到端验收。

---

## Flutter 只读（Android 与 iOS 模拟器单插件接入）

见 [Flutter 快照架构](architecture/flutter.md) 和[单插件接入验证](research/flutter.md#7-单插件接入验证)。

- [x] Android 宿主与 Flutter 七场景原型，验证 JSON、压缩 YAML 和采集耗时（见[两轮快照原型](research/flutter.md#61-两轮快照原型)）
- [x] 完整 Element 遍历、分组和引用、双引擎 PlatformView 查找、切页重采、截图坐标对照和[滚动视口内原生子树裁剪](../e2e/mobileuse-flutter-demo-review.html#native-clip)
- [x] [输入框编辑能力和焦点](https://github.com/MimicHunterZ/MobileUse/issues/3)、[跨框架控件状态、动作归属和触摸拦截](https://github.com/MimicHunterZ/MobileUse/issues/4)
- [ ] [跨框架动态一致性](https://github.com/MimicHunterZ/MobileUse/issues/1) 和仅 Dart 热重启时的就绪状态
- [ ] 真实业务验证：主线程占用、传输量、内存和超时预算
- [x] SDK 通过 `SnapshotContext.defer` 异步采集与回填，沿用同步 `NodeProvider` 接口（Android 与 iOS）
- [x] **`mobileuse-flutter`**（Kotlin 半边）：认领 `FlutterView`、坐标换算、`PlatformView` 回交
- [x] **`sdk/flutter/` pub 包 `mobileuse_flutter`**（Dart 半边 + iOS SwiftPM / CocoaPods 桥接）：完整 Element 树 + RenderObject 几何（支持 `px` / `pt`）+ `hitTestInView` 遮挡 + 语义字段 + `RenderAndroidView` / `RenderUiKitView` 识别
- [x] 纯 Flutter 与内嵌 `PlatformView` 页面设备验收（Android 与 iOS 16.0 / 26.5 模拟器，覆盖 SwiftPM 与 CocoaPods，见 [e2e/flutter/ios.py](../e2e/flutter/ios.py)）
- [x] 单插件依赖接入，宿主业务代码与 `Podfile` 零修改（含 Add-to-App Flutter Module CocoaPods 构建）
- [x] 启动时机、多引擎及重建验收（Android 与 iOS 16.0 / 26.5 模拟器）
- [x] Android Debug 与 Release 产物隔离验收
- [ ] iOS Release 依赖过滤与[插件对外发布改造](https://github.com/MimicHunterZ/MobileUse/issues/30)
- [ ] 源码定位（Widget `CreationLocation`）与 `mused` 侧 Dart VM Service 查改、动态日志断点及 HTTP timeline 联动（见 [ADR 0008](adr/0008-drop-embedded-js-engine.md)、[ADR 0009](adr/0009-mused-managed-native-debugging.md) 与 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34)–[#36](https://github.com/MimicHunterZ/MobileUse/issues/36)）

---

## 后续阶段的设计依据

以下为 M1.5 至 M3 的候选设计。v1 主线覆盖交互操控、断言、快照差异、源码定位、原生对象探针与由 `mused` 托管的自动放行断点（放弃内嵌 JS 引擎，见 [ADR 0008](adr/0008-drop-embedded-js-engine.md)、[ADR 0009](adr/0009-mused-managed-native-debugging.md)）。原生代码热执行与免全量编译 UI 预览列为后续增强（见 [ADR 0010](adr/0010-native-hot-execution-over-script-preview.md) 与 [#37](https://github.com/MimicHunterZ/MobileUse/issues/37)）。实时控制、视频与录屏、页面订阅和 WebView（见 [#33](https://github.com/MimicHunterZ/MobileUse/issues/33)）留作扩展。SwiftUI 只读快照纳入 M3。已实现的模块和方法见[系统架构](architecture.md)。

<details>
<summary>交互路由、触摸观察与命中判断</summary>

### InputRouter 与 InputBackend

```mermaid
flowchart LR
  CLI["muse tap / type / swipe / key"] --> IR["InputRouter"]
  IR --> DEV["设备输入：adb / SimHID / WDA"]
  IR --> SEM["语义动作：节点的 perform（经 SDK）"]
  IR -.->|"以后"| INAPP["App 内合成触摸（iOS 真机）"]
```

- **意图**（与平台无关）：`tap{node|point}`、`longPress`、`swipe`、`type{text, node?}`、`key{HOME|BACK|…}`。
- **InputBackend 声明能力**：支持哪些意图、是否接受节点、能否操作系统 UI。
- **选择策略**：
  - `tap`、`longPress`、`swipe`、`key` 走设备级真实手势注入，尽量模拟真实用户：
    - Android：`[adb]`
    - iOS 真机：`[WDA]`（真机无法绕开签名/XCTest 限制）
    - iOS 模拟器：优先验证**无 WDA 模拟器 HID 注入**（M3 选型，如 IndigoHID 桥或 `idb_companion`；因 `xcrun simctl` 本身无点击命令），不支持时回退 `[WDA]`
  - `type` 带目标节点时优先走 **SDK 语义 `perform(setText)`**（先聚焦目标节点再写入，解决 Android `adb input text` 不支持中文与难以可靠替换文本的问题；iOS 写入后补发 `.editingChanged` 与 `textDidChangeNotification`）；不带目标节点时 `perform(setText)` 省略 `nodeId` 写入当前焦点节点，不在 App 内再退回设备键盘输入。
  - 以后加 iOS 真机 App 内合成触摸，只需新增 InputBackend 并调整优先级链配置。
- **坐标约定与换算只在 InputRouter 做**：
  - Agent 主路径始终用 `@ref` / `--find` 操作，正常节点树输出不包含坐标，Agent 无需关心坐标单位。
  - 仅在节点树缺失时的兜底坐标输入（`muse tap x,y` 等）及 `props` 的 `bounds` 对外统一为**全屏截图物理像素**（与 `muse screenshot` 一致，抹平 Android px 与 iOS pt 差异）。
  - SDK 内部上报 `tapPoint` / `bounds` 时附带原生单位（Android `px` / iOS `pt`）与实时屏幕参数，`InputRouter` 统一换算为目标后端坐标（`adb` px / `WDA` & 模拟器 pt）。
- 结果携带 `via`（如 `adb` / `simhid` / `wda` / `sdk`），说明实际由谁执行。

#### 可点位置 `tapPoint`

按节点操作时，不固定点中心，由 `InputRouter` 向 SDK 调用 `ui.getTapPoint` 按需计算一个真正可点的位置（附带实时屏幕与窗口参数）：

1. 可见区域 = 节点 bounds ∩ 屏幕 ∩ 各级父节点的裁剪区域，再减去上层会拦截触摸的区域：模态窗口、层级更高且消费触摸的节点、软键盘、系统栏（WindowInsets / iOS 通过 `UIKeyboardWillChangeFrameNotification` 维护的键盘 frame）。
2. 在剩余区域中取最大矩形的中心，并向内缩进几个像素，避开边缘。
3. 用命中测试复核该点（iOS 按 zOrder 从高到低遍历全部可见窗口调用 `hitTest` 精确复核；Android 推断）；不通过就退回到网格采样。
4. 节点完全在屏幕外时返回 `OFFSCREEN`，并给出滑动方向提示；这个坐标在屏幕上不存在，用户也点不到。

#### 实际命中观察

触摸类交互不做预判拦截：由 `InputRouter` 在注入手势前后分别调用 `ui.observeTouchStart` / `ui.observeTouchEnd`，中间照常注入设备手势，由 SDK 旁听触摸分发并报告**实际接收者**。

| 平台 | 观察方式 |
|---|---|
| iOS | swizzle `UIApplication.sendEvent(_:)`，读 `UITouch.view` 及 `UITouch.gestureRecognizers`（覆盖 `UIScrollView` 滑动与手势接管） |
| Android View | 监听全部窗口（Activity / Dialog 包装 `Window.Callback`，`PopupWindow` 代理 `PopupDecorView` 触摸分发）；debug 构建内复用成熟纯 Java hidden API bypass 库（如 `AndroidHiddenApiBypass`，无 native `.so`、不手写 Unsafe）读取 `ViewGroup.mFirstTouchTarget` 链定位真实消费者；若极端 ROM 反射失效，自动降级为坐标命中推断并标记 `inferred: true` |
| Compose | 无公开 `hitTest` API，M2 在 `AndroidComposeView` 内基于语义树 bounds 推断（标记 `inferred: true`） |

- 按下（`ACTION_DOWN` / `.began`）时登记初始接收者（防止点击后页面跳转、节点立即销毁）；若在 `ACTION_MOVE` 阶段被父级滚动容器通过 `onInterceptTouchEvent` 接管（`mFirstTouchTarget` 清空），更新记录为实际拦截的滚动容器。`observeTouchStart` 在 SDK 侧自带超时自动撤销（如 5s），防止异常断连后残留监听。
- 命中目标或其子孙：成功。被其他节点接走：`TAP_MISSED`，附 `hit`。App 完全没收到触摸：`NOT_DELIVERED`，说明被系统 UI 或其他 App 拦住。
- 长按、滑动同样报告实际接收者（滑动报告接收手势的滚动容器）；输入（`type`）不走触摸分发，直接报告当前实际接收输入的焦点节点（Android `findFocus()` / iOS `firstResponder`）。

</details>

<details>
<summary>运行态调试、扩展模块与源码定位</summary>

按 [ADR 0008](adr/0008-drop-embedded-js-engine.md)、[ADR 0009](adr/0009-mused-managed-native-debugging.md) 与 [ADR 0010](adr/0010-native-hot-execution-over-script-preview.md)，运行态调试能力按三层演进，SDK 保持轻量零重依赖，重型调试协议与单文件热编译收口到 `mused`：

| 层次与模块 | 归属 | Android | iOS | Flutter | 草案 |
|---|---|---|---|---|---|
| **ui**（`getTree` / `getNodes` / `getTapPoint` / `perform` / 触摸观察） | SDK + `mused` | View、Compose、可选 Flutter 只读 | UIKit 与 SwiftUI 只读，交互另行验收 | `mobileuse_flutter` 采集与桥接 | [#6](https://github.com/MimicHunterZ/MobileUse/issues/6)、[#7](https://github.com/MimicHunterZ/MobileUse/issues/7)、[#11](https://github.com/MimicHunterZ/MobileUse/issues/11) |
| **对象探针与锚点**（第一层） | Android 在 SDK；iOS / Flutter 仅留锚点，深层走 `mused` | 纯 Kotlin 反射（`inspect` / `set` / `call`、`Proxy` 回调）+ `resolveRef` 锚点 | 轻量 UIKit KVC + 对象内存指针锚点；纯 Swift 查改走 `lldb` | Dart 采集器 `@ref` 映射 + Dart VM Service `evaluate` | [#34](https://github.com/MimicHunterZ/MobileUse/issues/34) |
| **源码定位与事件流**（第一层） | SDK 轻量记录 + `mused` 聚合 | 基础层免插件（层级归属 + Compose `SourceInformation` + 布局资源）；可选 Debug ASM 插件；事件流与设备日志 | 轻量结构定位（Class / VC / Cell / SwiftUI 根类型）；setter swizzle + dSYM 降为低优先级可选 | Widget `CreationLocation` + VM Service HTTP timeline | [#35](https://github.com/MimicHunterZ/MobileUse/issues/35) |
| **自动放行断点**（第二层） | `mused` 托管原生调试协议 | JDWP `SUSPEND_EVENT_THREAD` 读变量 + `finally resume` + 命中上限/超时 `detach`（长期可评估 JVMTI） | `lldb-dap` / LLDB `auto-continue` 断点日志 + Swift `expr` | Dart VM Service 并发断点与帧检查 | [#36](https://github.com/MimicHunterZ/MobileUse/issues/36) |
| **原生热执行与预览**（第三层，提案） | `mused` 编译 + SDK 薄加载壳 | 单文件 `kotlinc`/`javac` + `d8` → `InMemoryDexClassLoader` | 模拟器 `swiftc` → `dlopen` 与 `lldb expr` | 官方 Dart Hot Reload（SDK 零代码） | [#37](https://github.com/MimicHunterZ/MobileUse/issues/37) |

`getNodes` 与对象探针等实时读取需校验对象或虚拟节点仍有效，避免把列表复用后的新内容当作旧对象（参见 [#6](https://github.com/MimicHunterZ/MobileUse/issues/6)、[#8](https://github.com/MimicHunterZ/MobileUse/issues/8)）。跨快照身份匹配留给 `diff` 设计。宿主自定义扩展调用拟由 `app.call` 透传，`mused` 无需解释业务语义。

</details>

<details>
<summary>iOS 发现、宿主集成和快照边界</summary>

**iOS**（SPM，iOS 15+）

| target | 语言 | 内容 |
|---|---|---|
| `MobileUseCore` | Swift | Transport（Network.framework）、Router、Kernel、NodeRegistry、NodeProvider SPI |
| `MobileUseRuntime` | ObjC | `+load` 自启、ObjC runtime 桥、swizzle、backtrace；以后的私有 API |
| `MobileUseUIKit` | Swift | UIKitProvider、SwiftUI 宿主识别与子树回挂 |
| `MobileUse` | Swift | 聚合 product：core + UIKit + ui / source 模块 |

宿主接入：只在 Debug 配置链接 `MobileUse`。

- 真机用 usbmux 探测约定的本地端口段。模拟器采用 Network.framework 回环监听协议定义的端口区间 `27100–27119`，按本机端点去重，握手后核对 `simulatorUdid` 与 `launchctl` 进程信息再登记设备与进程。App 恢复时重建监听，验证单向心跳和重连。
- 模拟器面向 iOS 15+，真机管理面向 iOS 17+。设备管理、输入注入、日志和符号化按 M3 列表分工。模拟器无 WDA 方案仍需验证。
- UIKit 限定目标前台 `UIWindowScene`。按 `windowLevel` 升序采集可见窗口，按完整树契约保留可检查的已构建节点，分别判断隐藏、裁剪和视口外状态。键盘区域由 `UIKeyboardWillChangeFrameNotification` 跟踪。
- 屏幕点按窗口从上到下转换为局部坐标，调用 `hitTest(_:with:)`，区分目标视图和虚拟节点的宿主。单点命中用于查找拦截者。结合裁剪和已知拦截范围区分局部与完整覆盖，推断关系标记 `inferred: true`。
- `UIViewController` 与其子控制器写入 `pages`，`rootId` 指向对应 View。文字取 UILabel 或输入控件文本、按钮标题。占位、标签、值和标识分别取 `placeholder`、`accessibilityLabel`、`accessibilityValue` 和 `accessibilityIdentifier`。无障碍数组与动态索引接口补充虚拟节点。SwiftUI 读取已挂载宿主的调试树，版本差异隔离在 SDK 内。

</details>
