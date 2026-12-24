# 发布 SDK 与 CLI

[Release packages](../.github/workflows/release.yml) 只接受手动触发。默认生成候选包，不上传到公开渠道。首发分别选择 npm、Maven Central 和 Git 标签。SwiftPM、原生 CocoaPods 和 Flutter 共用 `v<VERSION>` Git 标签。GitHub Release 正文另行审批。

## 固定候选

在 main 上指定已审核的完整提交 SHA，选择 `candidate`。macOS runner 使用 Node 24、pnpm、Xcode、JDK 21 和 Android SDK 构建 CLI 内置工具。候选始终包含 Android 宿主验收用的本地 Maven 仓库，构建和验收无需 Central 凭据。

同一运行的 acceptance 作业在带 `mobileuse-p5` 标签的隔离 Apple Silicon runner 上执行 P5 验收。仅允许可信 main 工作流使用该 runner，将 acceptance 环境限制到 main。预装 Python 3.11+、Node 24、Flutter、Xcode、CocoaPods、JDK 和 Android SDK，在环境变量配置中指定已启动的专用测试设备 `P5_ANDROID_SERIAL`、`P5_IOS_UDID`。该作业独立安装 pnpm 依赖，检查 Flutter 探针所需的 yaml 模块，并用 Android 验收工程预热 Gradle 缓存，再执行离线宿主构建。未配置 runner 时可在本机完成整套流程。

Android 原生宿主只从候选 Maven 仓库解析 SDK、插件实现和 Marker，检查 Debug XML 标记及 Release 隔离。iOS 原生宿主分别用 SwiftPM 和 CocoaPods 锁定同一提交，再加上 Flutter 两端，共五个宿主。旧版四宿主记录不能用于新候选。

保存成功运行的 ID、提交、VERSION 和摘要中的两项 SHA-256（manifest.json 和 acceptance.json）。工作流单独保存验收程序输出的摘要。发布只从该运行下载 candidate、acceptance 和 acceptance-digest 三份 artifact，按 [P5 校验器](../e2e/distribution/evidence.py) 核对提交、版本、清单、CLI tarball 和五个宿主的构建摘要、依赖锁摘要及检查结果。缺失或失败时停止。

后续 Actions 操作填写同一 `commit`、`candidate_run`、`digest`，每次选一个 `channel`。工作流要求该 SHA 仍是 dispatch 时的 main。若 main 已前进，在干净的原提交工作区使用留存的候选和摘要，避免重建。

| operation | 行为 |
| --- | --- |
| inspect | 只读预检。不存在时报告 absent，冲突或查询异常时失败 |
| publish | 验收后才执行。内容一致时跳过，不存在时发布并轮询公开渠道 |
| verify | 只读复验，渠道缺失或不一致均失败 |

## 本机演练与重试

在干净的候选提交上安装依赖。已有 Actions 候选时，用 `gh run download "$RUN_ID" --name candidate --dir artifacts/candidate` 取回原件，跳过本地构建。目录须为空。若从本机构建，使用以下命令并保存输出的清单摘要。

```sh
SHA=$(git rev-parse HEAD)
pnpm install --frozen-lockfile
pnpm run version:check
python3 -B scripts/release_test.py
python3 -B scripts/release.py candidate --commit "$SHA"
```

将 DIGEST 设为候选清单摘要，在可信工作区执行验收。GIT_URL 指向可读取该 SHA 的 Git 仓库。仅信任本机验收程序生成的 `artifacts/distribution/acceptance.json`，不要手填、修改或从其他来源复制。该文件没有独立签名。

```sh
python3 -B e2e/distribution/accept.py --commit "$SHA" --digest "$DIGEST" \
  --android "$ANDROID_SERIAL" --ios "$IOS_UDID" --url "$GIT_URL"
```

将验收成功时最后一行输出的 SHA-256 单独保存为 `ACCEPTANCE_DIGEST`，重试也沿用该值。不要在发布时从当前验收文件重新计算。

以下命令只读。

```sh
python3 -B scripts/release.py inspect --commit "$SHA" --digest "$DIGEST" --channel npm
python3 -B scripts/release.py inspect --commit "$SHA" --digest "$DIGEST" --channel tag
python3 -B scripts/release.py inspect --commit "$SHA" --digest "$DIGEST" --channel central
```

发布时先在临时私有目录复制候选和验收记录，再核验两项摘要，预检、上传和公开复验只使用该副本。每次写入前检查 npm、标签和 Central 三方。目标已一致时跳过，任一冲突、服务异常或发现 Central 在途记录时不写入。本机须提前导出下文的 `CENTRAL_STATE_DIR`。Actions 的 npm 和 tag 作业先由 `mobileuse-central` runner 只读检查共享状态。不要并发发布。网络中断后先复验，尚在同步时等待，确认没有在途请求后再重试原候选。禁止强推、移动标签或用另一份构建替换同版。记录每个渠道的结果和未发布项。

验收通过后，以下命令会正式发布所选渠道。将 CHANNEL 设为 npm 或 tag，Central 另见下文。

```sh
python3 -B scripts/release.py publish --commit "$SHA" --digest "$DIGEST" \
  --acceptance-digest "$ACCEPTANCE_DIGEST" --channel "$CHANNEL"
python3 -B scripts/release.py verify --commit "$SHA" --digest "$DIGEST" --channel "$CHANNEL"
```

- **npm** 首次可使用本机 npm 登录与交互式二次验证，确认有包的发布权限。Actions 使用 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)，为包配置 MimicHunterZ/MobileUse、`release.yml`、环境 `npm` 和直接发布权限，要求 npm ≥ 11.5.1。无需 NPM_TOKEN。正式版使用 latest，预发布使用 beta 或 rc。强制默认与作用域注册表均为官方 npm，复验包名、版本、dist-tag、SHA-512 integrity 及官方 dist.tarball 下载内容。
- **tag** 本机使用有写入权限的 gh 登录，Actions 使用 `contents: write`。只创建新引用，复验远端标签解析到的提交。发布后用真实 Git URL 重跑两个宿主的依赖解析。
- **central** 仅在显式选择 `publish` 和 `central` 时签名上传。候选构建、P5 验收和其他渠道均无需 Portal 凭据。

建议将各发布环境限制到 main，并按需配置审批。任何渠道的操作均不会创建 GitHub Release。

## Maven Central 首发

确认 [Central Portal](https://central.sonatype.org/publish/publish-portal-api/) 已验证命名空间、用户令牌有效、签名公钥可检索。本机需要 GnuPG、发布私钥及完整的 `SIGNING_FINGERPRINT`。所有发布入口将 `CENTRAL_STATE_DIR` 指向同一已挂载、可写、位于仓库外的持久化目录，保留历史记录。Actions 的 central 环境通过变量提供此路径，使用带 `mobileuse-central` 标签的受控 runner。仅 Actions 需要将可非交互签名的 ASCII 私钥作为 SIGNING_KEY 导入临时密钥环，并配置 SIGNING_FINGERPRINT 和 CENTRAL_TOKEN 两项 secret。

macOS 本机可直接使用受口令保护的私钥。以下示例中，`KEYCHAIN_ACCOUNT`、`GPG_SERVICE` 和 `PORTAL_SERVICE` 指向已有钥匙串条目。Portal 条目存放 Bearer 后的编码值，不含前缀。使用同一个 GPG agent，先通过 stdin 预热签名缓存，再立即打包。口令不写入命令参数或环境变量。先按上文完成验收并核对 SHA、DIGEST 和预检结果。**以下命令会正式发布**。

```sh
(
  set -euo pipefail
  set +x
  export CENTRAL_STATE_DIR SIGNING_FINGERPRINT
  python3 -B scripts/release.py inspect --commit "$SHA" --digest "$DIGEST" --channel central
  security find-generic-password -a "$KEYCHAIN_ACCOUNT" -s "$GPG_SERVICE" -w |
    gpg --batch --pinentry-mode loopback --passphrase-fd 0 --local-user "$SIGNING_FINGERPRINT" \
      --output - --detach-sign artifacts/candidate/manifest.json >/dev/null
  CENTRAL_TOKEN=$(security find-generic-password -a "$KEYCHAIN_ACCOUNT" -s "$PORTAL_SERVICE" -w)
  export CENTRAL_TOKEN
  python3 -B scripts/release.py publish --commit "$SHA" --digest "$DIGEST" \
    --acceptance-digest "$ACCEPTANCE_DIGEST" --channel central
)
```

[打包脚本](../sdk/android/central/bundle.py) 逐项签名并校验五个 SDK 模块、XML Locate 插件及其 Gradle Marker 的 31 个文件。签名失败时尚未上传。发布脚本在上传前独占创建以 VERSION 命名的状态文件，再以 AUTOMATIC 上传，Portal 校验通过即公开。收到响应后记录 deployment ID。超时、响应丢失或仅部分文件可见时保留状态文件，查询 Portal，仅在确认部署失败且无在途请求后人工归档该文件再试。

使用 `python3 -B scripts/release.py verify --commit "$SHA" --digest "$DIGEST" --channel central` 独立复验，无需凭据。脚本从 repo.maven.apache.org 下载全部 31 个文件并逐字节核对。文件部分可见时，上传后的轮询会继续等待，独立检查会报错。只有全部一致才记录为发布成功。

## 正文草稿

`python3 -B scripts/release.py notes` 只从 CHANGELOG.md 提取当前 VERSION 对应的唯一非空二级标题正文，支持 `## [0.1.0] - 日期` 或 `## v0.1.0`，输出到标准输出。按实际渠道状态核对全文，交负责人明确确认。正文有实质变更须重新确认。
