<p align="left">
  <img src="docs/assets/devkit-logo.svg" alt="DevKit" width="360" />
</p>

# DevKit

**多 AI Coding Agent 本地工作站安全与环境治理中心 · 个人开发工作站统一中控台**（macOS / Linux 优先，已内置跨平台抽象）。

运行时采用 TypeScript + Bun 编译单文件，核心业务零第三方依赖，默认只读离线、所有写操作预演+备份+可回滚；`main` 分支已移除 Python 代码（Python V1.4 基线保留于分支 `legacy-py` 与标签 `py-v1.4-final`）。

> 迁移与收尾记录见[设计 §17](docs/design.md#17-typescript--bun-迁移专项设计v20)与[验收记录](docs/cli-acceptance.md#typescript--bun-迁移t3t6)。

## 一键安装

**macOS / Linux**：

```sh
curl -fsSL https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.sh | bash
```

**Windows (PowerShell)**：

```powershell
irm https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.ps1 | iex
```

安装完成后直接运行 `devctl` 即可进入工作台（若缺少 Bun / Git 或安装目录不在 `PATH`，安装过程会直接给出可复制执行的修复命令）。

已克隆本仓库时本地一条命令安装或更新：

```sh
scripts/install.sh --build                 # 自动安装依赖、编译并安装到 ~/.local/bin/devctl
scripts/uninstall.sh --dry-run             # 查看将删除哪些本项目文件
scripts/uninstall.sh --restore             # 回滚到最近备份的旧入口
```

脚本幂等，遇到同名第三方命令默认拒绝覆盖；`--force` 会先备份为 `devctl.bak.<时间>`。只删除清单 `.devkit-manifest` 中哈希一致的文件，不触碰 `~/bin/skillsctl`。

## 快速开始

安装后直接运行 `devctl`（仓库内开发可用 `bun run dev -- ...`）：

```sh
devctl modules
devctl --help
devctl doctor
devctl doctor --report
```

## 统一命令入口与工作台

终端运行 `devctl` 进入逐行工作台（`node:readline` 基础层），输入 `/skills` 切换模块，`/help` 查看命令，`/exit` 退出。脚本与 CI 使用完整命令，如 `devctl skills scan --inventory-only --json`。无参数的非交互调用返回 2。

参阅[命令与配置](docs/commands.md)、[架构决策](docs/adr-001-cli.md)和[验收与回滚记录](docs/cli-acceptance.md)。除 Skills 外，其他十个业务模块已接入首批只读检查，完整路线图见设计第 4 章。

> 增强输入层（实时菜单、模糊候选、Ctrl+R 历史搜索）按设计 §17.6 推迟到迁移后另立 ADR；当前 `DEVKIT_BASIC=1` 语义保持。Python V1.4 可选增强入口保留在 `legacy-py` 分支与 `py-v1.4-final` 标签。

## Skills 安全审计

```sh
# 只盘点，不调用扫描器
devctl skills scan --inventory-only --plain

# 双引擎扫描（Cisco Skill Scanner + NVIDIA SkillSpector），报告默认写到 ~/Downloads
devctl skills scan --no-open

# 只扫前 10 个内容唯一 Skill
devctl skills scan --limit 10 --plain --no-open

# 人工复核：fingerprint 来自 findings.csv / 终端
devctl skills review set --fingerprint <fp> --status FALSE_POSITIVE \
  --note "确认是示例代码" --reviewer <name>
devctl skills review list

# 可恢复隔离：先计划，再显式 --yes 执行；不提供删除入口
devctl skills isolate plan --asset-id <asset_id> --reason "人工复核"
devctl skills isolate apply --plan <plan_id> --yes
devctl skills isolate restore --id <isolation_id> --yes

# 重复 Skill 保守整理：先只读预演，再显式 --yes 备份并转为软链
devctl skills unify check
devctl skills unify apply --yes
```

默认只读、离线。扫描器未安装时对应引擎记为 `MISSING_ENGINE`，不会把缺失当作安全。Cisco 与 NVIDIA 的退出码、JSON 契约、规则指纹和真实样本回归位于 `test/fixtures/scans/` 与 `docs/design.md` 第 16 章。

## 开发与验证

```sh
bun install --frozen-lockfile
bun run typecheck && bun run lint && bun test
GOLDEN_ALL=1 bun test test/golden.test.ts
bun run build                              # 生成 dist/devctl 单文件
```

开发前请阅读 [AGENTS.md](AGENTS.md)、[编码与边界规范](docs/coding-standards.md) 和 [设计 §14.1.1](docs/design.md#1411-shell-与-typescript-编码边界)。

## 已知限制

- 增强输入层（W1.6）尚未在 TS 版实现；全屏 TUI、联网、遥测均未引入。
- 扫描器升级可能改变 JSON 字段、退出码或规则；未知契约降级为 `SCHEMA_MISMATCH`，不猜测。
- 来源校验只检查本地文件系统与清单事实，不验证签名、发布者或网络信誉。
- NVIDIA 默认 `--no-llm`，属于静态/YARA/行为规则分析，不是完整语义审计。
- 隔离只保证可恢复移动；执行前仍需确认 Agent 未在使用目标 Skill。
- 报告只含 MD/HTML/CSV，原始 JSON 仅作证据附件；原生 HTML/CSS/JS，无 CDN。
- 旧脚本与 Python 基线已备份至本地并保留于 Git 历史（`legacy-py` 分支、`py-v1.4-final` 标签）。

## 回滚

- 入口回滚：`scripts/uninstall.sh --restore` 恢复最近备份入口。
- 回到 Python V1.4：`git checkout py-v1.4-final`（或切至 `legacy-py` 分支）后按旧流程安装。
- 数据回滚：数据库迁移失败保留旧库；隔离通过 manifest 恢复；报告目录不自动删除。
