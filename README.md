# MobileUse

让 AI Agent 像人一样"使用手机"：读懂运行中 App 的 UI 与内部状态，并在真机上操作和验证。

- `muse` CLI：面向 Agent 的结构化命令行（看树、搜索、交互、断言、源码定位、JS 探针）。
- Server：控制面（设备/App 注册、owner 与设备锁、命令路由）。
- device-agent：接入 USB / 模拟器设备的边缘代理（adb、WDA、idb）。
- Android / iOS SDK：App 进程内的 Inspector，可通过 NodeProvider 扩展任意 UI 框架。

> 状态：设计阶段。
