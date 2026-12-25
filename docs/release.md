# 发布 SDK 与 CLI

## 准备版本

在仓库根目录执行 `pnpm run version:set 0.2.0`（替换为目标版本）。命令更新 `VERSION`、各组件的版本声明、中英文 README 和三端接入示例，重新生成并校验 Agent Skill。Android XML 定位插件和 Gradle Marker 打包时直接读取 `VERSION`。协议版本独立维护。

手动编辑 `VERSION` 后可用 `pnpm run version:sync` 同步。更新 `CHANGELOG.md`，运行 `pnpm run check`，将版本和文档改动一起提交。

## GitHub Actions 自动发布

将审核过的发布提交推送到 `main`，确认检查通过后，在该提交创建并推送版本标签。以下命令会正式发布。

```sh
tag="v$(cat VERSION)"
git tag "$tag"
git push origin "refs/tags/$tag"
```

[Release packages](../.github/workflows/release.yml) 使用 GitHub 托管 runner。手动运行只构建候选，不发布。推送 `v*` 标签时按以下顺序执行。

1. macOS 核对提交属于 `main`、标签等于 `v<VERSION>`，检查版本、CHANGELOG 和工作区，运行发布测试。生成并离线安装验证 npm 包，暂存 Maven 产物。上传 `candidate`，把清单摘要传给发布作业。
2. `central` 环境核对清单、远端标签和两个注册表，记录上传意图后签名并上传。等待 31 个文件全部可见并逐字节验证。
3. `npm` 环境复核同一候选和 Central 产物，通过 OIDC 发布并复验 tarball 和 dist-tag。
4. 在现有标签上用 CHANGELOG 对应章节创建 GitHub Release。beta、rc 标为预发布。SwiftPM、CocoaPods 和 Flutter 共用该 Git 标签。

两个环境均应限制到受信任的版本标签，控制标签创建权限。仅 `central` 需要签名和 Portal 凭据。为 npm 配置下文的 Trusted Publishing。发布前检查 CHANGELOG 正文和安装命令，已公开的标签和包不能通过重跑覆盖。

失败时在原运行选择 **Re-run failed jobs**，保留原候选。内容一致的公开产物会跳过。Central 上传前保存 `central-upload-v<VERSION>` artifact，若已有记录但尚未公开，先查 Portal 和日志中的 deployment ID。仅在确认失败且无在途请求后，才可归档并移除对应上传记录，再重试。artifact 有保留期，过期后不能据其缺失推断从未上传。不要并发执行本机发布。

## 独立设备验收

五宿主验收可在配有 Android 设备和 iOS 模拟器的 Mac 上独立执行。准备 Python 3.11+、Node 24、pnpm、Flutter、Xcode、CocoaPods、JDK 和 Android SDK。Android 原生宿主从候选 Maven 仓库解析 SDK、插件实现和 Marker，检查 Debug XML 标记及 Release 隔离。iOS 原生宿主分别用 SwiftPM 和 CocoaPods 锁定同一提交，再加上 Flutter 两端。自动发布不依赖自建 runner，本机手动发布仍需完整的[验收记录](../e2e/distribution/evidence.py)。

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

发布时先在临时私有目录复制候选和验收记录，再核验两项摘要，预检、上传和公开复验只使用该副本。每次写入前检查 npm、标签和 Central 三方。目标已一致时跳过，任一冲突、服务异常或发现 Central 在途记录时不写入。本机须提前导出下文的 `CENTRAL_STATE_DIR`。不要并发发布。网络中断后先复验，尚在同步时等待，确认没有在途请求后再重试原候选。禁止强推、移动标签或用另一份构建替换同版。记录每个渠道的结果和未发布项。

验收通过后，以下命令会正式发布所选渠道。将 CHANNEL 设为 npm 或 tag，Central 另见下文。

```sh
python3 -B scripts/release.py publish --commit "$SHA" --digest "$DIGEST" \
  --acceptance-digest "$ACCEPTANCE_DIGEST" --channel "$CHANNEL"
python3 -B scripts/release.py verify --commit "$SHA" --digest "$DIGEST" --channel "$CHANNEL"
```

- **npm** 首次可使用本机 npm 登录与交互式二次验证，确认有包的发布权限。Actions 使用 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)，为包配置 MimicHunterZ/MobileUse、`release.yml`、环境 `npm` 和直接发布权限，要求 npm ≥ 11.5.1。无需 NPM_TOKEN。正式版使用 latest，预发布使用 beta 或 rc。强制默认与作用域注册表均为官方 npm，复验包名、版本、dist-tag、SHA-512 integrity 及官方 dist.tarball 下载内容。
- **tag** 本机使用有写入权限的 gh 登录，Actions 使用 `contents: write`。只创建新引用，复验远端标签解析到的提交。发布后用真实 Git URL 重跑两个宿主的依赖解析。
- **central** 通过版本标签自动签名上传，本机发布时显式选择 `publish` 和 `central`。候选构建、P5 验收和其他渠道均无需 Portal 凭据。

## Maven Central 凭据与本机发布

确认 [Central Portal](https://central.sonatype.org/publish/publish-portal-api/) 已验证命名空间、用户令牌有效、签名公钥可检索。本机需要 GnuPG、发布私钥及完整的 `SIGNING_FINGERPRINT`。本机发布时将 `CENTRAL_STATE_DIR` 指向仓库外的持久化目录，保留历史记录。Actions 使用 `central` 环境的 `CENTRAL_TOKEN`、`SIGNING_FINGERPRINT`、`SIGNING_KEY`（ASCII 私钥）和 `SIGNING_PASSWORD`（私钥口令），只在临时密钥环中签名。两种入口的上传记录互相独立，切换前必须检查 Portal。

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

## 发布说明

`python3 -B scripts/release.py notes` 只从 CHANGELOG.md 提取当前 VERSION 对应的唯一非空二级标题正文，支持 `## [0.1.0] - 日期` 或 `## v0.1.0`，输出到标准输出。推送标签前核对输出内容。
