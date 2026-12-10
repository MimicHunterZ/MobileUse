# M1 只读收尾：实施清单

> 用途：跨会话持久化本轮已对齐的决策与待办，实施完成后可删除或归档。
> 架构依据：[architecture.md](../architecture.md) §4.3 / §4.4 / §8.1 / §11，[tree.md](../commands/tree.md) §3 / §4.3 / §4.4 / §5.3 / §7，[cli.md](../cli.md) §3 / §4 / §5。

## 1. 已对齐的决策

| # | 决策 | 要点 |
|---|---|---|
| D-a | 里程碑重切 | M1 = 只读（连接、锁、看树、搜索）；点击单独为 M1.5 |
| D-b | 心跳改单向 | `mused` 发 `ping`、SDK 回 `pong`；SDK 不主动 `ping`。依据：模拟器 `kill -9 mused`、`adb kill-server`、真机拔 USB 三种场景，SDK 均直接收到断开 |
| D-c | 设备发现 | 常驻 `adb track-devices` 实时接收设备上下线；App 按需扫描 `/proc/net/unix`（`apps`、`lock`、命令目标 App 未连接时），去掉 1.5s 后台轮询 |
| D-d | Module 发现 | Android 通过 ServiceLoader 发现 `MobileUseModule`（与 NodeProvider / NodeAdapter 同一机制）；UiModule 从 `MobileUseContext` 读取 provider / adapter 列表（因此 context 重新带上这两个列表，此时有真实使用方） |
| D-e | `@ref` 按快照编号 + 全局递增 | 完整 `tree` 开新快照；SDK 快照内从 `1` 编号，`mused` 按 App 换算为全局递增、从不复用的 `@ref`（`@ref = base + localId - 1`，下一份快照从未用过的编号起）；`tree @ref` 与 `find` 沿用当前快照续编；尚无快照时 `find` 开新快照；App 重连保留计数器 |
| D-f | `STALE_REF` 语义（C2） | `@ref` 不属于当前快照即 `STALE_REF`：编号小于当前快照 `base`，或没有有效快照（App / `mused` 重启后未 `tree`；M1.5 起交互后）；超过当前快照最大编号或对象已脱离 → `NOT_FOUND`。替代原 C1，补上「连续两次 `tree` 后用第一份编号」无法检测的缺口。剩余边界：`mused` 重启后计数器归 `1`，暂不持久化 |
| D-g | 列表复用 | 不做 ViewHolder / Cell 复用监听，由 D-e + D-f 覆盖 |
| D-h | 文本字段分离 | `text` / `hint` / `label` / `value` / `testId` 各取节点自身值；Compose 读未合并语义树；`label == text` 时省略 `label`；输入框内容算 `text` |
| D-i | `testId` | 统一跨平台稳定标识：Android resource entry 名 / Compose `testTag` / iOS `accessibilityIdentifier`；替换原 `resourceId` 与 `ext["compose.testTag"]` |
| D-j | 树显示 | 冒号后只放 `text`（其次 `value`）；`id=` / `label=` / `hint=` 只进方括号；`testId` 单独存在不作为保留条件 |
| D-k | `find` | `muse find [text] [--class C] [--id ID] [--exact]`；AND 组合；text 匹配 text/hint/label/value，默认不区分大小写子串；返回完整匹配列表（ref、className、各文本字段、actions、visibility、parent）；SDK 侧不新增方法，经 `ui.getTree {keepRefs: true}` 采集后在 `mused` 匹配 |
| D-l | 验收 | `e2e/` 结构断言，`pnpm e2e:android` 本地模拟器运行，不进 CI |

## 2. 实施清单

### 协议（`protocol/schema`）
- [ ] `RawNode.resourceId` → `testId`；fixture 同步（删除 `ext["compose.testTag"]` 示例）
- [ ] `UiGetTreeParams.keepRefs?: boolean`
- [ ] 错误码新增 `STALE_REF`（CLI 退出码 3）
- [ ] `daemon.ts`：`DaemonMethod.FIND`、`FindParams` / `FindMatch` / `FindResult`；`TreeGetJsonResult.counters?: Record<ref, TreeCounters>`（⑤ JSON 折叠统计）
- [ ] `pnpm run codegen`，三端编译通过

> 已有草稿：`git stash list` 中的 `wip: M1 read-only protocol draft (testId/keepRefs/STALE_REF/find)`，覆盖上面前四项，可 `git stash pop` 后继续。

### Android SDK
- [ ] `NodeRegistry` 重写为按快照编号：`beginSnapshot()`、`idFor(obj)`、`resolve(id)`、`hasSnapshot`；identity 弱引用双表；删除 `setTag` / `R.id.mobileuse_ref` / `reuseEpoch`
- [ ] `UiModule`：无 `rootId` 且 `keepRefs != true` 时开新快照；`rootId` 且无快照 → `STALE_REF`；`keepRefs` 且无快照 → 开新快照
- [ ] `ViewProvider`：`testId`；`label == text` 省略；`NodeMetadataBuilder` 增加 `testId`
- [ ] ServiceLoader 发现 Module：`META-INF/services/io.github.mimichunterz.mobileuse.core.MobileUseModule`；`MobileUseContext` 带回 providers（按 priority 排序）与 adapters；`MobileUseCore.start` 签名同步
- [ ] SDK 心跳：确认只回 `pong`、不主动发（当前已是如此），更新注释

### `mused`
- [ ] `AdbBackend.watchDevices()`：`adb track-devices -l`（4 位十六进制长度前缀帧），进程退出后退避重启；首帧到达前 `start()` 等待（带超时）
- [ ] `AppLink`：删除 `pollTimer` / `pollIntervalMs`；`scanApps()` 仅按需调用；`devices.list` 不再扫描 App
- [ ] `@ref` 换算（tree.md §4.4）：按 App 维护 `nextRef` 与快照记录 `{base, maxLocal, valid}`；完整 `tree` 开新快照；输出时 `localId → @ref`，入参 `@ref → localId`（`tree @ref` 的 `rootId`）；App 断开时丢弃快照记录、保留 `nextRef`
- [ ] `find` 处理：参数校验（至少一个条件）、`ui.getTree {keepRefs: true, includeHidden: true}`、TS 匹配、输出 `FindMatch[]`（visibility 复用树的格式化函数）
- [ ] `tree-service`：`id=` / `label=` 元信息，冒号值只取 `text` / `value`；删除 `tag=`；JSON 输出填充 `counters`
- [ ] 测试：find 匹配规则、counters、track-devices 帧解析、`@ref` 换算（跨快照递增、旧编号 `STALE_REF`、越界 `NOT_FOUND`、App 重连后继续递增）

### CLI
- [ ] `find` 命令与 `--class` / `--id` / `--exact`；help 列表；`STALE_REF` → 退出码 3

### demo 与 e2e
- [ ] demo 增加：带 `testId` + `contentDescription` 的图标按钮（`ids.xml` 声明 id）、`label == text` 的节点
- [ ] `e2e/`：独立 vitest 配置，`pnpm e2e:android` 安装 demo、启动、跑「加锁 → 看树 → 子树 → 搜索」与 `STALE_REF`（连续两次 `tree` 后用第一份编号；App 重启后 `tree @<旧编号>`）、编号跨快照递增、文本字段分离、弹窗 blocked 等结构断言

### 验证
- [ ] `pnpm run check`、`./gradlew test assembleDebug`、`swift build && swift test`
- [ ] 模拟器 + 真机各跑一遍 `pnpm e2e:android`
- [ ] 本地提交，不 push（push 前征求确认）

## 3. 本轮之前已完成（供上下文）
- 修复：锁队列未处理 rejection 致 `mused` 崩溃、socket 抢占、AppLink 竞态与轮询叠加、Registry 旧连接泄漏、`--timeout` 透传、SDK 超大响应与主线程超时、`INTERNAL` 错误码、Swift codegen 关键字转义
- CLI ↔ `mused` 与 SDK 方法名纳入 `protocol/schema`（`DaemonMethod` / `SdkMethod` → `ProtocolMethods`）
- 删除 NodeRegistry 虚拟节点死代码、provider 列表单一来源
- 模拟器与真机实测：发现、锁、树、`DEVICE_BUSY`、弹窗 blocked、App 重启重连、`daemon stop` 清理
