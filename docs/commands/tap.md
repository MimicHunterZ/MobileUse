# `muse tap`

持有 Android 设备锁后，按原生 View 引用或全屏截图坐标点击一次。坐标点击未指定应用时无需 SDK 或快照。

```bash
export MUSE_LOCK=$(muse lock -d emulator-5554 | jq -er .data.lockId)
muse tree
ref=$(muse find 登录 --exact | jq -er '.data.matches | select(length == 1) | .[0].ref') &&
  muse tap "$ref"
muse unlock
```

## 目标与参数

只接受一个目标。搜索条件留给 `find`。

- `muse tap @12` 使用当前快照的完整树。已折叠或被深度参数省略的节点仍可操作。需要唯一的 App、当前 SDK 连接及定位能力。每次重新读取原 View 所在窗口与当前可见位置，不按旧坐标或相同文本查找替代控件。
- `muse tap 540,1200` 使用全屏坐标，以当前方向的屏幕左上角为原点，单位为 px。横纵坐标可用非负整数或小数，必须分别小于屏幕宽度和高度。无需扣除系统栏或换算密度。
- 支持[全局选项和环境变量](../cli.md#2-全局参数与环境变量)。`--app` 或 `MUSE_APP` 将操作限定到设备上已连接的 Debug App，可用 `muse apps` 返回的目标，多进程时指定 `<appId>:<pid>`。发送前检查焦点窗口归属。显式坐标保持原落点。
- 当前不支持 `--trace`。额外参数、目标格式错误、越界或准备期间屏幕方向与尺寸变化返回 `INVALID_ARGS`。设备锁无效返回 `LOCK_REQUIRED`，找不到应用返回 `NOT_FOUND`，多进程冲突返回 `AMBIGUOUS`，应用未处于前台返回 `APP_NOT_FOREGROUND`。参见[退出码](../cli.md#5-输出与退出码)。

按引用时，SDK 根据目标当前几何、祖先裁剪、窗口、系统栏和键盘确定有效区域。优先避开同窗口普通覆盖层、触摸监听器和独立子控件，部分露出时可使用窄边。普通控件完全覆盖时点击原有效区域中心，中心落在孔洞或区域外时取区域内的点。始终只发送一次。显式坐标不参与选点。

例如，点击导航项文字的引用，透明兄弟层可能收到点击并触发导航。加载遮罩也可能接走输入，禁用控件可能不触发回调。快照的 `blocked` 提示仍然保留。需要确认业务效果时检查页面变化。取舍见 [ADR 0012](../adr/0012-reference-tap-occlusion.md)，列表复用后的身份判定见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

| 引用检查 | 错误 |
|---|---|
| 无当前快照、采集代次失效或连接已更换 | `STALE_REF` |
| 当前不存在该编号，或原 View 已移除、离开原窗口 | `NOT_FOUND` |
| 使用页面编号 | `INVALID_ARGS` |
| 目标或依赖的根编号冲突，或 SDK 返回不匹配的位置 | `PROTOCOL_MISMATCH` |
| 旧 SDK 缺少定位能力、框架目标尚未支持，或 View 当前无法可靠定位 | `UNSUPPORTED` |
| 目标在屏幕或祖先视口外 | `OFFSCREEN` |
| 确认没有可用触摸位置，例如焦点模态窗口阻断、窗口不可触摸或键盘完整覆盖 | `NOT_HITTABLE`，退出码 3，`error.message` 给出依据 |
| 准备期间键盘区域变化，或其他窗口覆盖后无法可靠复核落点 | `UNSUPPORTED`，退出码 6 |

## 结果

| 字段 | 含义 |
|---|---|
| `data.delivery=sent` | adb 正常完成发送。`deviceId`、`via=adb` 和 `point` 给出设备、后端和实际提交的坐标。 |
| `error.data.delivery=not_sent` | 在提交前停止，未发送输入。 |
| `error.data.delivery=unknown` | 无法确定是否送达。例如提交后超时或 RPC 回执丢失。先检查界面，避免重复点击。 |

引用点击还返回原 `snapshotId` 和 `target`（例如 `@12`）。设备回执只确认输入命令的执行情况。当前不返回命中控件。点击无论成功或失败都保留[当前快照](tree.md#2-引用与文件)。`tree @ref` 和 `find` 仍能读取原内容。需要确认页面变化时执行无引用的 `muse tree`。应用断连仍按已有规则清理。

## 验证

[遮挡示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/TapAreaActivity.kt)分别验证分离区域和孔洞、透明导航层、加载遮罩、窗口切换、抽屉和搜索框、键盘弹出。用示例回调、原始触摸坐标与系统输入窗口记录判定结果。测试键盘时临时开启硬件键盘连接下的软键盘显示，结束时恢复原设置。设备数据见[按需选点验证](../research/ui-input.md#android-遮挡与多窗口验证)。

构建 Android Debug 示例后运行[端到端测试](../../e2e/android.test.ts)。A15 用窗口记录的按下坐标核对落点，用重新采集后的计数核对回调次数。[引用示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)连续点击移动按钮、移除按钮，再点击移动后的原控件。重采前对照原引用、快照编号和文件内容，重采后检查回调顺序。

```bash
(cd sdk/android && ./gradlew :demo-app:assembleDebug)
MUSE_E2E_DEVICE=emulator-5554 pnpm run e2e:android
```
