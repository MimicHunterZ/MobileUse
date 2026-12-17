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

- `muse tap @12` 使用当前快照的完整树。已折叠或被深度参数省略的节点仍可操作。需要唯一的 App 和原快照所属的 SDK 连接。
- `muse tap 540,1200` 使用全屏坐标，以当前方向的屏幕左上角为原点，单位为 px。横纵坐标可用非负整数或小数，必须分别小于屏幕宽度和高度。无需扣除系统栏或换算密度。
- 支持[全局选项和环境变量](../cli.md#2-全局参数与环境变量)。`--app` 或 `MUSE_APP` 将操作限定到设备上已连接的 Debug App，可用 `muse apps` 返回的目标，多进程时指定 `<appId>:<pid>`。Android 在发送前检查焦点窗口归属。iOS 模拟器核对前台 SDK 会话和进程，系统弹窗仍可能接收输入。显式坐标保持原落点。
- 当前不支持 `--trace`。额外参数、目标格式错误、越界、引用快照与设备的屏幕参数不符或准备期间方向与尺寸变化返回 `INVALID_ARGS`。设备锁无效返回 `LOCK_REQUIRED`，找不到应用返回 `NOT_FOUND`，多进程冲突返回 `AMBIGUOUS`，应用未处于前台返回 `APP_NOT_FOREGROUND`。参见[退出码](../cli.md#5-输出与退出码)。

## 快照定位

按 [ADR 0013](../adr/0013-snapshot-target-resolution.md)，`mused` 使用采集时的边界、裁剪、变换和遮挡证据，结合当前屏幕、系统栏和键盘区域确定有效位置。点击时无需向应用请求实时定位、命中测试或新快照。其他窗口的覆盖和模态窗口不影响选点，点击由当时的上层窗口接收，见[讨论草案 #58](https://github.com/MimicHunterZ/MobileUse/issues/58)。

页面稳定时可以连续复用多个引用。控件移动、移除或同名替换后，旧引用仍可能点到原位置上的其他控件。滚动、重排或切换页面后，需要新位置时先完整执行 `muse tree`，再使用新引用。重复搜索或展开旧引用不会刷新位置。

落点规则见[选点和坐标](../architecture/ui-input.md#选点和坐标)。始终只发送一次。显式坐标不参与选点。

Compose 按钮、按钮内文字和内嵌 AndroidView 均可直接传入各自的引用。文字变化引发重组后，保留原快照中的文字、位置和编号。只有 `pointerInput` 的控件可能没有 `click` 标记，仍可按已采集的引用操作。

SwiftUI 按钮、独立文字与内嵌 UIKit 控件可分别按引用点击。只有共享布局且缺少独立手势区域时返回 `UNSUPPORTED`，同一快照的其他引用仍可使用。重叠控件可能对应相同位置，父子手势也可能同时触发。[双版本验收](../research/ui-input.md#swiftui-引用点击)记录了实际回调。

Flutter 引用直接使用完整快照中的屏幕位置、裁剪和遮挡信息。Android 使用 adb，iOS 模拟器使用 Indigo。一个引擎被替换时，只要宿主连接仍在且未开始完整重采，就能继续展开原记录或点击另一引擎中位置不变的控件。需要操作新引擎时先执行完整 `muse tree`。

例如，点击导航项文字的引用，透明兄弟层可能收到点击并触发导航。加载遮罩也可能接走输入，禁用控件可能不触发回调。快照的 `blocked` 提示仍然保留。需要确认业务效果时检查页面变化。取舍见 [ADR 0012](../adr/0012-reference-tap-occlusion.md)，列表复用后的身份判定见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

| 引用检查 | 错误 |
|---|---|
| 无当前快照、采集代次失效或连接已更换 | `STALE_REF` |
| 当前快照中不存在该编号 | `NOT_FOUND` |
| 使用页面编号 | `INVALID_ARGS` |
| 目标、窗口根或依赖编号冲突，或关联证据不一致 | `PROTOCOL_MISMATCH` |
| 边界为空、隐藏、几何不足、仅有共享位置或不在默认屏 | `UNSUPPORTED` |
| 目标在屏幕或祖先视口外 | `OFFSCREEN` |
| 确认没有可用触摸位置，例如窗口不可触摸、系统栏或键盘完整覆盖 | `NOT_HITTABLE`，退出码 3，`error.message` 给出依据 |
| 准备期间键盘或系统栏区域变化 | `UNSUPPORTED`，退出码 6 |

## 结果

| 字段 | 含义 |
|---|---|
| `data.delivery=sent` | 设备后端完成发送。`deviceId` 和 `point` 给出设备和当前方向的全屏 px 坐标。Android 返回 `via=adb`，iOS 模拟器返回 `via=indigo`。 |
| `error.data.delivery=not_sent` | 在提交前停止，未发送输入。 |
| `error.data.delivery=unknown` | 无法确定是否送达。例如提交后超时或 RPC 回执丢失。先检查界面，避免重复点击。 |

引用点击还返回原 `snapshotId` 和 `target`（例如 `@12`）。设备回执只确认输入命令的执行情况。当前不返回命中控件。点击无论成功或失败都保留[当前快照](tree.md#2-引用与文件)。`tree @ref` 和 `find` 仍能读取原内容。需要确认页面变化时执行无引用的 `muse tree`。应用断连仍按已有规则清理。

## 验证

[iOS 坐标与引用点击验收](../../e2e/ios/tap.py)需要两台已启动的 3 倍屏测试模拟器。脚本安装 Geometry 示例，通过控件回调验证部分遮挡、透明拦截、穿透、裁剪、变换、虚拟控件、键盘和模态窗口。另验证快照复用、超时恢复、旧引用失效、窗口偏移、旋转和进程隔离，随后分别重启这两台模拟器验证恢复。

```bash
pnpm run build
python3 -B e2e/ios/package_tap.py "$IOS16_UDID" "$IOS26_UDID"
```

发布前应在 Apple Silicon Mac 上构建并打包。Linux 构建不生成 `muse-indigo`。[安装验收](../../e2e/ios/package_tap.py)将四个 npm 包安装到独立临时目录，检查可执行权限和最低部署版本，用安装后的 `muse` 和辅助程序运行上述测试。直接验证工作区构建时使用相同参数运行 `e2e/ios/tap.py`。

[遮挡示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/TapAreaActivity.kt)分别验证分离区域和孔洞、透明导航层、加载遮罩、窗口切换、抽屉和搜索框、键盘弹出。用示例回调、原始触摸坐标与系统输入窗口记录判定结果。窗口切换场景用 Activity 按下记录和 Dialog、PopupWindow 的触摸记录确认点击由当时的上层窗口接收。测试键盘时临时开启硬件键盘连接下的软键盘显示，结束时恢复原设置。设备数据见[快照定位验证](../research/ui-input.md#android-快照定位与选点验证)。

[Compose 示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ComposeTapActivity.kt)用独立回调验证重组、滚动、透明导航层、手势、AndroidView 变换和双向遮挡。两个版本的测试条件见[混排验证](../research/ui-input.md#compose-与-androidview-引用点击验证)。

构建 Android Debug 示例后运行[端到端测试](../../e2e/android.test.ts)。A15 用窗口记录的按下坐标核对落点，用重新采集后的计数核对回调次数。[引用示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)先验证两个稳定引用的重复使用和 SDK 请求次数，再用移动、移除和同名替换对照冻结坐标。重采前核对原引用、快照编号和文件内容，重采后检查回调顺序和新落点。

```bash
(cd sdk/android && ./gradlew :demo-app:assembleDebug)
MUSE_E2E_DEVICE=emulator-5554 pnpm run e2e:android
```
