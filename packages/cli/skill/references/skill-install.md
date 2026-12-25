## 使用场景与示例

升级 CLI 后重新安装随包手册，默认写入 `~/.agents/skills/mobileuse`。只想供当前项目使用时，指定项目的 Skill 父目录。

```bash
mobileuse skill install
mobileuse skill install --dir .agents/skills
```

## 结果判断与异常处理

打开返回目录中的 `SKILL.md`，核对版本与 `mobileuse --version` 的 `data.cli` 一致。遇到链接、自定义文件或手工编辑时，先备份并移走原目录，或选择其他父目录。
