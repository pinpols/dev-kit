# 真实扫描样本来源

捕获时间：2026-12-13（本机 macOS Apple Silicon）。

| 引擎 | 命令 | 版本 |
|---|---|---|
| Cisco | `skill-scanner` | 2.3.3 |
| NVIDIA | `skillspector` | SkillSpector v2.13.9 |

真实命令（示例）：

```bash
skill-scanner scan ~/.cc-switch/skills/java-junit \
  --use-behavioral --format json --output cisco-java-junit.json --compact

skillspector scan ~/.cc-switch/skills/apple-hig \
  --no-llm --format json --output nv-apple-hig.json
```

实测退出码：

- Cisco 对存在 INFO 的 `java-junit` 返回 0；仅当显式 `--fail-on-severity info` 时返回 1。
- Cisco 对不存在的目录返回 1（扫描错误）。
- NVIDIA 对 `apple-hig` 返回 1，但仍生成完整 JSON（`risk_assessment.score=100`）。
- NVIDIA 对不存在的路径返回 2。
- NVIDIA 对 `arkcli-auth`/`frontend-design` 返回 0，尽管逐条发现含 HIGH。

脱敏只替换 `/Users/localuser` → `/Users/localuser`，不修改结构、严重度、分数或发现。`cisco_truncated.json` 是派生样本，不是真实完整输出。完整命令、SHA-256 与真实退出码见 `fixture_manifest.json`。
