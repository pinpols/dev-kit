# Skills 迁移

legacy/agent-security-scan.sh 为会话 V4 快照；skillsctl、skills-unify.sh 和维护手册为历史快照，不保证等同当前 Mac。先用 `shasum -a 256 ~/bin/skillsctl ~/bin/skills-unify.sh ~/bin/agent-security-scan.sh` 比对，不自动替换任何文件。原有工具继续使用；W1 先验证只读盘点、模拟引擎及实际引擎参数，再切换。旧扫描报告格式和缓存尚未迁移到新核心。
