# DevKit

V1.3 设计基线 / 0.1.0 工程骨架。macOS 优先，Python 3.11+，uv。

## 快速开始

```sh
uv sync
uv run devctl --help
uv run devctl doctor
uv run devctl doctor --report
uv run pytest -q
```

这是可运行的起步骨架，不是完整 W0/W1。doctor 只检测命令可发现性；报告为三格式初始模板；SQLite 目前只读检查，迁移 SQL 尚未自动应用；各专项模块预留目录。没有注册 skillsctl 等兼容入口，避免覆盖正在使用的工具。legacy 内保留 V4 扫描脚本及历史整理/入口快照，实际本机版本需比对。报告模板还需落实完整排序、分页、原子发布及视觉验收。

## 开发顺序

阅读 docs/design.md、AGENTS.md、docs/migration.md；W0 → W1 → W2…W5。先完成测试再发布，原有 ~/bin 脚本保持不动。
