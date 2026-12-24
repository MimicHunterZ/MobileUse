---

name: mobileuse
description: 使用 muse 调试已接入 MobileUse 的 Android、iOS 模拟器和 Flutter 应用。适用于检查运行中的界面、按文本或标识定位控件、核对快照及操作目标。
---

# MobileUse

## 选择设备与应用

用 `muse devices` 查在线设备，`muse apps` 查已连接应用。选定设备和应用后设置 `MUSE_DEVICE` 和 `MUSE_APP`。多个进程匹配时指定应用标识和 PID，单独核对目标是否在前台。

复用当前任务的设备锁。若需新锁，执行 `muse lock`，成功后将 `data.lockId` 设为 `MUSE_LOCK`，任务结束时用 `muse unlock` 释放本次申请的锁。

## 查询控件

用 `muse tree` 查看页面层级，用 `muse find` 按条件搜索。先确认控件所属区域和业务对象，再使用返回的节点引用。列表滚动或内容刷新后重新确认目标，应用重连后重新查询引用。

## 调用与结果

显式选项优先于环境变量。重复选项（包括长短别名并用）、不适用的选项和多余的位置参数会触发 `INVALID_ARGS`。值与选项名冲突时可写成 `--id=--help`。

`tree` 和输入命令成功时默认输出紧凑文本，可用 `--format json` 获取 JSON 信封。`tree --format yaml` 输出裸 YAML。其他命令成功时返回 JSON。退出码 5 和 9 为预留映射。
