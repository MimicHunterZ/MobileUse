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

当前支持原生 View 的实时矩形裁剪。中心被其他控件、弹窗或键盘覆盖时仍可能误点，复杂遮挡选点见 [#42](https://github.com/MimicHunterZ/MobileUse/issues/42)。列表复用后业务数据项的身份判定见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

| 引用检查 | 错误 |
|---|---|
| 无当前快照、采集代次失效或连接已更换 | `STALE_REF` |
| 当前不存在该编号，或原 View 已移除、离开原窗口 | `NOT_FOUND` |
| 使用页面编号 | `INVALID_ARGS` |
| 目标或依赖的根编号冲突，或 SDK 返回不匹配的位置 | `PROTOCOL_MISMATCH` |
| 旧 SDK 缺少定位能力、框架目标尚未支持，或 View 当前无法可靠定位 | `UNSUPPORTED` |
| 目标在当前可见视口外 | `OFFSCREEN` |

## 结果

| 字段 | 含义 |
|---|---|
| `data.delivery=sent` | adb 正常完成发送。`deviceId`、`via=adb` 和 `point` 给出设备、后端和实际提交的坐标。 |
| `error.data.delivery=not_sent` | 在提交前停止，未发送输入。 |
| `error.data.delivery=unknown` | 无法确定是否送达。例如提交后超时或 RPC 回执丢失。先检查界面，避免重复点击。 |

引用点击还返回原 `snapshotId` 和 `target`（例如 `@12`）。设备回执只确认输入命令的执行情况。当前不返回命中控件。点击无论成功或失败都保留[当前快照](tree.md#2-引用与文件)。`tree @ref` 和 `find` 仍能读取原内容。需要确认页面变化时执行无引用的 `muse tree`。应用断连仍按已有规则清理。

## 验证

构建 Android Debug 示例后运行[端到端测试](../../e2e/android.test.ts)。A15 用窗口记录的按下坐标核对落点，用重新采集后的计数核对回调次数。[引用示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)连续点击移动按钮、移除按钮，再点击移动后的原控件。重采前对照原引用、快照编号和文件内容，重采后检查回调顺序。

```bash
(cd sdk/android && ./gradlew :demo-app:assembleDebug)
MUSE_E2E_DEVICE=emulator-5554 pnpm run e2e:android
```
