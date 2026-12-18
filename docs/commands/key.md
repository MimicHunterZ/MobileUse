# `muse key`

持有设备锁后，向该设备发送一次按键。省略 `--app` 且未设置 `MUSE_APP` 时无需 SDK、节点引用或快照。指定应用时，提交前确认目标进程和前台归属。系统按当前焦点分发按键，`--app` 只校验归属。

| 命令 | 行为 | Android | iOS 模拟器 |
|---|---|---|---|
| `muse key HOME` | 返回主屏幕 | 支持 | Indigo 硬件按钮 |
| `muse key BACK` | 系统返回，例如关闭对话框 | 支持 | `UNSUPPORTED` |
| `muse key ENTER` | 向当前焦点发送回车，由应用处理确认或换行 | 支持 | Indigo 键盘 |
| `muse key DELETE` | 退格，删除选区或光标前的内容 | 支持 | Indigo 键盘 |

## 结果与错误

成功回执包含 `deviceId`、`key`、`via`（`adb` 或 `indigo`）和 `delivery=sent`。回执只确认设备发送完成。要核对效果，检查前台应用、页面、焦点或重新采集后的文本。

只接受上表中的单个大写键名。未知键、额外目标、搜索条件和手势参数返回 `INVALID_ARGS`。无锁或锁过期返回 `LOCK_REQUIRED`。指定应用未连接时返回 `NOT_FOUND`，匹配多个进程时返回 `AMBIGUOUS`，目标在后台或 Android 焦点窗口属于其他应用时返回 `APP_NOT_FOREGROUND`。已知键在当前平台或[输入后端](../architecture/ui-input.md#设备按键)不可用时返回 `UNSUPPORTED`。提交前失败返回 `delivery=not_sent`。提交后超时或断连导致结果未知时返回 `delivery=unknown`，先核对设备状态再决定下一步。

按键保留所有应用的冻结快照。HOME 后应用进入后台，SDK 保留会话，仍能用 `tree @ref` 查看原记录。连接关闭时仅对应的[当前快照](tree.md#2-引用与文件)失效，重连后需重新采集。任何按键都不会自动重放。

## 验证

[Android 验收](../../e2e/android.test.ts)用预置文本、提交回调、弹窗和前台窗口验证四个键。

```bash
(cd sdk/android && ./gradlew :demo-app:assembleDebug)
MUSE_E2E_DEVICE=emulator-5554 pnpm run e2e:android
```

[iOS 验收](../../e2e/ios/key.py)向两台已启动的模拟器并发发送不同的按键，验证焦点、文本、回调、锁过期、设备隔离及 HOME 后的会话生命周期。

```bash
pnpm run build
python3 -Bu e2e/ios/key.py "$IOS16_UDID" "$IOS26_UDID"
```
