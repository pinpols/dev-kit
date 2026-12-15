# Mac Skills 与插件维护手册

更新：2026-12-13。适用：当前 Mac 的 CC Switch 共享仓库及各 Coding Agent。

## 一次性安装

将 `skillsctl` 下载到 Downloads；已有两个原始脚本保留，不覆盖。

```bash
mkdir -p ~/bin ~/Documents
cp ~/Downloads/skillsctl ~/bin/skillsctl
chmod 700 ~/bin/skillsctl
# 如果 ~/bin 尚未加入 PATH，仅追加一次
line='export PATH="$HOME/bin:$HOME/.local/bin:$PATH"'
grep -Fxq "$line" ~/.zshrc 2>/dev/null || printf '\n%s\n' "$line" >> ~/.zshrc
export PATH="$HOME/bin:$HOME/.local/bin:$PATH"
skillsctl doctor
```

如果原始脚本缺失，将对应下载文件复制到 `~/bin/`：`skills-unify.sh`、`agent-security-scan.sh`。如缺少 Cisco，尝试 `uv tool install cisco-ai-skill-scanner`（若失败，查看安装错误）；NVIDIA 已在本机 PATH 中检测到，无需重复安装。若缺少 uv，可使用 `brew install uv`。

## 日常命令

| 命令 | 用途 |
|---|---|
| `skillsctl check` | 只读预演整理（生成日志） |
| `skillsctl apply` | 正式合并，先输入 yes 确认；自动备份原件 |
| `skillsctl scan` | Cisco + NVIDIA 扫描，自动加入 CC Switch 主仓库 |
| `skillsctl scan --timeout 300` | 单引擎单项超时 300 秒 |
| `skillsctl scan --no-open` | 扫描后不打开浏览器 |
| `skillsctl scan --extra /path/to/project` | 增加扫描目录 |
| `skillsctl reports` | 打开两个报告目录 |
| `skillsctl doctor` | 检查依赖、脚本存在及 Shell 语法 |

推荐顺序：安装或更新前审计可信来源；安装后 `skillsctl scan`，复核风险；`skillsctl check`，如有 PLAN，退出 Agent 并暂停同步后再 `skillsctl apply`，最后再次 check。没有 PLAN 不需要 apply。

## 当前基线

2026-12-13 最后一次预演：SHARED 276，SKIP 349，CONFLICT 4，WARN 10，无 PLAN/ERROR；累计转换 38 个副本。共享条目不是唯一 Skills 数量。4 个冲突（be-acceptance、fe-acceptance、convention-audit、refactor-audit）暂时保留。10 个候选路径警告不强制创建。以上来自用户终端日志，不代表运行时加载验证或安全通过。

主仓库 `~/.cc-switch/skills`；`~/.agents/skills` 当前指向 `~/.claude/skills`，后者含共享链接及独立条目。原生 Plugins、Hooks、MCP 配置及 Ark CLI 专属条目不由整理脚本修改。手动迁移条目是否已被 CC Switch 登记，需要在应用中确认。避免多个管理器更新同一个 Skill。

## 报告

- `~/skills-reports/`：unify.log、report.json、实际合并时的 backup/。保留备份。
- `~/agent-security-reports/`：index.html、summary.md、results.csv、findings.csv、inventory.json、coverage.json、原始引擎报告及日志。
- PLAN 可合并；SHARED 已共享；CONFLICT 保留不同版本；WARN 检查缺失路径或权限；ERROR 需调查。
- 双引擎高危优先停用人工审查；单引擎高危也需复核；未完成审计不算安全；未报告风险不等于安全。

扫描器缺失时仍运行另一引擎，单项失败继续。现有扫描脚本的引擎参数及 JSON 兼容性仍需要本机实测；检查原始日志。静态扫描主要针对 Skills，非 Skill 插件配置仅盘点，不能替代插件源码、Hooks、MCP 和运行时网络审计。未主动启用云端 LLM 分析，但不保证完全离线。报告可能含敏感本地路径，不要直接公开。

## 回滚

原件位于对应 `~/skills-reports/<运行目录>/backup/`。需要恢复单个 Skill 时先暂停同步，确认当前目标确实是此次创建的软链接，再移除该链接（不要递归删除目录），将对应备份移回原位置。遇到不确定情况先保留现状与备份。
