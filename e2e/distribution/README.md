# 发布包五宿主验收

需要验证发布产物在宿主中的实际行为时，单独运行 [accept.py](accept.py)。[自动发布](../../docs/release.md) 不依赖此步骤，验收命令不会上传或发布包。

使用 Apple Silicon Mac，准备 Python 3.11+、Node 24、仓库指定的 pnpm、Flutter、Xcode、CocoaPods、JDK 21 和 Android SDK。启动专用的 ARM64 Android 模拟器和 iPhone 模拟器，等待系统就绪。测试会安装并卸载示例应用。若设备已有同名应用，换用空闲测试设备。

## 选择候选包

在与候选提交一致的干净工作区根目录执行。先保留已有的 `artifacts/candidate` 和 `artifacts/distribution`，建议每次使用新的工作区。验收启动时会清除旧的 `acceptance.json`。

```bash
sha=$(git rev-parse HEAD)
pnpm install --frozen-lockfile
pnpm run version:check
```

**验证 GitHub Actions 产物**时，设置 `run_id` 为目标发布或演练的运行 ID。确认运行属于本仓库的 `release.yml`、提交一致且 `candidate` 作业成功。下载原候选，从该作业日志的 `Manifest SHA-256` 行取得摘要并赋给 `digest`。

```bash
gh run view "$run_id" --json headSha,workflowName,jobs
gh run download "$run_id" --name candidate --dir artifacts/candidate
gh run view "$run_id" --log | grep 'Manifest SHA-256:'
```

**仅在需要自行构建候选时**，跳过上述下载，运行以下命令，将输出的清单摘要赋给 `digest`。自行构建的结果只能证明该候选通过验收。

```bash
python3 -B scripts/release.py candidate --commit "$sha"
```

## 运行验收

用 `adb devices` 和 `xcrun simctl list devices booted` 查询设备，分别设置 `ANDROID_SERIAL` 和 `IOS_UDID`。以下 Git 地址须能拉取 `sha`。Android 原生宿主在申请设备锁前用隔离目录执行 `mobileuse setup android`，本地缺少的工具链 JAR 需从 Maven Central 获取。原生 Android 宿主 APK 使用 Gradle 离线构建，首次运行前可用下面的命令准备依赖缓存。

```bash
sdk/android/gradlew -p sdk/android/maven-test --max-workers=3 \
  -Prepository="$PWD/artifacts/candidate/central" -PsdkVersion="$(cat VERSION)" \
  :view:checkGraphs :view:assembleDebug :view:assembleRelease
```

```bash
python3 -B e2e/distribution/accept.py --commit "$sha" --digest "$digest" \
  --android "$ANDROID_SERIAL" --ios "$IOS_UDID" \
  --url https://github.com/MimicHunterZ/MobileUse.git
```

[验收程序](run.py) 依次检查 Android 原生、Flutter Android、SwiftPM、CocoaPods 和 Flutter iOS。检查 Debug 接入和 Release 隔离，离线安装候选 CLI 与 Skill，验证设备发现、应用连接、锁、界面查询、源码定位、求值、点击回调、解锁及卸载。Android 还会检查 XML 定位标记和 Gradle 依赖。

[Flutter Android 宿主](flutter.py)和原生 Android 宿主共用经清单校验的 `candidate/central`。插件的 Pub 锁和 Git 检出必须指向候选 SHA。Debug 仅从该仓库解析 MobileUse，逐字节核对 App 实际使用的 SDK、桥接、core、transport 和 protocol，并打印摘要。Debug → Release → Debug 重新生成注册文件。验收不会重建 Maven 产物，也不会从公开仓库补齐缺件。提交锁定仅用于内部验收。

只有五个宿主都通过[校验](evidence.py)后才会生成 `artifacts/distribution/acceptance.json`。保存候选、提交、运行 ID、清单摘要和最后一行输出的验收记录 SHA-256。原始摘要应独立保留，复验时不要从待验文件重新生成。
