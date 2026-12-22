# `muse tap`

持有设备锁后，Android 和 iOS 模拟器都可以按全屏截图坐标点击一次。引用点击支持 Android View、Compose、iOS 模拟器 UIKit、SwiftUI 和两端的 Flutter，包括有独立位置的 UIKit 无障碍元素。坐标点击未指定应用时无需 SDK 或快照。

```bash
export MUSE_LOCK=$(muse lock -d emulator-5554 | jq -er .data.lockId)
muse tree
ref=$(muse find 登录 --exact | jq -er '.data.matches | select(length == 1) | .[0].ref') &&
  muse tap "$ref"
muse unlock
```

iOS 模拟器点击使用随 `mused` 分发的 macOS 辅助程序，部署目标为 macOS 15.6，开发机还需满足所选 Xcode 的系统要求。随包提供的方向查询程序在 Apple Silicon 的 iOS 模拟器内运行，最低部署目标为 iOS 15.0。用 `muse devices` 获取已启动模拟器的 UDID。[当前 CoreSimulator 和 Indigo 服务](../architecture/ui-input.md#4-设备后端与框架扩展)不支持输入时返回 `UNSUPPORTED`。

```bash
export MUSE_LOCK=$(muse lock -d "$UDID" | jq -er .data.lockId)
muse tap 300,570
muse unlock
```

## 目标与参数

只接受一个目标。搜索条件留给 `find`。

- `muse tap @12` 按原 SDK 会话中的控件定位。可通过 `tree` 或 `find` 取得引用。已折叠或被深度参数省略的节点仍可操作。
- `muse tap 540,1200` 使用全屏坐标，以当前方向的屏幕左上角为原点，单位为 px。横纵坐标可用非负整数或小数，必须分别小于屏幕宽度和高度。无需扣除系统栏或换算密度。
- 支持[全局选项和环境变量](../cli.md#2-全局参数与环境变量)。`--app` 或 `MUSE_APP` 将操作限定到设备上已连接的 Debug App，可用 `muse apps` 返回的目标，多进程时指定 `<appId>:<pid>`。Android 在发送前检查焦点窗口归属。iOS 模拟器核对前台 SDK 会话和进程，系统弹窗仍可能接收输入。显式坐标保持原落点。
- 当前不支持 `--trace`。额外参数、目标格式错误、越界、应用与设备的屏幕参数不符或准备期间方向与尺寸变化返回 `INVALID_ARGS`。设备锁无效返回 `LOCK_REQUIRED`，找不到应用返回 `NOT_FOUND`，多进程冲突返回 `AMBIGUOUS`，应用未处于前台返回 `APP_NOT_FOREGROUND`。参见[退出码](../cli.md#5-输出与退出码)。

## 实时定位

按 [ADR 0017](../adr/0017-session-node-references.md)，SDK 重新查询原控件的边界、裁剪、变换和遮挡。`mused` 结合当前屏幕、系统栏和键盘区域确定位置。其他窗口的覆盖和模态窗口不影响选点，点击由当时的上层窗口接收，见[讨论草案 #58](https://github.com/MimicHunterZ/MobileUse/issues/58)。

同一引用可以跨多次移动或滚动使用。旧控件销毁时不会自动改点同名控件。原对象被列表复用时，操作作用于它当前展示的内容。读取位置到实际按下之间，页面仍可能变化。

落点规则见[选点和坐标](../architecture/ui-input.md#选点和坐标)。始终只发送一次。显式坐标不参与选点。

Compose 通过宿主和布局实例确认当前节点。重组后重新读取语义和位置。仅有 `pointerInput` 的节点即使没有 `click` 声明，也可以按有效引用操作。

SwiftUI 在原宿主内按[弱属性和精确元类型](../architecture/ui-snapshot.md#swiftui)复核目标。仅重建内部文字时，仍可按原按钮引用点击。按钮本身重建或候选冲突时拒绝发送。能确认身份但只有共享布局且缺少独立手势区域时返回 `UNSUPPORTED`。重叠控件可能对应相同位置，父子手势也可能同时触发。

Flutter 按原 Element 读取当前绘制对象、坐标、裁剪和遮挡。引擎替换后从 `find` 或 `tree` 取得新引用，另一引擎中仍存活的控件可以继续使用。

例如，点击导航项文字的引用，透明兄弟层可能收到点击并触发导航。加载遮罩也可能接走输入，禁用控件可能不触发回调。快照的 `blocked` 提示仍然保留。需要确认业务效果时检查页面变化。取舍见 [ADR 0012](../adr/0012-reference-tap-occlusion.md)，列表复用后的身份判定见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

| 引用检查 | 错误 |
|---|---|
| 原目标已销毁、无所属会话或连接已更换 | `STALE_REF` |
| 原对象暂时脱离层级或无法确认原目标 | `NOT_HITTABLE` |
| 有多个候选目标 | `AMBIGUOUS` |
| 未分配的编号 | `NOT_FOUND` |
| 使用页面编号 | `INVALID_ARGS` |
| 窗口根或依赖编号冲突，或关联证据不一致 | `PROTOCOL_MISMATCH` |
| 边界为空、隐藏、几何不足、仅有共享位置或不在默认屏 | `UNSUPPORTED` |
| 目标在屏幕或祖先视口外 | `OFFSCREEN` |
| 确认没有可用触摸位置，例如窗口不可触摸、系统栏或键盘完整覆盖 | `NOT_HITTABLE`，退出码 3，`error.message` 给出依据 |
| 准备期间键盘或系统栏区域变化 | `UNSUPPORTED`，退出码 6 |

## 结果

[UI 操作回执与界面变化](input-result.md)规定默认文本、JSON 和采集失败时的行为。点击的 JSON 回执中，`data.point` 为当前屏幕方向下的全屏 px 落点。引用点击另带 `data.target`（例如 `@12`）。

## 验证

[iOS 坐标与引用点击验收](../../e2e/ios/tap.ts)需要两台已启动的 3 倍屏测试模拟器。脚本安装 Geometry 示例，通过控件回调验证部分遮挡、透明拦截、穿透、裁剪、变换、虚拟控件、键盘和模态窗口。另验证引用复用、超时恢复、旧引用失效、窗口偏移、旋转和进程隔离，随后分别重启这两台模拟器验证恢复。

```bash
pnpm e2e ios --suite package --device "$IOS16_UDID" --second-device "$IOS26_UDID"
```

发布前应在 Apple Silicon Mac 上构建并打包。Linux 构建不生成 `muse-indigo`。[安装验收](../../e2e/ios/package.e2e.ts)将四个 npm 包安装到独立临时目录，检查可执行权限和最低部署版本，用安装后的 `muse` 和辅助程序运行上述测试。验证工作区构建时改用 `--suite multi`。

[遮挡示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/TapAreaActivity.kt)分别验证分离区域和孔洞、透明导航层、加载遮罩、窗口切换、抽屉和搜索框、键盘弹出。用示例回调、原始触摸坐标与系统输入窗口记录判定结果。窗口切换场景用 Activity 按下记录和 Dialog、PopupWindow 的触摸记录确认点击由当时的上层窗口接收。测试键盘时临时开启硬件键盘连接下的软键盘显示，结束时恢复原设置。设备数据见[快照定位验证](../research/ui-input.md#android-快照定位与选点验证)。

[Compose 示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ComposeTapActivity.kt)用独立回调验证重组、滚动、透明导航层、手势、AndroidView 变换和双向遮挡。两个版本的测试条件见[混排验证](../research/ui-input.md#compose-与-androidview-引用点击验证)。

运行[端到端测试](../../e2e/android/input.e2e.ts)。`state/counter` 用按下坐标和应用计数核对单击与双击。[引用示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)核对原控件移动后按新位置点击、同名替换拒绝旧引用，以及每次手势的 SDK 请求次数。

```bash
pnpm e2e android --device emulator-5554
```
