## 选择点击目标

引用点击支持 Android View、Compose、iOS 模拟器 UIKit、SwiftUI 和两端的 Flutter。已知控件文本或标识时先用 [find](find.md) 搜索。检查唯一匹配的业务内容、可见性、禁用状态及动作归属。两个按钮都写着“登录”时，读取同次 `snapshotPath`，对照父节点、相邻输入框和表单区域。用标识或类名缩小范围，仍有歧义时停止，避免直接点击第一项。

控件移动后按引用点击会重新定位。列表滚动或数据刷新可能让同一实例展示其他业务对象，先重新查询并核对内容。折叠或因展示深度省略的控件仍可按有效引用操作。

需点击固定屏幕位置时，从当前方向的全屏原图取点，例如 `mobileuse tap 540,1200`。保留系统栏偏移，无需换算密度。若只想操作设备，检查当前环境是否设置了 `MOBILEUSE_APP`。屏幕旋转或尺寸改变后重新确认坐标。`mobileuse tap 登录` 和 `mobileuse tap @12 540,1200` 均会在发送前返回 `INVALID_ARGS`。

## 示例

以下 Bash 示例使用 `jq`。Android 示例应用已打开 `state/counter`，已用 `mobileuse devices` 和 `mobileuse apps` 选定设备与前台应用并设置 `MOBILEUSE_DEVICE` 和 `MOBILEUSE_APP`。本例申请新锁并在退出时释放。已持锁的任务直接复用自己的锁，省略申请和退出清理。

```bash
(
  set -euo pipefail
  : "${MOBILEUSE_DEVICE:?请先选择设备}" "${MOBILEUSE_APP:?请先选择前台应用}"
  lock_id=$(mobileuse lock | jq -er '.data.lockId | select(length > 0)')
  export MOBILEUSE_LOCK="$lock_id"
  cleanup() {
    local status=$?
    if ! mobileuse unlock --lock "$lock_id"; then
      echo "释放设备锁失败" >&2
      exit "$((status ? status : 1))"
    fi
  }
  trap cleanup EXIT

  read_counter() {
    mobileuse find --id state-counter-current-value |
      jq -er '.data.matches | select(length == 1) | .[0].text
              | capture("^当前值：(?<n>[0-9]+)$").n | tonumber'
  }

  mobileuse tree
  before=$(read_counter)
  ref=$(mobileuse find --id state-counter-increment |
    jq -er '.data.matches | select(length == 1) | .[0].ref | select(type == "string")')

  tap_status=0
  mobileuse tap "$ref" --format json || tap_status=$?
  if after=$(read_counter) && (( after == before + 1 )); then
    printf '计数从 %s 变为 %s\n' "$before" "$after"
  else
    echo "无法确认计数加一，复查界面，避免重复点击" >&2
    exit "$((tap_status ? tap_status : 1))"
  fi
  exit "$tap_status"
)
```

示例只点击一次，即使点击返回错误也会独立读取计数，保留原始回执和点击的非零退出码。计数加一才确认本例达到预期。查询失败或计数尚未更新时先复查页面，避免重复点击。

## 结果判断与异常处理

实际落点用于核对选点。透明拦截层、加载遮罩、系统弹窗或其他窗口可能收到触摸，禁用控件可能不执行回调。结合 `blocked` 提示检查遮挡，核对应用状态并按[输入结果](../SKILL.md#判断输入结果)决定下一步。

| 错误                     | 处理                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------- |
| `STALE_REF`              | 原控件已销毁或会话已更换。重新搜索，确认业务对象后使用新引用。                         |
| `OFFSCREEN`              | 先滚动到可见区域，再查询控件并确认内容。                                               |
| `NOT_HITTABLE`           | 检查 `error.message`，确认目标仍挂载，排除键盘或系统栏占用。                           |
| `AMBIGUOUS`、`NOT_FOUND` | 核对应用、进程和引用，必要时指定 PID，重新查询目标。                                   |
| `APP_NOT_FOREGROUND`     | 恢复目标应用前台并检查焦点窗口。                                                       |
| `UNSUPPORTED`            | 查看 `error.message`。确认设备支持点击、目标可见且有可点击区域，等待键盘或系统栏稳定。 |
