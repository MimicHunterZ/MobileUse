# MobileUse

让 AI Agent 像人一样"使用手机"：读懂运行中 App 的 UI 与内部状态，并在真机上操作和验证。

- `muse` CLI：面向 Agent 的结构化命令行（看树、搜索、交互、断言、源码定位、JS 探针）。
- `mused`：本机常驻守护进程（设备与 App 发现、设备锁、命令路由、输入分发；基于 adb、WDA、simctl、devicectl、usbmux）。
- Android / iOS SDK：App 进程内的 Inspector，可通过 NodeProvider 扩展任意 UI 框架。

详见 [docs/architecture.md](docs/architecture.md) 与 [docs/cli.md](docs/cli.md)。

> 状态：设计阶段。
