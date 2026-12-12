# MobileUse 里程碑与进度

> 架构设计单一真源见 [architecture.md](architecture.md)，CLI 规范见 [cli.md](cli.md)，`tree` 细节见 [commands/tree.md](commands/tree.md)。本文独立记录各里程碑范围、任务拆分与当前进度。

## 总览

| 里程碑 | 状态 | 验收目标 |
|---|---|---|
| **M0 骨架** | 已完成 | monorepo、协议 schema + 三端 codegen、`packages/rpc`、CI，三端生成类型可编译 |
| **M1 Android View 只读** | 已完成 | demo App 跑通「加锁 → 看树 → 子树 → 搜索」，`e2e/` 结构断言通过 |
| **M1.2 Android 多框架混排与 Compose 只读** | 进行中 | `NodeProvider` 混排 SPI 完备 + `mobileuse-compose` 落地；View ↔ Compose 双向混排 demo 与 `e2e/` 通过 |
| **M1.5 Android 点击** | 未开始 | demo App 跑通「加锁 → 看树 → 搜索 → 点击」，含 `via` / `hit` 与交互后 `@ref` 失效 |
| **M2 Android 完整** | 未开始 | 覆盖截图、属性、断言、diff、script、source 与设备命令 |
| **M3 iOS** | 未开始 | 模拟器（iOS 15+）与真机（iOS 17+）跑通 M1/M2 同等命令 |
| **Flutter 只读** | 调研完成，未排期 | 纯 Flutter 与内嵌 `PlatformView` 页面的 `tree` 输出带 `bounds` / `actions` / `blocked`，`e2e/` 通过 |

---

## M0 骨架（已完成）

- [x] pnpm workspace + TypeScript / tsdown / vitest / Biome 工具链
- [x] `protocol/schema`（TypeBox 单一真源）+ 自研 Kotlin / Swift 零依赖 codegen（含 `codegen:check`）
- [x] `packages/protocol`（TS 类型 + 运行时校验）与 `packages/rpc`（4 字节长度分帧、心跳、超时、取消、统一错误码）
- [x] Android Gradle 多模块骨架（`mobileuse-protocol` / `mobileuse-core` / `mobileuse-sdk` / `demo-app`）
- [x] iOS SPM target 骨架（`MobileUseProtocol` / `MobileUseCore` / `MobileUseRuntime` / `MobileUseUIKit` / `MobileUse`）
- [x] GitHub Actions CI

---

## M1 Android 只读（已完成，待收尾）

### 已完成
- [x] **协议与三端契约**：`RawNode`（文本字段分离 + `testId`）、`PageNode`、`UiGetTreeParams`（含 `keepRefs`）、`STALE_REF`、`DaemonMethod` / `SdkMethod` 统一入 schema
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
  - `tree-service`（单遍后序压缩、`--full` / `--depth`、裸 YAML 1.2 与 JSON + `counters` 输出、20 份环形快照缓存）
  - `find`（完整树多条件 AND 搜索）
- [x] **CLI**：`daemon status|stop`、`devices`、`apps`、`lock` / `unlock` / `locks`、`tree`、`find`，统一 JSON 信封与退出码映射
- [x] **验证与 demo**：`pnpm run check`（28 TS 单测）、Android/Swift 编译与单测、`e2e/android.test.ts` 真机/模拟器结构断言

### M1 收尾待办
- [x] `tree` CR 修复项：`tree @ref` 支持外部 `NodeProvider` 挂载点、虚拟节点与页面节点并沿父链还原上下文；`modalBlocker` 透传到下层子树；多 App 按需扫描触发条件；`origin` 切换挂载点判定；JSON `screen` 与 `bounds` 单位统一；裁剪与遮挡推断（`z` 序 + 跨父级覆盖层）；`PageCollector` 过滤不可见 Fragment；`A11ySupport` `stateDescription` 优先级；`SnapshotContext` 接入取消与单测补充
- [ ] 补齐 `e2e/android.test.ts` 对 `pages` / `NodeAdapter` / `NodeProvider` / `A11ySupport` / 子树采集的真机验收用例

---

## M1.2 Android 多框架混排与 Compose 只读（进行中）

> 目标：在进入交互层前将只读快照内核与多框架混排 SPI 底座封板，避免 M1.5 `getTapPoint` / `NodeHandle` 返工。详细架构设计以 [commands/tree.md](commands/tree.md) 为单一真源，具体修复与实施检查单见 [fix/m1.2-tree-hybrid.md](fix/m1.2-tree-hybrid.md)。

- [ ] **只读内核加固、冻结快照与多框架混排 SPI**（协议、`mobileuse-core`、`mobileuse-sdk`、`mused`、`cli`）：按 [fix/m1.2-tree-hybrid.md](fix/m1.2-tree-hybrid.md) 落地纯冻结快照（`tree @ref`/`find` 读缓存）、`origin`/`source` 拆分、`maxLocalId` 上报、无软预算截断、窗口排序与跨窗口遮挡、DFS 增量坐标与分屏原点、`TraversalContext` 统一分发与轻量 `NodeHandle`
- [ ] **`mobileuse-compose` 新模块**：ServiceLoader 自动发现、`ComposeProvider` 认领 `AndroidComposeView`、未合并语义树采集、轻量 `ComposeNodeHandle` 与 `AndroidView` 双向回交
- [ ] **demo 与验收**：`demo-app` 增加 View ↔ Compose 双向混排页面，补齐单测与 `e2e/android.test.ts`（含 `pages`、`NodeAdapter`、`NodeProvider`、`A11ySupport`、混排与子树验收）

---

## M1.5 Android 点击（未开始）

- [ ] **协议**：`ui.getTapPoint`、`ui.observeTouchStart`、`ui.observeTouchEnd`、`ui.perform`（如需要），以及 `mused` / CLI 交互方法与参数（`@ref` / `x,y` / `--find`）
- [ ] **Android SDK**：
  - `ui.getTapPoint`：可见区域裁切（屏幕、父裁剪、上层拦截者、软键盘/WindowInsets）、最大矩形中心缩进、命中复核与网格采样、`OFFSCREEN` 方向提示
  - 触摸观察：包装 Activity/Dialog `Window.Callback` 与 `PopupDecorView`，通过 hidden API bypass 读 `ViewGroup.mFirstTouchTarget` 链定位真实消费者（支持滚动拦截更新 + 超时自动撤销 + 失败降级 `inferred: true`）
- [ ] **`mused`**：
  - `InputRouter` + `AdbInputBackend`（坐标换算、`via` / `hit` 上报、`TAP_MISSED` / `NOT_DELIVERED` / `OFFSCREEN`）
  - 交互成功后自动作废当前快照（`RefSpace.invalidate()`），后续旧 `@ref` 返回 `STALE_REF`
- [ ] **CLI**：`tap`（及按需扩展 `longpress` / `swipe` / `type` / `key`）
- [ ] **验收**：demo App 跑通「加锁 → 看树 → 搜索 → 点击」含命中观察、遮挡 `TAP_MISSED`、`OFFSCREEN` 与交互后 `STALE_REF` 的 `e2e/` 测试

---

## M2 Android 完整（未开始）

- [ ] **Compose 交互与定位补齐**：Compose 语义 bounds 触摸推断（`inferred: true`）、`perform(setText)` 与 `SourceInformation`
- [ ] **看与验命令**：
  - `muse props <@ref>`（`ui.getNodes`，完整属性 + 统一物理像素 `bounds` + `ext`）
  - `muse screenshot [-o file]`（设备侧全屏截图落盘与滚动清理、`FLAG_SECURE` 明确报错）
  - `muse assert`（多条件 AND、`--exists` / `--gone`、`--wait` 轮询）
  - `muse diff <snapshotId>`（基于 SDK 内部稳定对象身份对齐两份快照）
- [ ] **完整交互命令**：`longpress`、`swipe`、`type`（SDK 语义 `perform(setText)` 支持中文 + 焦点回退）、`key`
- [ ] **深入能力**：
  - `script` 模块（Rhino 解释模式 + 指令计数超时 + `protocol/script-prelude/`）与 `muse eval`
  - `source` 模块 + `mobileuse-gradle-plugin`（debug variant ASM 插桩 + Compose `SourceInformation`）与 `muse locate`
  - `muse call <module.method>` 通用扩展透传
- [ ] **设备与环境命令**：`install`、`open [--restart]`、`pull`、`logs [-f]`（绕过锁串行队列的 NDJSON 流）、`doctor`
- [ ] **验收**：Android 完整命令与 Compose demo 金样 `e2e/` 通过

---

## M3 iOS（未开始）

- [ ] **iOS SDK**：
  - `MobileUseCore`（Swift，Network.framework 本地 loopback 监听 `27100–27119`、后台恢复重建 `NWListener`、单向心跳、Router、Kernel、`NodeRegistry`）
  - `MobileUseRuntime`（ObjC，`+load` 自启、runtime 桥、swizzle `UIApplication.sendEvent(_:)`、backtrace）
  - `MobileUseUIKit`（Swift，`UIKitProvider`、`UIWindowScene.windows` 多窗口与 `hitTest` 精确遮挡、`UIViewController` 页面层级、`accessibilityElements` 虚拟节点）
  - 内置模块：`ui`（含 `getTapPoint` / 触摸观察 / `perform(setText)` 补发通知）、`script`（JSC + ObjC 桥）、`source`
- [ ] **`mused` iOS 后端**：
  - `SimctlBackend`（iOS 15+ 模拟器管理与实时日志）
  - `DevicectlBackend`（iOS 17+ 真机管理）+ `UsbmuxBackend`（真机端口段探测与转发）
  - 模拟器无 WDA 输入方案选型与落地（IndigoHID 桥 vs `idb_companion`）+ `WdaBackend`
  - `Symbolicator`（`imageUUID` + `loadAddress` → `atos` 符号化）
- [ ] **验收**：iOS 模拟器与真机跑通 M1/M2 同等命令并补充 `e2e/`

---

## Flutter 只读（调研完成，未排期）

> 规格见 [commands/tree.md §4.7 第 5、6 点](commands/tree.md)，调研依据、否决方案与待确认问题见 [design/flutter.md](design/flutter.md)。依赖 M1.2 的 `TraversalContext` / `NodeRegistry.idForVirtual` 落地。

- [ ] **原型**（scratch）：弹窗 demo 中 Dart 半边产出带 `bounds` / `actions` / `blocked` 的子树，经 `mused` 压缩验证（验收项见 design/flutter.md §6.1）
- [ ] **SDK 异步采集**：`AsyncNodeProvider` / `MountContext` / `AsyncSubtree`、主线程外等待与回填、`pages` 贡献、`maxLocalId` 读取时机
- [ ] **`mobileuse-flutter`**（Kotlin 半边）：认领 `FlutterView`、坐标换算、`PlatformView` 回交
- [ ] **`sdk/flutter/` pub 包 `mobileuse_flutter`**（Dart 半边）：摘要树 + RenderObject 几何 + `hitTestInView` 遮挡 + 语义字段
- [ ] **验收**：纯 Flutter 页面与内嵌 `PlatformView` 页面 demo、`e2e/` 通过
