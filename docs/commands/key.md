# `muse key`

持有设备锁后，向该设备发送一次按键。系统按当前焦点分发按键。通过 `--app` 或 `MUSE_APP` 指定应用时，提交前确认目标进程和前台归属，发送后尝试读取该应用的界面。省略应用时只返回设备回执，无需 SDK。

| 命令 | 行为 | Android | iOS 模拟器 |
|---|---|---|---|
| `muse key HOME` | 返回主屏幕 | 支持 | Indigo 硬件按钮 |
| `muse key BACK` | 系统返回，例如关闭对话框 | 支持 | `UNSUPPORTED` |
| `muse key ENTER` | 向当前焦点发送回车，由应用处理确认或换行 | 支持 | Indigo 键盘 |
| `muse key DELETE` | 退格，删除选区或光标前的内容 | 支持 | Indigo 键盘 |

## 结果与错误

[JSON 回执](../../.agents/skills/mobileuse/SKILL.md#判断输入结果)中的 `data.key` 记录发送的按键。要核对效果，可检查页面、焦点或文本变化。

只接受上表中的单个大写键名。未知键、额外目标、搜索条件和手势参数返回 `INVALID_ARGS`。无锁或锁过期返回 `LOCK_REQUIRED`。指定应用未连接时返回 `NOT_FOUND`，匹配多个进程时返回 `AMBIGUOUS`，目标在后台或 Android 焦点窗口属于其他应用时返回 `APP_NOT_FOREGROUND`。已知键在当前平台或[输入后端](../architecture/ui-input.md#设备按键)不可用时返回 `UNSUPPORTED`。提交前失败返回 `delivery=not_sent`。提交后超时或断连导致结果未知时返回 `delivery=unknown`，先核对设备状态再决定下一步。

指定的应用支持采集时，JSON 中的 `data.ui` 返回[操作后的界面](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)。HOME 可能使应用进入后台，此时采集失败会返回 `ui.kind=unavailable` 并保留发送回执。回到前台后原连接中的存活控件可继续使用。按键不会自动重放。

## 验证

[Android 验收](../../e2e/android/input.e2e.ts)用预置文本、提交回调、弹窗和前台窗口验证四个键。

```bash
pnpm e2e android --device emulator-5554 --suite input
```

[iOS 验收](../../e2e/ios/multi.e2e.ts)向两台已启动的模拟器并发发送不同的按键，验证焦点、文本、回调、锁过期、设备隔离及 HOME 后的会话生命周期。

```bash
pnpm e2e ios --suite multi --device "$IOS16_UDID" --second-device "$IOS26_UDID"
```
