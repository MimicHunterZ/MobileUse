## 从界面查找源码

先用 [tree](tree.md) 查看目标所在页面，用 [find](find.md) 缩小范围。已持锁、选定前台应用时，以下 Bash 示例只在标识唯一匹配时执行定位。

```bash
result=$(mobileuse find --id input_user) &&
  ref=$(jq -er '.data.matches | select(length == 1) | .[0].ref' <<<"$result") &&
  mobileuse locate "$ref"
```

有多个匹配时，先读取搜索回执中 `data.snapshotPath` 指向的完整树，核对父节点、相邻文本和业务区域。列表复用可能保留原控件和创建位置，滚动或刷新后重新确认当前内容。多个控件也可来自同一行源码。

## 判断来源

`data.location.resolution` 为 `snapshot` 时，SDK 从本次复核目标时采集的源码标记取证。为 `live` 时按原对象取证，创建栈仍反映首次构造。行列从 1 开始。按运行版本核对源码，定位点击处理或属性修改时，再从创建处追踪绑定关系。

| 来源               | 如何核对                                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compose`          | 从内向外查看具名调用，结合文件名、包哈希和源码偏移区分同名文件。需要 Debug 构建提供 Compose 检查信息。                                                   |
| `xmlSource`        | 用 `owner` 确定 Gradle 模块或 AAR，再按相对路径和开标签原始行定位。生成的 XML 指向生成结果。                                                             |
| `xml`              | 按资源名与配置查布局。`candidateLine` 是 APK 编译行号，需与本地源文件复核。                                                                              |
| `swiftUI`          | 按打标时的源码根解析相对路径，列按 UTF-8 字节计。内部节点可能继承外层调用。                                                                              |
| `interfaceBuilder` | 按 Storyboard 或 XIB 的开标签行和文档内对象 ID 查声明。                                                                                                  |
| `uiKit`            | 从内向外查看首次构造的调用帧，区分工厂、初始化和应用代码。要查外层 SwiftUI 声明时改用外层引用。                                                          |
| `flutter`          | 文件为构建时的 URI。按 Element 层级由内向外检查，只有 `depth=0` 指向目标自身。可能只有本地祖先。需要启用 Widget 创建追踪，嵌入的原生控件按原生规则取证。 |

## iOS 源码定位选配

基础 UI 采集、输入和求值不需要设置源码标记。UIKit 的代码创建位置可按需启用 `MOBILEUSE_RECORD_CREATION=1` 冷启动；SwiftUI、Storyboard 和 XIB 的精确创建位置需要在构建 Debug 模拟器 App 前配置源码或资源标记。

需要配置时，从宿主已解析的同版本 MobileUse Git 依赖查找完整的 `sdk/ios/locate` 工具目录：

- SwiftPM：当前工程实际的 `SourcePackages/checkouts` 中 MobileUse 的 checkout。
- CocoaPods：Podfile 所在目录下的 `Pods/MobileUse/sdk/ios/locate`。

核对 `prepare.py`、`Package.swift` 和 `Sources/MarkViews`，不要单独下载脚本或重复 clone MobileUse。将完整工具复制到临时目录，遵循 [iOS 接入指南](https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/ios/README.md#源码定位)，仅为需要定位的文件配置 Debug 模拟器构建，保留原始源码及资源，不影响 Release 和真机。重新构建启动后取得新引用再定位。

## 缺少位置或查询失败

- `ok=true` 且 `kind=unavailable` 表示已确认目标但缺少可用来源。读取 `reason`，检查构建是否包含相应标记，或改查有来源的外层组件。
- `STALE_REF` 时在当前连接重新取引用。`NOT_FOUND` 时核对设备、进程和引用。`NOT_HITTABLE` 时检查目标是否已挂载，恢复后重新查询。
- `AMBIGUOUS` 时先确认应用进程，再核对当前界面能否唯一识别目标。`APP_NOT_FOREGROUND` 时恢复目标应用到前台。`UNSUPPORTED` 时检查 SDK 是否提供定位能力。
