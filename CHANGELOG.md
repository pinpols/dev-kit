# 变更日志（Changelog）

本文件记录 **DevKit (`devctl`)** 的主要演进与工程里程碑，遵循 [Keep a Changelog](https://keepachangelog.com/) 约定。

---

## [Unreleased]

### Added
- **pstack 验证方法试点与工作台回归（`DK-01`~`DK-03`）**：新增 `docs/pstack-pilot.md` 并在 `README.md` 登记，记录多轮冷暖性能分布及维持 0 项目技能的试点结论；在 `test/workbench.test.ts` 补齐 4 项跨平台隔离回归测试（`DEVKIT_BASIC=1` 降级与恢复/历史隔离、TTY 直接写命令非交互拒绝、执行中 `Ctrl-C` 子进程中止与终端恢复、>100 KiB JSON 重定向与提前 `EPIPE` 处理）。
- 新增三类高价值日常治理命令：`devctl agent auth`（离线脱敏凭据盘点）、`devctl skills collisions`（跨 Agent 同名 Skills 冲突与内容漂移核查）、`devctl agent workspaces`（OpenCode / Claude / Codex 失效与越界工作区巡检）。
- 新增自卸载与可选数据清理能力：`scripts/uninstall.sh --purge --yes` / `scripts/uninstall.ps1 -Purge -Yes`（保留非空 `quarantine/` 防误删）及免源码远程一键卸载指引。
- 新增 `.github/workflows/auto-merge.yml`（仅限仓库所有者同仓非草稿 PR 自动登记 Squash Auto-Merge 并删分支）、`CONTRIBUTING.md` 与 `CHANGELOG.md`。

### Changed
- **工具链环境隔离与 D1 评估记录**：在外部 Node 24.21.0 与 Node 26.15.1 环境分别执行同一套 Bun 1.4.5 门禁、黄金语料和单文件构建，两环境产物大小与 SHA-256 一致；在无 Node 的干净环境验证 `dist/devctl` 的 `--help`、`doctor --json`、`status --json` 与 `.sha256` 校验通过。独立评估 TypeScript 7.1.2 与 Biome 2.6.12 无立即切换收益，继续固定 Bun 1.4.5、TypeScript 7.0.2、Biome 2.6.11，不新增 Node 版本文件或运行时依赖。
- **PR-C 展示与响应式布局升级**：移除启动时自动调整 macOS 终端窗口尺寸的 ESC 序列，新增 5 档终端宽度自适应布局策略（`src/workbench/layout-tier.ts`）；首页欢迎头新增 4 项常用场景入口并显式标注「历史结果」；`formatTaskBlock()` 折叠长输出时优先透出中间段的 `CRITICAL`/`HIGH`/`ERROR`/`WARN` 行防止高风险发现被折叠埋没；新增业务阶段进度渲染器（`src/ui/scan-stage.ts`）。
- **PR-B 交互痛点升级**：为 `CommandSpec` 新增静态场景关键词（`keywords`），工作台支持 `/端口`、`/清理`、`/重复`、`/密钥` 等中文场景语义检索；工作台参数解析报错改为输出精准纠错提示（不再误报“未识别命令”）并保留用户输入原地修改；`skills isolate apply` 确认卡在确认前只读加载并展示真实资产路径、隔离目标、影响 Agent 与恢复命令。
- **PR-A 架构地基升级**：扩展结构化 `Result.reports`（`ReportArtifact[]`）并彻底移除 `task-block.ts` 的 `📄` 终端文本正则反解析（修复含空格报告路径截断）；收敛 `executeCommand()` 统一命令执行运行时；抽离显式 `InputMode` 联合类型状态机（`src/workbench/input-mode.ts`）；为 `TaskManager` 增加已完成任务数量/总字节内存预算与进度节流（运行中任务不淘汰且保留结构化报告引用）；停止从 SQLite 跨会话预填 `↑`/`↓` 历史回忆以严格对齐 `AGENTS.md` 内存历史边界。
- 统一 `README.md` 主页徽标与门禁标识为 `flat-square` 风格（覆盖三平台 CI、CodeQL、Release 与 Apache-2.0 声明），并恢复标准 Apache-2.0 `LICENSE` 原文以供 GitHub 自动识别。
- `main` 分支 Ruleset 升级为强制 PR + Squash + 状态检查保护（禁止强推、禁止删除、禁止直推）。

### Fixed
- 修复第八轮审查 P1-01 与 P2-01～P2-03：`validatePlanForApply()` 在确认与实际执行前重新解析每个关联软链的当前真实目标，软链删除或指向漂移时拒绝执行并要求重新扫描/生成计划；`Database.openReadonly()` 对已完成 checkpoint 的 WAL 模式 `.db` 显式传入 `SQLITE_OPEN_READONLY | SQLITE_OPEN_URI` 并以 `immutable=1` 严格只读读取（三平台生效，绝不创建 `-wal`/`-shm` 旁路文件），存在未 checkpoint 的 `-wal` 但缺少 `-shm` 时拒绝读取并归类为 WAL 辅助文件不完整，同时区分数据库损坏、权限不足、缺失文件与 schema 不匹配错误；零任务扫描在 `TerminalProgress` 中直接标记 `scan` 为 `skipped` 且阶段名称按实际选择引擎动态生成；`skills isolate restore` 对缺失数据库在确认与执行前直接拒绝且不创建文件；`skills isolate plan` 执行/回滚提示与 `skills isolate apply` 确认卡回滚命令统一由参数序列化器生成，保留绝对化 `--db-path` 并正确引用含空格等特殊字符的路径。
- 修复第七轮审查 P1-01/P1-02 与 P2-01～P2-04：`skills isolate apply` 确认前预检改为严格只读 `Database.openReadonly()`（绝不创建缺失目录/DB/WAL），并在 `validatePlanForApply()` 中核对数据库 `skill_sources` 的真实 `agents` 与 `aliases`，计划影响范围漂移或被篡改时在确认前直接拒绝；`ink-workbench.tsx` 与 `ink-input.ts` 共享 `showQuickBar` 并在窄屏自动清除快捷栏选中态（禁止盲选隐藏快捷命令）；`OptionSpec` 新增 `min`/`max` 数值边界约束使 `--jobs 33` 在统一解析层产出 `ParseDiagnostic` 并保留输入；`--inventory-only` 模式完整上报 `discover`/`dedup` 为 `done`、`cache`/`scan` 为 `skipped`；`extractPriorityRiskLines()` 对 `stripAnsi(line)` 进行风险等级匹配并保留原始 ANSI 颜色。
- 修复第六轮审查 R6-01～R6-07：`skills isolate apply` 确认前复用 `validatePlanForApply()` 核验数据库记录、真实物理目录与内容哈希，缺失/已执行/篡改计划在确认前直接拒绝，确认卡展示真实物理路径与关联软链；`TaskManager` 改用 `Buffer.byteLength` 精确计算 UTF-8 字节预算并在首次完整输出送达后再执行历史回收（回收后仍保留高风险摘要）；`parse()` 产出结构化 `ParseDiagnostic` 提供参数级精确纠错同时保持 CLI/黄金语料契约；统一基础与 Ink 工作台历史白名单（仅无参成功 `/doctor`/`/modules`/`/status`）；将 `deriveLayoutTier()` 5 档响应式策略与 `formatScanStages()` 真实业务阶段进度完整接入 `WorkbenchView` 与 `printWelcomeHeader()`；风险优先折叠按 `CRITICAL > HIGH > ERROR > FAIL > WARN` 严格排序。
- 修复 CodeQL 安全告警 #1–#4：`src/adapters/secrets.ts` 改为通过 `URL` 主机名精确判定占位域名（替代子串匹配），并重构 `test/core-hardening.test.ts` 的 ReDoS 测试向量构造。
- 修复第五轮审查 R5-01～R5-05：将卸载清理前隔离核验收敛为统一 TypeScript 模块 `src/modules/uninstall/inspect.ts` 与只读命令 `devctl storage purge-check`（彻底移除 `uninstall.sh` / `uninstall.ps1` 中的 SQLite/Python/Bun 内联业务逻辑），无条件核验默认 `devkit.db`、`isolation-plans/*.json`、默认 `quarantine/` 及递归扫描任意自定义隔离目录（含多数据库 `--db-path` 场景），`restore` 成功后同步更新隔离区 `manifest.json` 状态，并将前置核验移至删除 `devctl` 与 `.devkit-manifest` 之前（拒绝清理时零副作用）；同步修复 `workspaces.ts` 对失效软链、普通文件、软链循环的活跃误判，移除指向 TS 源码行号的误导性解析错误定位。
- 修复第四轮审查 P0-01 / P1-01：`scripts/uninstall.sh` 与 `scripts/uninstall.ps1` 的 `--purge` 在存在任何 `APPLIED` 隔离记录（含自定义 `--quarantine-dir`）、非空隔离区或隔离数据库/目录不可读时一律 fail-closed 拒绝清理（退出码 3），完整保留 `devkit.db`、隔离计划与隔离资产以确保完整恢复闭环；同步更新 Linux / Windows CI 契约测试并新增 `test/uninstall-purge.test.ts`。
- 修复第四轮审查 P1-02：`src/modules/agent/workspaces.ts` 对 JSON/TOML 配置解析异常改为固定脱敏提示（仅保留经校验的错误类别与行/列号），杜绝原始配置内容泄露。
- 修复第四轮审查 P2-01 / P2-02：`src/modules/skills/collisions.ts` 将无权访问的 Skill 子目录统一计入不可读 `WARN`（不再静默返回 `OK`）；`src/modules/agent/auth.ts` 与 `src/modules/agent/workspaces.ts` 改用 `lstatSync` 精确区分 `ENOENT` 与 `EACCES`，并将 `/` 与 `.claude`/`.codex` 等主流 Agent 配置目录纳入异常工作区识别。
- 修复第四轮审查 P2-03：`src/workbench/ink-input.ts` 同步维护 `bufRef` 与 `cursorRef`，消除快速连按 `Ctrl-U` + `/exit` + `Enter` 时读取陈旧闭包导致退出超时的竞态。
- 修复扫描期间文件短暂修改与非代表副本变化可能导致的缓存一致性缺陷（引入快照隔离与全副本复核）。
- 修复隔离操作在数据库失败或目录权限异常（`EACCES`）时的事务补偿与清理状态误判问题，并规范化快照发现路径指纹。
- 加固 `agent auth`、`agent workspaces` 与 `skills collisions` 对 `EACCES`、Windows 路径、软链数据库及非法参数类型的边界处理。

---

## [2.0.0] - 2026-12

### Changed
- 完成 TypeScript + Bun（1.4.5）单文件架构迁移（T0–T6），核心保持零第三方运行时依赖，交互 TTY 工作台按需加载非全屏内联 React + Ink。
- 建立 17 条架构边界自动守卫（`test/boundary.test.ts`）、黄金语料回归（`test/golden.test.ts`）、核心模块覆盖率门槛与 `bench:ci` / `bench:cache` 确定性性能基准。
- 上线 Linux x64 / macOS arm64 / Windows x64 三平台 CI 门禁、CodeQL 与带 `.sha256` / GitHub SLSA Build Provenance 的单文件发版流水线。
