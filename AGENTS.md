# MobileUse

面向 AI Agent 的移动端运行时工具链（monorepo）：`muse` CLI + `mused`（本机常驻守护进程，TypeScript），Android SDK（Kotlin，minSdk 26），iOS SDK（Swift 内核 + 薄 ObjC 运行时层，iOS 15+）。

## 约定
- 默认简体中文；代码标识符与技术术语保持英文。
- 协议是三端唯一契约：改 SDK / `mused` / CLI 间消息前，先改协议定义，再改各端实现。

## 包坐标
- npm：`@mimichunterz/mobileuse`（CLI，bin `muse`），其他包为 `@mimichunterz/mobileuse-<name>`。
- Maven：groupId `io.github.mimichunterz`，artifactId 以 `mobileuse-` 开头。
- Swift：模块 `MobileUse`。

## 文档
- `docs/design/discussion.md`（仅本地，不入库）— 已确认决策（D1…）与待定问题；做**架构或范围决策**前先读，新决策追加到该表。
