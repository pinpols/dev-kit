# Skills 迁移

legacy/agent-security-scan.sh 为会话 V4 快照；skillsctl、skills-unify.sh 和维护手册为历史快照，不保证等同当前 Mac。先用 `shasum -a 256 ~/bin/skillsctl ~/bin/skills-unify.sh ~/bin/agent-security-scan.sh` 比对，不自动替换任何文件。原有工具继续使用。

迁移遵循[设计文档 §14.1.1](design.md#1411-shell-与-python-编码边界)。旧 Shell 脚本只作对照。用相同输入比较参数、退出码、盘点与去重结果、行为分析、双引擎状态、缓存命中和报告路径。差异需记录原因和回归用例，验证前保留原入口。

## V1.4 W1 迁移状态

- 新旧入口并存：新增 `devctl skills ...`，未注册 `skillsctl` 兼容入口，未改动 `~/bin`。
- 数据库：`001_initial.sql` 建立迁移表；`002_security_audit.sql` 增加扫描任务、资产/来源、发现、缓存、复核与隔离记录。启动时按版本顺序应用，校验 SHA-256；失败不覆盖旧库。
- 缓存：旧报告缓存不迁移。新缓存键含引擎/规则/可执行文件/参数/扫描深度/内容/路径上下文/超时；失败、超时、解析异常和 `FAILED` 完整性一律不写缓存。
- 复核：误报按 finding fingerprint 精确记录，内容、引擎版本或规则指纹变化后自动失效，原始发现与证据始终保留。
- 隔离：使用 quarantine 目录 + manifest，只能显式 `--yes` 执行，恢复时校验哈希且拒绝覆盖已存在路径；没有删除入口。
- 回滚：Git 回退代码；迁移失败保留旧库；隔离按 manifest 恢复；报告目录不自动删除。

## 本机核对

- 已确认安装：Cisco `skill-scanner 2.3.3`、NVIDIA `SkillSpector v2.13.9`。
- 真实样本、命令、退出码与脱敏规则见 `tests/fixtures/scans/fixture_manifest.json` 与 `PROVENANCE.md`。
- 2026-12-13 核对 SHA-256（本机 / 快照，列出前缀）。`skillsctl` 为 `69c24938 / 1d89f20c`，`agent-security-scan.sh` 为 `686f1fb6 / e1683cb0`，仅 `skills-unify.sh` 完整哈希一致。未确认本机脚本版本号，切换前仍须重新核对版本、完整哈希与行为。
- 已完成临时 HOME 的新旧盘点对照、双引擎小样本计时和 CLI 隔离恢复。未验证全量真实资产或视觉效果，见[验收记录](cli-acceptance.md)。新隔离计划将目标路径与数据库记录绑定，升级前未执行的计划需要重新生成。

## Python → TypeScript + Bun 迁移（提案）

方案见[设计 §17](design.md#17-typescript--bun-迁移专项设计v20)与 [ADR-002](adr-002-typescript-bun.md)。批准前本仓库继续以 Python V1.4 为准，上文 Skills 迁移状态不变；本节只在各阶段完成后追加实测记录、已知限制与回滚步骤。
