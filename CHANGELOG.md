# 变更日志（Changelog）

本文件记录 **DevKit (`devctl`)** 的主要演进与工程里程碑，遵循 [Keep a Changelog](https://keepachangelog.com/) 约定。

---

## [Unreleased]

### Added
- 新增三类高价值日常治理命令：`devctl agent auth`（离线脱敏凭据盘点）、`devctl skills collisions`（跨 Agent 同名 Skills 冲突与内容漂移核查）、`devctl agent workspaces`（OpenCode / Claude / Codex 失效与越界工作区巡检）。
- 新增自卸载与可选数据清理能力：`scripts/uninstall.sh --purge --yes` / `scripts/uninstall.ps1 -Purge -Yes`（保留非空 `quarantine/` 防误删）及免源码远程一键卸载指引。
- 新增 `.github/workflows/auto-merge.yml`（仅限仓库所有者同仓非草稿 PR 自动登记 Squash Auto-Merge 并删分支）、`CONTRIBUTING.md` 与 `CHANGELOG.md`。

### Changed
- 统一 `README.md` 主页徽标与门禁标识为 `flat-square` 风格（覆盖三平台 CI、CodeQL、Release 与 Apache-2.0 声明），并恢复标准 Apache-2.0 `LICENSE` 原文以供 GitHub 自动识别。
- `main` 分支 Ruleset 升级为强制 PR + Squash + 状态检查保护（禁止强推、禁止删除、禁止直推）。

### Fixed
- 修复扫描期间文件短暂修改与非代表副本变化可能导致的缓存一致性缺陷（引入快照隔离与全副本复核）。
- 修复隔离操作在数据库失败或目录权限异常（`EACCES`）时的事务补偿与清理状态误判问题，并规范化快照发现路径指纹。
- 加固 `agent auth`、`agent workspaces` 与 `skills collisions` 对 `EACCES`、Windows 路径、软链数据库及非法参数类型的边界处理。

---

## [2.0.0] - 2026-12

### Changed
- 完成 TypeScript + Bun（1.4.5）单文件架构迁移（T0–T6），核心保持零第三方运行时依赖，交互 TTY 工作台按需加载非全屏内联 React + Ink。
- 建立 17 条架构边界自动守卫（`test/boundary.test.ts`）、黄金语料回归（`test/golden.test.ts`）、核心模块覆盖率门槛与 `bench:ci` / `bench:cache` 确定性性能基准。
- 上线 Linux x64 / macOS arm64 / Windows x64 三平台 CI 门禁、CodeQL 与带 `.sha256` / GitHub SLSA Build Provenance 的单文件发版流水线。
