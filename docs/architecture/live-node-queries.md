# 实时节点查询

[`@ref`](../../GLOSSARY.md#ui-快照) 用于找回当前实例，`snapshotPath` 用于查阅采集时的界面。列表可以用同一个控件显示另一条数据。需要确认业务内容时，先读当前节点，再决定是否操作。

## 1. 引用、文件与基线

[Android](../../sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/RpcRouter.kt) 和 [iOS](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift) 的 SDK 会话保存原对象的弱引用或可复核的虚拟节点身份。[RefSpace](../../packages/mobileuse-daemon/src/snapshot/ref-space.ts) 按设备和应用分配对外编号，按连接维护与 `localId` 的双向映射。不同进程的同号节点互相隔离。页面根、遮挡者和搜索结果引用同一节点时共用编号。

| 操作 | 查询范围 | 保存完整文件并发布新引用 | 成功写出响应后更新基线 |
|---|---|---|---|
| 无引用的 `tree`，包括指定 `--depth` | 完整界面 | 是 | 是 |
| `tree @ref`、`find` | 完整采集后选根或搜索 | 是 | 否 |
| 引用手势按下前 | 完整采集，建立临时索引 | 否 | 否 |
| 已发送输入后的界面观察 | 有目标应用且可采集时读取完整界面 | 是 | 是 |
| 未限定应用的纯设备输入 | 无 | 否 | 否 |
| `locate`、`eval` | 按需复核绑定或取证 | 否 | 否 |

[SnapshotStore](../../packages/mobileuse-daemon/src/snapshot/snapshot-store.ts) 先校验完整响应，转换为屏幕像素，再以采集请求的 UUID 写入文件。写完后复核取消状态、连接和请求归属，成功才发布新增绑定。失败不占用对外编号。**文件落盘和基线更新发生在不同阶段**，例如 CLI 在响应写出前断开，已保存的文件仍可查阅，下一次比较沿用旧基线。

[更换设备锁](../architecture.md#4-设备锁与命令调度)保留会话。断开连接时清除对应映射和基线，应用编号继续递增。`mobileuse-daemon` 重启会重置编号，需重新查询。[文件清理](#快照文件清理)不影响存活的绑定，历史文件也无法恢复已失效的绑定。取舍见 [ADR 0017](../adr/0017-session-node-references.md)。

### 快照文件清理

查询及操作后采集的完整记录位于 `$MOBILEUSE_HOME/artifacts/<设备目录>/<应用目录>/tree-<毫秒时间戳>-<UUID>.json`。`MOBILEUSE_HOME` 默认为 `~/.mobileuse`。目录名可能经过编码，请按响应中的 `snapshotPath` 读取文件。

每台设备上的每个应用独立保留最近 20 份快照，同一应用的多个进程共享目录。每次成功落盘时只清理该目录，跳过响应尚未写完的文件和各会话的差异基线。解除保护后，文件在该应用下次落盘时参与清理。

## 2. 让手势读取当前几何

[TargetResolver](../../packages/mobileuse-daemon/src/input/target-resolver.ts) 与[设备后端](../../packages/mobileuse-daemon/src/input/input-backend.ts) 分别负责定位与发送。[InputRouter](../../packages/mobileuse-daemon/src/input/input-router.ts) 按一次手势请求全部目标。SDK 在界面线程核对原对象与挂载关系，返回当前屏幕、目标范围、裁剪、变换和相关遮挡。`mobileuse-daemon` 统一转换到屏幕像素并选点，提交前复核会话、前台和设备约束。双击与拖动沿用已确定的落点或轨迹，按下后不追踪新目标。

| 框架 | 识别与验证 |
|---|---|
| Android View、UIKit | 按弱引用核对原实例、窗口和挂载。重读祖先裁剪和相关视图，覆盖移动、被裁剪、移除后同名替换。无障碍元素和适配器子项需验证自身身份 |
| Compose | 按宿主和原布局实例验证当前语义、放置和停用状态，复核动作归属。验证重组、LazyColumn 复用和 AndroidView 混排 |
| Flutter | 在 Dart 侧保存原 Element 弱引用，核对宿主、引擎、isolate 与挂载代次。在布局完成后取当前绘制对象并转换坐标。验证保活、滚动裁剪、换父、双引擎重建和 PlatformView |
| SwiftUI | 在原宿主内以[弱属性和精确元类型](ui-snapshot.md#swiftui)核对候选。滚动缓存中的副本与另一宿主中的可见记录各自编号。按引用操作仍需检查当前挂载、裁剪和触摸区域 |

[iOS 注册表](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift)在新请求中复核历史候选。弱属性仍有效但记录暂时缺席时保留绑定。同键冲突期间返回 `AMBIGUOUS`，恢复唯一后原绑定继续可用，冲突期间发放的临时编号始终拒绝。弱属性失效时释放候选键，按宿主保留旧号的拒绝原因，宿主存活时返回 `NOT_HITTABLE`。宿主释放或原连接结束后返回 `STALE_REF`。验证见 [SwiftUI 实例跟踪](../research/swiftui-attributegraph.md#正式接入验收)。

暂时无法唯一识别的节点仍在树中展示。定位失败时，`mobileuse-daemon` 不向设备后端提交输入。真实应用中的影响另见 [#61](https://github.com/MimicHunterZ/MobileUse/issues/61)。

## 3. 搜索、子树、源码定位与对象执行

[SnapshotQuery](../../packages/mobileuse-daemon/src/snapshot/snapshot-query.ts) 在展示压缩前执行 `find`，因此折叠的包装节点也能命中。`tree @ref` 对页面取 `rootId`，对节点取自身。局部输出省略顶层 `pages`，仍保留子树内的页面根。手势需要跨窗口和跨框架的裁剪、遮挡证据，直接在当前完整树中查找，见[操作时序](ui-input.md#2-一次按引用操作)。

[`locate` 与 `eval @ref`](runtime.md#目标与证据)共用会话绑定，分别检查证据可用性与实例可执行性。缺少来源、已销毁、暂不可操作分别报告。

## 4. 在操作后返回界面差异

`mobileuse-daemon` 按请求格式从同一对完整记录中生成一种结果。文本按默认 `tree` 规则分别构建展示树，在行格式化与公共属性提取前用会话引用匹配页面和控件。JSON 直接比较原始树。切换格式无需重新采集或重置基线。CLI 将输入回执与[界面变化](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)一同输出。

例如菜单展开后列表发生异步更新。中间的局部查询会采集到新内容，下一次操作仍会报告这次变化。

| 操作 | 当前观察 | 下一次比较使用的基线 |
|---|---|---|
| `tree` | 完整采集 A，返回界面 | A |
| `tap @12` 展开菜单 | 实时选点，发送后采集 B，返回 A 到 B 的变化 | B |
| `find 确定`、`tree @15` | 两次查询各自保存完整记录，但只返回局部内容 | B |
| `tap @15` | 发送后采集 D，返回 B 到 D 的变化，包括上次未展示的异步更新 | D |

新连接不沿用旧基线。操作后的采集与比较失败时，保留发送、释放和已完成点击次数等回执，禁止自动重放。界面变化与业务回调分别核验。Android 通过 Choreographer 等待两次帧回调，iOS 通过 CADisplayLink 等待下一帧。此后只采集一次。

`SnapshotStore` 在创建文件前保护路径。RPC 写出完成、取消、断连或超帧时解除待写保护，超帧时仍保留发送回执。只有成功写入 CLI 连接且比当前基线更新的全局结果才能成为新基线。基线文件独立受保护，直至基线被替换或 SDK 连接关闭。清理时机见[快照文件清理](#快照文件清理)。

## 5. 验证

用应用独立记录的按下位置、回调、滚动位移与页面状态区分正确命中、误点和拒绝发送。用例见 [Android](../../e2e/android/input.e2e.ts)、[iOS](../../e2e/ios/swiftui-tap.e2e.ts) 和 [Flutter](../../e2e/flutter/input.e2e.ts)。复查重复编号前先看[会话引用唯一性验证](../research/live-target-resolution.md#会话引用唯一性验证)中的触发条件。
