# apps

扫描并列出与守护进程建立 SDK 会话的应用进程。

## 用法

```text
muse apps
```

## 使用条件与约束

无需设备锁。

用 --device 或 MUSE_DEVICE 限定设备，省略时扫描全部设备。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.apps` | `object[]` | 必有 | 已连接的应用进程，含后台进程 |
| `data.apps[].target` | `string` | 必有 | 完整目标，可传给 --app。同一设备上的同一应用有多个进程时含 PID |
| `data.apps[].deviceId` | `string` | 必有 | 所属设备 |
| `data.apps[].appId` | `string` | 必有 | 应用标识 |
| `data.apps[].name` | `string` | 必有 | 应用名称 |
| `data.apps[].version` | `string` | 必有 | 应用版本 |
| `data.apps[].pid` | `integer` | 必有 | 进程号 |
| `data.apps[].platform` | `android \| ios` | 必有 | 应用平台 |
| `data.apps[].modules` | `string[]` | 必有 | SDK 声明的模块名 |
| `data.apps[].foreground` | `boolean` | 必有 | 应用报告的前台状态 |

## 示例

在新启动应用或切换进程后重新扫描。以下示例假定已选设备，按实际输出替换应用标识和 PID。

```bash
muse apps -d "$MUSE_DEVICE"
export MUSE_APP=com.example.demo:4242
```

## 结果判断与异常处理

检查 `target` 所属设备与锁绑定的设备一致。出现 `AMBIGUOUS` 时从候选进程中确认 PID，使用完整目标或 `<appId>:<pid>`。若出现 `APP_NOT_FOREGROUND`，将目标切到前台再查询。前台应用仍可能被系统弹窗遮挡。

找不到进程或返回 `NOT_FOUND` 时核对设备、Debug 应用和 SDK 连接。应用重启后 PID 可能变化，重新扫描后更新目标并重新查询节点引用。
