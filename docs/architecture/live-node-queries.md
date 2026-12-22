# 实时节点查询

[ADR 0017](../adr/0017-session-node-references.md) 将 [UI 快照](ui-snapshot.md#6-引用与快照生命周期)与引用分开。每次查询读当前界面。对历史记录的查阅使用文件。

## 1. 从快照中分离引用

[RefSpace](../../packages/mused/src/snapshot/ref-space.ts) 用双向映射在应用的递增编号与 SDK 连接内编号之间换算。多个进程可以使用相同的 SDK 编号，对外引用受原连接约束。

| 归属 | 职责 |
|---|---|
| [Android 会话](../../sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/RpcRouter.kt)、[iOS 会话](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift) | 以连接为单位保存原对象弱引用或可复核的虚拟节点句柄。同一目标可反查原编号。采集请求仍有独立标识，用于取消和拒绝迟到响应，刷新不清空会话绑定 |
| `mused` | 按应用和 SDK 连接维护节点与 `@ref` 的双向映射，沿用正安全整数。页面根、遮挡者、子树和搜索结果里的同一节点使用同号。验证完成后一起发布新增绑定，失败不推进编号、不覆盖已发布绑定 |
| [SnapshotStore](../../packages/mused/src/snapshot/snapshot-store.ts) | 保存完整界面记录及差异基线。历史文件中的编号只说明采集时的目标。清理文件不影响存活的会话引用 |
| [命令结果](../../protocol/schema/daemon.ts) | 分清原目标、实际发送位置与操作后的界面记录。局部结果只在确有对应完整记录时附上快照信息，不借用旧快照编号或路径 |

`find` 无需已有快照。返回的编号可直接用于手势、局部展开或取证。完整采集、重排或重新申请设备锁不改变存活实例的编号。

## 2. 让手势读取当前几何

保留 [TargetResolver](../../packages/mused/src/input/target-resolver.ts) 与[设备后端](../../packages/mused/src/input/input-backend.ts) 的职责分工。[InputRouter](../../packages/mused/src/input/input-router.ts) 按一次手势请求全部目标。SDK 在界面线程核对原对象与挂载关系，返回当前屏幕、目标范围、裁剪、变换和相关遮挡。`mused` 统一转换到屏幕像素并选点，提交前复核会话、前台和设备约束。双击与拖动沿用已确定的落点或轨迹，按下后不追踪新目标。

| 框架 | 识别与验证 |
|---|---|
| Android View、UIKit | 按弱引用核对原实例、窗口和挂载。重读祖先裁剪和相关视图，覆盖移动、被裁剪、移除后同名替换。无障碍元素和适配器子项需验证自身身份 |
| Compose | 按宿主和原布局实例验证当前语义、放置和停用状态，复核动作归属。验证重组、LazyColumn 复用和 AndroidView 混排 |
| Flutter | 在 Dart 侧保存原 Element 弱引用，核对宿主、引擎、isolate 与挂载代次。在布局完成后取当前绘制对象并转换坐标。验证保活、滚动裁剪、换父、双引擎重建和 PlatformView |
| SwiftUI | 在原宿主内以[弱属性和精确元类型](ui-snapshot.md#swiftui)核对候选。滚动缓存中的副本与另一宿主中的可见记录各自编号。按引用操作仍需检查当前挂载、裁剪和触摸区域 |

[iOS 注册表](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift)在新请求中复核历史候选。弱属性仍有效但记录暂时缺席时保留绑定。同键冲突期间返回 `AMBIGUOUS`，恢复唯一后原绑定继续可用，冲突期间发放的临时编号始终拒绝。弱属性失效时释放候选键，按宿主保留旧号的拒绝原因，宿主存活时返回 `NOT_HITTABLE`。宿主释放或原连接结束后返回 `STALE_REF`。验证见 [SwiftUI 实例跟踪](../research/swiftui-attributegraph.md#正式接入验收)。

暂时无法唯一识别的节点仍在树中展示。定位失败时，`mused` 不向设备后端提交输入。真实应用中的影响另见 [#61](https://github.com/MimicHunterZ/MobileUse/issues/61)。

## 3. 搜索、子树、源码定位与对象执行

[查询入口](../../packages/mused/src/snapshot/snapshot-query.ts)向 SDK 请求当前界面。`find` 保持现有筛选语义，在展示压缩之前匹配。`tree @ref` 复用全局采集，按节点或页面根提取子树。两种查询都将本次完整记录落盘。引用手势在发送前同样读完整树，保留跨窗口和跨框架的裁剪、遮挡证据。该次定位查询只在内存中建立临时索引，不发布文件或新引用。

`locate` 与 [`eval @ref`](../../packages/mused/src/eval/execute.ts) 共用会话绑定，分别检查证据可用性与实例可执行性。保留 [SwiftUI 源码标记和 UIKit 创建栈](../../sdk/ios/README.md#源码定位)等取证手段。生命周期身份和调用位置分开校验。缺少来源、已销毁、暂不可操作分别报告，不能仅凭宿主仍在就把原记录交给新控件。

## 4. 在操作后返回界面差异

`mused` 按请求格式从同一对完整记录中生成一种结果。文本按默认 `tree` 规则分别构建展示树，在行格式化与公共属性提取前用会话引用匹配页面和控件。JSON 直接比较原始树。切换格式无需重新采集或重置基线。CLI 将输入回执与[界面变化](../commands/input-result.md#操作后的界面)一同输出。

没有可比较的基线时先返回完整界面。只有能确定目标应用的操作才有对应的应用界面。保留纯设备坐标和按键无需 SDK 的能力。

| 操作 | 当前观察 | 下一次比较使用的基线 |
|---|---|---|
| `tree` | 完整采集 A，返回界面 | A |
| `tap @12` 展开菜单 | 实时选点，发送后采集 B，返回 A 到 B 的变化 | B |
| `find 确定`、`tree @15` | 查询最新目标和子树。即使内部另外得到完整记录 C，Agent 也只看到了局部 | B |
| `tap @15` | 发送后采集 D，返回 B 到 D 的变化，包括上次未展示的异步更新 | D |

新连接不沿用旧基线。操作后的采集与比较失败时，保留发送、释放和已完成点击次数等回执，禁止自动重放。界面变化与业务回调分别核验。Android 通过 Choreographer 等待两次帧回调，iOS 通过 CADisplayLink 等待下一帧。此后只采集一次。

`SnapshotStore` 在创建文件前保护路径。RPC 写出完成、取消、断连或超帧时解除待写保护，超帧时仍保留发送回执。只有成功写入 CLI 连接且比当前基线更新的全局结果才能成为新基线。基线文件独立受保护，直至基线被替换或 SDK 连接关闭。清理时机见[引用与文件](../commands/tree.md#2-引用与文件)。

## 5. 跨端验证

从真实 CLI 进入，以应用独立记录的按下位置、点击回调、滚动位移与页面状态判定效果。对照[Android](../../e2e/android/input.e2e.ts)、[iOS](../../e2e/ios/swiftui-tap.e2e.ts) 和 [Flutter](../../e2e/flutter/input.e2e.ts) 场景，区分正确命中、误点和因无法确认原节点而拒绝的情况。另验无基线首个动作、局部查询后未见变化仍被报告、采集失败后下一次比较以及断连后的新基线。现有协议生成、架构检查、平台构建和验收入口见 [AGENTS.md](../../AGENTS.md) 和 [E2E](../../e2e/README.md)。
