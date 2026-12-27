# 本地开发与示例验证

本页供 MobileUse 维护者从仓库源码构建、测试和验证工具。

查询应用界面和按引用操作需要接入 SDK。未指定应用时，按全屏像素坐标操作或发送按键只需连接设备。iOS 输入取决于[模拟器的 HID 支持](architecture/ui-input.md#4-设备后端与框架扩展)。

## 从源码运行

在仓库根目录使用 Node.js 24+ 和 [仓库指定的 pnpm](../package.json)。构建包含 Android 拖动辅助程序，需要 JDK 17+、Android SDK Platform 和 Build Tools，非默认安装路径设置 `ANDROID_HOME`。macOS 构建还需要 Xcode 和 iOS Simulator SDK。

Linux 从源码构建时，[日志管道检测模块](../packages/cli/native/build-log-pipe.sh)需要 C 编译器（默认 `cc`，可用 `CC` 指定）和 Node.js 头文件。默认查找 Node.js 安装目录下的 `include/node`，其他位置用 `NODE_INCLUDE_DIR` 指向包含 `node_api.h` 的目录。npm 包已包含 Linux x64、arm64、ppc64le 和 s390x 模块，其他架构可在目标主机从源码构建。

以下示例使用 Bash 或 Zsh 和 `jq`。

```sh
pnpm install --frozen-lockfile
pnpm run build
mobileuse() { node packages/cli/dist/bin.mjs "$@"; }
mobileuse --version
mobileuse devices
```

`mobileuse` 会按需启动守护进程。Android 设备需能通过 `adb` 访问，iOS 模拟器需已启动。升级已有工作区时先看[版本与连接](../.agents/skills/mobileuse/SKILL.md#版本与连接)。

## CI 检查范围

日常改动通过 PR 合入 `main`。[CI](../.github/workflows/ci.yml) 比较两个分支的共同祖先与 PR 最新提交。同一 PR 推送新提交时，取消上一轮检查。合入前需与最新 `main` 同步并通过 `CI result`。该检查汇总所有作业的结果。按范围跳过的平台不影响合入，任何作业失败或取消都会阻止合入。

[选择脚本](../scripts/ci-changes.ts) 合并所有变更文件涉及的检查，移动文件时同时考虑新旧路径。只改普通文档时，`Select checks` 在 Ubuntu 上校验版本、链接和索引。其他改动都执行 `pnpm run check`，再按依赖运行平台检查。例如 Compose 改动只加跑 Android，Android Core 改动还会验证 Flutter Android 桥接和最低版本宿主。CLI Skill 源文与生成文件随 CLI 检查。共享协议、`VERSION`、CI 配置、未识别路径及无法可靠比较的改动执行全量检查。

`Select checks` 同时列出原有检查、[按变更路径选中的套件](../scripts/ci-e2e.ts)和[最终设备矩阵](../scripts/ci-matrix.ts)。过渡期执行两者的并集。用 `node scripts/ci-changes.ts --dry-run e2e/ios/logs.e2e.ts e2e/input.ts` 比较并集与仅按影响范围执行的结果。新增套件时登记[平台和设备要求](../e2e/suites.ts)。

APK 检查只构建产物。原生 Android 验收使用 GitHub 托管 Linux 上的一次性 API 35 x86_64 模拟器。iOS 的安装包检查与独立套件分开排队，只有前者等待正式 tarball。每个设备任务按[验收计划](../e2e/README.md#定向执行)运行，`CI result` 核对必跑作业、Flutter 工具链版本、实际通过的测试与提交。Flutter Android 需要 ARM64，双机及跨端隔离需要额外设备。受影响时，摘要单列这些待验项和命令。

普通 PR 合入后不再触发 CI。`main` 上修改 `VERSION` 时，自动对[待发布提交](release.md#等待-ci-并正式发布)执行全量检查。需要手动跑全量时，在 Actions 选择 **CI → Run workflow**，或执行 `gh workflow run ci.yml --ref main`。这不会发布软件包。

新增检查作业时，将其加入 `result.needs`，并按依赖更新[分流用例](../scripts/ci-changes.test.ts)。分支保护依赖固定的检查名称 `CI result`。

## 读取界面并点击一次

在同一终端将 `MOBILEUSE_DEVICE` 设为 `devices` 返回的设备 `id`。已有 Debug 应用时，启动应用并保持前台。也可以按[设备验收](../e2e/README.md)安装 Demo。退出已运行的 Demo，再选择下方对应平台的命令启动示例。

```sh
export MOBILEUSE_DEVICE='<设备 id>'
```

- Android 计数器使用 `state-counter-increment`，点击后当前值加一。
  ```sh
  adb -s "$MOBILEUSE_DEVICE" shell am start -W -n io.github.mimichunterz.mobileuse.demo/.debug.CaseCatalogActivity --es scene state/counter
  ```
- iOS 模拟器的重叠按钮场景使用 `overlay-over`，点击后“等待操作”变为“上层按钮”。
  ```sh
  xcrun simctl launch "$MOBILEUSE_DEVICE" io.github.mimichunterz.mobileuse.demo -scenario overlay
  ```

等界面出现后执行 `mobileuse apps`，用 `data.apps` 中前台进程的 `target` 设置 `MOBILEUSE_APP`。将 `button_id` 换成页面上的标识。以下命令只在唯一匹配时点击，子 Shell 退出时释放设备锁。

```sh
export MOBILEUSE_APP='<应用 target>'
button_id='overlay-over'
(
  set -e
  MOBILEUSE_LOCK=$(mobileuse lock | jq -er '.data.lockId')
  export MOBILEUSE_LOCK
  trap 'mobileuse unlock' EXIT
  mobileuse tree
  ref=$(mobileuse find --id "$button_id" | jq -er '.data.matches | select(length == 1) | .[0].ref')
  mobileuse tap "$ref"
)
```

iOS 示例的一次实际输出如下，省略快照路径和其他节点。引用编号以当次查询为准。

```text
tap @822 sent
snapshotId: snap_15
diff:
  ~ Text @924 "上层按钮"
  ~ AccessibilityNode @930 label="上层按钮" value="开始、上层按钮"
```

`sent` 表示设备后端已发送输入。核对 `diff` 中的新增、移除和修改，确认应用效果。`find` 保留上次全局 `tree` 的比较基线。若回执显示 `ui: unavailable`，先重新读取界面，避免重复点击。脚本需要[完整回执](../.agents/skills/mobileuse/SKILL.md#判断输入结果)时，在上面的点击命令中加上 `--format json`。

## SDK 本地开发接入

以下只用于开发或验证本仓库 SDK，不是普通宿主接入已发布版本所需的步骤。

- Android：在宿主 `settings.gradle.kts` 顶层使用 `includeBuild("/path/to/MobileUse/sdk/android")` 替代 Maven 坐标；仓库 Android Demo 与 SDK 同属一个构建，直接使用 `project(...)`。
- XML Locate Gradle 插件：在 `pluginManagement` 中使用 `includeBuild("/path/to/MobileUse/sdk/android/xml-locate-plugin")`，此时省略插件版本。
- iOS CocoaPods：以相对 Podfile 的 `:path => '../MobileUse'` 替换 Git 地址与标签。
- Flutter：`flutter pub add --dev mobileuse_flutter --path=/path/to/MobileUse/sdk/flutter/mobileuse_flutter`。

## 维护命令手册

修改 [CLI 命令定义](../packages/cli/src/definitions/)和[操作指导](../packages/cli/skill/)后运行 `pnpm run skills:generate`，核对并一并提交[分发目录](../.agents/skills/mobileuse/)的变化。`pnpm run skills:check` 只读检查文件集合、内容、索引和包内链接。安装依赖后即可运行这两条命令。`codegen` 和 `codegen:check` 在处理协议后分别执行对应步骤，CI 通过 `pnpm run check` 在构建前检查。

每条命令对应一份 `references/<命令路径>.md` 源文，路径中的空格换为连字符。改名或删除命令时，同步调整源文与文档链接。生成器用页尾的校验和核对相对路径和正文，只自动移除内容完整的旧生成页。遇到人工改动或来源不明的文件，先保留到分发目录外，将需要的内容合入源文后重新生成。
