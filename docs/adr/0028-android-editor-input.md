# 0028 Android 文本输入使用当前编辑连接

**Status: accepted**

[Android 编辑操作](../architecture/ui-input.md#android-编辑操作)由 Debug SDK 通过系统已绑定的 `InputConnection` 执行。[ADR 0011](0011-device-input-and-snapshot-lifetime.md) 的设备发送路径继续用于手势和物理按键。文本和编辑器动作沿用相同的设备队列与发送确认规则。

按键映射无法表达任意中文和组合字符。粘贴会改写系统剪贴板，专用输入法需要安装和切换，直接赋值可能绕过应用的编辑逻辑。复用现有连接让 View、Compose 和 Flutter 共用同一条路径，保留应用的选区、过滤和提交逻辑。整段替换先全选再提交一次，避免先清空再写入产生额外的中间状态。方案与对照实验见 [#129](https://github.com/MimicHunterZ/MobileUse/issues/129)。

代价是 SDK 要适配 Android 内部字段，Flutter 桥接还需[核对编辑客户端](../architecture/flutter.md#android-编辑客户端)。每次操作只使用当前编辑器，无法确认原连接时停止，禁止自动重发。控件引用和采集时的焦点都无法唯一确定正在接收文本的编辑器，多个 Flutter 输入框也可能共用一个宿主 View。
