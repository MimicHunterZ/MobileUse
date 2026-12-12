# SDK 通过构建配置接入，宿主业务代码零修改

**Status: accepted**

Android、iOS 和 Flutter 允许通过依赖与构建配置接入，宿主无需修改应用入口、生命周期代码或 UI 组件。原生 SDK 随 Debug 构建集成并自动初始化，为快照和后续属性探测提供稳定的运行时入口。Release 产物不含 MobileUse 代码。

Flutter 宿主只声明一个插件开发依赖，由插件引入原生 SDK，等待宿主初始化 Binding 后为每个引擎注册采集通道。临时构建和 VM Service 连接的验证结果保留在[调研记录](../research/flutter.md)。
