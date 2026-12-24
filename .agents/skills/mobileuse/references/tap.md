# tap

按控件引用或全屏坐标点击一次。

## 用法

```text
muse tap <@ref|x,y> [--format text|json]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `<@ref\|x,y>` | 当前 SDK 会话中的节点引用，@ 后接 1 至 9007199254740991 的十进制整数。也可使用当前方向下的全屏物理像素坐标，原点为左上角。x 和 y 为非负整数或小数，分别小于屏幕宽度和高度。 | 必填 |
| `--format text\|json` | 选择成功时的输出格式（text 显示紧凑文本，json 返回完整回执） | `text` |

## 使用条件与约束

必须持有设备锁。按引用操作或通过 --app、MUSE_APP 限定应用时，需唯一匹配已连接的前台应用。Android 还会检查焦点窗口归属。

仅用坐标且未限定应用时直接操作设备，无需 SDK 连接或快照。

只接受一个目标。按引用点击时须使用控件引用，页面引用不可点击。

## 输出

成功时按 `--format` 输出。使用 `--format json` 时返回以下字段。

| 字段 | 类型或取值 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.deviceId` | `string` | 必有 | 目标设备标识 |
| `data.via` | `adb \| indigo` | 必有 | 设备输入后端 |
| `data.delivery` | `sent` | 必有 | 设备后端已完成发送 |
| `data.ui` | `object` | 绑定应用且支持采集时 | 操作后的界面或采集错误，见入口的输入结果说明 |
| `data.point` | `{ x: number, y: number }` | 必有 | 实际落点的全屏物理像素坐标 |
| `data.target` | `string` | 按引用操作时 | 目标控件的节点引用 |

## 选择点击目标

引用点击支持 Android View、Compose、iOS 模拟器 UIKit、SwiftUI 和两端的 Flutter。已知控件文本或标识时先用 [find](find.md) 搜索。检查唯一匹配的业务内容、可见性、禁用状态及动作归属。两个按钮都写着“登录”时，读取同次 `snapshotPath`，对照父节点、相邻输入框和表单区域。用标识或类名缩小范围，仍有歧义时停止，避免直接点击第一项。

控件移动后按引用点击会重新定位。列表滚动或数据刷新可能让同一实例展示其他业务对象，先重新查询并核对内容。折叠或因展示深度省略的控件仍可按有效引用操作。

需点击固定屏幕位置时，从当前方向的全屏原图取点，例如 `muse tap 540,1200`。保留系统栏偏移，无需换算密度。若只想操作设备，检查当前环境是否设置了 `MUSE_APP`。屏幕旋转或尺寸改变后重新确认坐标。`muse tap 登录` 和 `muse tap @12 540,1200` 均会在发送前返回 `INVALID_ARGS`。

## 示例

以下 Bash 示例使用 `jq`。Android 示例应用已打开 `state/counter`，已用 `muse devices` 和 `muse apps` 选定设备与前台应用并设置 `MUSE_DEVICE` 和 `MUSE_APP`。本例申请新锁并在退出时释放。已持锁的任务直接复用自己的锁，省略申请和退出清理。

```bash
(
  set -euo pipefail
  : "${MUSE_DEVICE:?请先选择设备}" "${MUSE_APP:?请先选择前台应用}"
  lock_id=$(muse lock | jq -er '.data.lockId | select(length > 0)')
  export MUSE_LOCK="$lock_id"
  trap 'muse unlock --lock "$lock_id" || { echo "释放设备锁失败" >&2; exit 1; }' EXIT

  read_counter() {
    muse find --id state-counter-current-value |
      jq -er '.data.matches | select(length == 1) | .[0].text
              | capture("^当前值：(?<n>[0-9]+)$").n | tonumber'
  }

  muse tree
  before=$(read_counter)
  ref=$(muse find --id state-counter-increment |
    jq -er '.data.matches | select(length == 1) | .[0].ref | select(type == "string")')

  tap_status=0
  muse tap "$ref" --format json || tap_status=$?
  after=$(read_counter)
  if (( after != before + 1 )); then
    echo "尚未观察到计数加一，复查界面，避免重复点击" >&2
    exit 1
  fi
  printf '计数从 %s 变为 %s\n' "$before" "$after"
  exit "$tap_status"
)
```

示例只点击一次，即使点击返回错误也会独立读取计数，保留原始回执。计数加一才确认本例达到预期。查询失败或计数尚未更新时先复查页面，避免重复点击。

## 结果判断与异常处理

实际落点用于核对选点。透明拦截层、加载遮罩、系统弹窗或其他窗口可能收到触摸，禁用控件可能不执行回调。结合 `blocked` 提示检查遮挡，核对应用状态并按[输入结果](../SKILL.md#判断输入结果)决定下一步。

| 错误                     | 处理                                                                         |
| ------------------------ | ---------------------------------------------------------------------------- |
| `STALE_REF`              | 原控件已销毁或会话已更换。重新搜索，确认业务对象后使用新引用。               |
| `OFFSCREEN`              | 先滚动到可见区域，再查询控件并确认内容。                                     |
| `NOT_HITTABLE`           | 检查 `error.message`，确认目标仍挂载，排除键盘或系统栏占用。                 |
| `AMBIGUOUS`、`NOT_FOUND` | 核对应用、进程和引用，必要时指定 PID，重新查询目标。                         |
| `APP_NOT_FOREGROUND`     | 恢复目标应用前台并检查焦点窗口。                                             |
| `UNSUPPORTED`            | 检查输入后端、目标是否隐藏或缺少独立操作区域，以及系统栏或键盘是否正在变化。 |
