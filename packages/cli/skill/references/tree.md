## 选择查询范围

`tree`、`tree @ref` 和 [find](find.md) 每次都会重新采集完整界面，并保存新的冻结快照。输出格式、压缩和深度只改变展示范围。

| 目标                                               | 调用                                      | 对[操作后界面差异](../SKILL.md#操作后的界面)的影响   |
| -------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------- |
| 识别页面、窗口和控件层级                           | `mobileuse tree`                          | 成功返回后以本次完整界面更新基线，即使限制了展示深度 |
| 检查某个控件或页面的当前后代、状态和坐标           | `mobileuse tree @12 --full --format json` | 保留原基线。用当前引用替换 `@12`                     |
| 按标识、文本或类名搜索，包含折叠、隐藏和视口外节点 | `mobileuse find --id input_user`          | 保留原基线                                           |
| 核对同一次采集的完整记录                           | 直接读取该次的 `snapshotPath`             | 不采集，不改变基线                                   |

### 读取冻结快照

以下 Bash 示例只采集一次。先看三层展示，再按回执中的路径读取完整 JSON，用 `snapshotId` 核对两者。文件包含 `capturedAt`、屏幕信息、完整树和可选的页面层级，直接读取顶层字段。

```bash
result=$(mobileuse tree --depth 3 --format json) &&
  jq '.data.tree' <<<"$result" &&
  path=$(jq -er '.data.snapshotPath' <<<"$result") &&
  id=$(jq -er '.data.snapshotId' <<<"$result") &&
  jq -e --arg id "$id" 'select(.snapshotId == $id) | .tree' "$path"
```

每台设备的每个应用保留最近 20 份文件，多个进程共用目录。尚在发送的响应及差异基线对应的文件受保护，解除保护后在后续写入时参与清理。长期复查时及时复制文件。

## 阅读展示树

- 紧凑文本按两空格缩进，用 `类名 @编号` 标识节点。开头的 `common` 和 `blocker` 简写只在本次输出内有效。`--full` 保留原始层级，文本仍省略坐标。
- `mobileuse tree --format yaml` 输出裸 YAML，直接读取顶层 `snapshotId`、`snapshotPath`、`tree` 和可选的 `pages` 等字段。解析前先检查退出码。
- 默认折叠纯布局层，省略隐藏分支和视口外节点。YAML 的 `+N folded` 表示折叠的包装节点数，`hidden` 标记隐藏分支，`below` 等标记视口外方向，`deeper` 统计超过深度限制的展示节点。尚未构建的列表项需先滚动再查询。
- 显式指定的根即使原来被折叠也会显示，局部结果省略顶层 `pages`。全局结果中页面的 `rootId` 指向对应的视图。用 `--full --format json` 查看原始控件层次、`bounds`、`state`、`actions` 和可选的 `actionParams`。
- 文本和 YAML 的 `clipped=bottom:43%` 表示节点下缘超出屏幕，布局面积有 43% 留在屏幕内。选点还要检查容器裁剪、遮挡和独立子动作。遮挡者可能在当前子树之外，按同一份完整文件中的编号查找。UIKit 与 SwiftUI 混排时，未能唯一关联的原生控件保留在 UIKit 层级。通过 `ios.mountSource` 和 `ios.mountCandidates` 查挂载依据。
- Android 出现 `hasWindowFocus: false` 时检查系统弹窗等应用树以外的窗口。

## 引用与恢复

采集失败、取消或超时会保留已发布的编号。沿用[会话引用](../SKILL.md#查询控件)前，核对当前列表项和所在区域。切换页面、滚动或异步更新后，可通过 `tree @ref` 再看目标内容，或用 `find` 重新搜索。

- `STALE_REF` 时重新取引用。`NOT_HITTABLE` 时检查目标是否仍挂载。`NOT_FOUND` 时核对设备、进程、编号和页面根，Flutter 通道还未就绪时等待首帧。
- `APP_NOT_FOREGROUND` 时恢复目标应用。`AMBIGUOUS` 时用 `mobileuse apps` 确认进程，若消息列出多个 iOS 前台场景，保留目标场景再查。
- `TIMEOUT` 时检查首帧、应用响应及采集完整性。`UNSUPPORTED` 或 `INTERNAL` 时按错误消息检查 SDK 采集能力和调试信息。`DISCONNECTED` 或 `PROTOCOL_MISMATCH` 时核对连接及版本，重连后重新查询。
