# 发布 SDK 与 CLI

**推送版本标签会正式发布。** 只准备版本时，在推送标签前停下。手动运行 [Release packages](../.github/workflows/release.yml) 只构建和检查候选包。签名与上传在 CI 执行，发布前另需专用设备完成[手工验收](#等待-ci-并正式发布)。

## 准备并提交版本

在仓库根目录使用已登录的 `gh`、Python 3.11+ 和[开发工具链](development.md#从源码运行)。

在 macOS 本地[构建 npm 包](../scripts/npm-pack.ts)还需 Node.js 头文件、支持 Linux 目标的 LLVM Clang 和 LLD。构建脚本自动查找 Homebrew 的 `llvm` 或版本化安装，也可用 `LLVM_BIN` 指定工具目录。若 `ld.lld` 单独安装，将其所在目录加入 `PATH`。

以下示例在同一 Bash 会话执行，每步成功后再继续。将 `0.1.3` 换成目标版本，也支持 `0.1.3-beta.1` 和 `0.1.3-rc.1`。

```bash
version=0.1.3
tag="v$version"
git status --short --branch
git fetch origin --tags
git tag --list "$tag"
git log --oneline origin/main..main
```

确认工作区干净、没有无关提交且版本未发布。发现同名标签或已有部分产物时，转到[失败恢复](#失败恢复)。有未提交改动时保留原工作区，另用干净工作区操作。

```bash
git switch -c "release/$tag" origin/main
pnpm install --frozen-lockfile
pnpm run version:set "$version"
git diff --stat
```

`version:set` 同步 `VERSION`、组件版本、README 和三端接入示例，并重新生成 Agent Skill。Android XML Locate 插件和 Gradle Marker 打包时读取 `VERSION`。协议版本独立维护。手动修改 `VERSION` 后用 `pnpm run version:sync` 同步。

根据上次发布以来的改动，在 [CHANGELOG.md](../CHANGELOG.md) 顶部添加唯一的版本章节，例如 `## [0.1.3] - YYYY-MM-DD`，填写实际日期、用户可见变化及必要的迁移步骤。以下 `notes` 命令输出的正文会直接用于 GitHub Release。

```bash
python3 -B scripts/release.py notes
pnpm run check
git diff --check
git diff
```

核对改动只包含本次发布内容，再提交并创建版本 PR。

```bash
git add -u
git diff --cached --stat
git commit -m "release: $tag"
git push -u origin "release/$tag"
pr=$(gh pr create --base main --head "release/$tag" --title "release: $tag" --body "$(python3 -B scripts/release.py notes)")
```

## 等待 CI 并正式发布

等待版本 PR 通过[合入检查](development.md#ci-检查范围)。如果 `main` 已更新，先同步分支并等待新一轮检查。

```bash
gh pr checks "$pr" --watch &&
  gh pr merge "$pr" --rebase --match-head-commit "$(git rev-parse HEAD)"
```

发布回归以待打标签的提交为准。rebase 会改变提交号，从已合入的 PR 读取 `sha`。`main` 上的推送包含 `VERSION` 变更时，[CI](../.github/workflows/ci.yml) 自动启动发布回归。

```bash
git fetch origin main
sha=$(gh pr view "$pr" --json state,mergeCommit --jq 'select(.state == "MERGED") | .mergeCommit.oid')
test -n "$sha" && git merge-base --is-ancestor "$sha" origin/main
ci_event=push
```

若后续修复未修改 `VERSION`，将 `pr` 设为已合入的修复 PR，重新执行上面的命令获取 `sha`。确认它仍是 `main` 最新提交后，手动启动发布回归。在 Actions 的 **CI → Run workflow** 中勾选 `release`，或运行以下命令。

```bash
ci_event=workflow_dispatch
test "$sha" = "$(git rev-parse origin/main)" && gh workflow run ci.yml --ref main -f release=true
```

按事件和提交查找运行，若暂未查到，稍后只重试查询。CI 失败时先排查。

```bash
ci_id=$(gh run list -w ci.yml --event "$ci_event" --branch main --commit "$sha" --json databaseId --jq '.[0].databaseId // empty')
test -n "$ci_id" && gh run watch "$ci_id" --exit-status &&
  gh run view "$ci_id" --json url --jq .url
```

打开运行摘要，确认 `Select checks` 标明 **`Release regression`**。默认手动运行的 `Full CI` 只覆盖[基础矩阵](development.md#ci-检查范围)。同一提交有多次运行时，将 `ci_id` 设为发布回归的运行 ID，再核对同一 `sha` 的两部分结果。

- **自动检查**以 `CI result` 通过为准。发布矩阵按[套件清单](../e2e/suites.ts)执行 Android API 35 原生套件和 instrumentation、iOS 18.5 与 26.0 的全部单机套件、Flutter iOS 26.0 套件及两项离线 APK 检查。
- **手工验收**在干净工作区检出 `$sha` 后执行。按摘要中 `Additional checks requiring dedicated devices` 的命令验证 [Flutter Android ARM64](../e2e/README.md#flutter-双端设备与发布验收)、[双 iPhone 与跨端隔离](../e2e/README.md#专项验收)。核对[每轮记录](../e2e/README.md#定向执行)中 `run.json` 的 `revision`、设备和套件，以及 `coverage.json` 的预期数和通过数。CI 仅列出这些命令，未执行的项目保留为待验。

**自动检查和手工验收全部通过后，确认正式发布再推送标签。** 标签固定在已检查的提交上。推送后 SwiftPM、CocoaPods 和 Flutter 即可通过该 Git 标签引用 SDK。

```bash
test "$(gh run view "$ci_id" --json conclusion,headSha --jq 'select(.conclusion == "success") | .headSha')" = "$sha" &&
  test "v$(git show "$sha:VERSION")" = "$tag" &&
  git tag "$tag" "$sha" &&
  git push origin "refs/tags/$tag"
```

## 跟踪和验证

按标签推送事件查找发布运行，排除同一提交的手动演练。若 ID 为空，稍后重试查询。保留 `run_id` 供排查和重试。

```bash
run_id=$(gh run list -w release.yml --event push --branch "$tag" --commit "$sha" --json databaseId --jq '.[0].databaseId // empty')
test -n "$run_id" && gh run watch "$run_id" --exit-status
```

[工作流](../.github/workflows/release.yml) 依次执行以下作业。全部成功后再报告发布完成。

| 作业 | 成功条件 |
|---|---|
| `candidate` | 提交属于 `main`，标签与 `VERSION` 一致。通过检查、npm 离线安装验证，生成包含 npm 包、Maven 文件和清单的 `candidate` artifact。 |
| `central` | 核对清单摘要、远端标签及注册表，签名上传并逐字节复验五个 Android 模块、XML Locate 插件和 Marker 的 31 个文件。 |
| `npm` | 复核 Central 产物，通过 OIDC 发布并核对 tarball、SHA-512 和 dist-tag。正式版指向 `latest`，预发布指向 `beta` 或 `rc`。 |
| `release` | 用 CHANGELOG 正文创建 GitHub Release，beta 和 rc 标为预发布。 |

```bash
gh run view "$run_id" --json headSha,conclusion,url
gh release view "$tag" --json tagName,isDraft,isPrerelease,url
npm view "@mimichunterz/mobileuse@$version" version bin dist-tags --registry=https://registry.npmjs.org/
```

核对提交、版本、`mobileuse` 命令和发布类型，交付 Release 及工作流链接。需要在真实宿主验证同一批产物时，按[五宿主验收](../e2e/distribution/README.md)执行。

## 失败恢复

先用 `gh run view "$run_id" --log-failed` 定位失败步骤。保留原标签、运行和候选包，禁止强推、移动标签或用另一份构建覆盖同版。

- **npm 已接受但暂不可见**。发布脚本约每 15 秒查询一次，最多 40 次。若仍超时，用上面的 `npm view` 等待版本和 dist-tag 可见，再重跑失败作业。若报 `ENEEDAUTH`，核对下方 Trusted Publisher 设置。
- **Central 发布未完成**。脚本约每分钟复验一次，最多 20 次。若已有 `central-upload-v<VERSION>` 上传记录、上传响应丢失或文件只公开了一部分，用日志中的 deployment ID 到 [Central Portal](https://central.sonatype.com/) 核实。处理中继续等待。只有确认失败且无在途请求后，才可归档并移除对应上传记录。记录过期也不能证明从未上传。
- **渠道内容冲突**。停止发布并报告差异。需要改代码或替换已公开产物时使用新版本。

确认可以恢复后执行 `gh run rerun "$run_id" --failed`，再用 `gh run watch "$run_id" --exit-status` 跟踪。已公开且与候选一致的产物会跳过。

## 首次配置

限制 GitHub 部署环境只允许受信任的版本标签发布，控制标签创建权限。

- `npm` 环境在包的 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) 中绑定 `MimicHunterZ/MobileUse`、`release.yml` 和环境名 `npm`，允许 `npm publish`。工作流使用 `id-token: write`，无需 npm Token。
- `central` 环境配置 `CENTRAL_TOKEN`、`SIGNING_FINGERPRINT`、`SIGNING_KEY` 和 `SIGNING_PASSWORD` 四项 Secrets。确认已验证命名空间，签名公钥可检索。
