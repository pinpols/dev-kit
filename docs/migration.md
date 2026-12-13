# Skills 迁移

legacy/agent-security-scan.sh 为会话 V4 快照；skillsctl、skills-unify.sh 和维护手册为历史快照，不保证等同当前 Mac。先用 `shasum -a 256 ~/bin/skillsctl ~/bin/skills-unify.sh ~/bin/agent-security-scan.sh` 比对，不自动替换任何文件。原有工具继续使用。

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
- 本机 `~/bin/skillsctl` 当前 SHA-256 与 `legacy/SHA256SUMS` 快照不一致（`69c249...` vs `1d89f2...` 前缀），切换前需重新核对行为，不得假定 legacy 与现网一致。
- 尚未执行全量真实扫描、真实 Skill 隔离演练、视觉验收或性能基准。
