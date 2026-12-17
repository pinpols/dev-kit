<p align="center">
  <img src="docs/assets/devkit-logo.svg" alt="DevKit" width="320" />
</p>

<h1 align="center">DevKit</h1>

<p align="center"><strong>多 AI Coding Agent 本地工作站的安全与环境治理中控台</strong></p>

<p align="center">
  Skills 漂移、MCP 明文密钥、隐蔽 Hooks、端口全网卡暴露、缓存爆盘——<br />
  用一个离线单文件 CLI 做只读盘点、预演与可恢复处置。
</p>

<p align="center">
  <a href="https://github.com/pinpols/devkit/actions/workflows/ci.yml"><img src="https://github.com/pinpols/devkit/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <img src="https://img.shields.io/badge/license-Apache--2.0-3b82f6?style=flat-square" alt="License" />
  <img src="https://img.shields.io/badge/Bun-1.4.5-000?style=flat-square&logo=bun" alt="Bun 1.4.5" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-555?style=flat-square" alt="macOS | Linux | Windows" />
  <img src="https://img.shields.io/badge/core%20deps-0-2ea44f?style=flat-square" alt="Core dependencies: 0" />
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#交互工作台">交互工作台</a> ·
  <a href="#安全模型">安全模型</a> ·
  <a href="#开发与验证">开发与验证</a> ·
  <a href="#已知限制与回滚">已知限制</a>
</p>

---

> **当前状态**　六项安全与可靠性整改（P0/P1）均已关闭并合入 `main`，本地回归与远端 Linux / macOS / Windows 三平台 CI 门禁通过；尚未发布商业签名安装包。使用前建议阅读[整改计划与验收状态](docs/remediation.md)，并优先从 `check` / `plan` 等只读或预演命令开始。

## 快速开始

**macOS / Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.sh | bash
```

安装脚本优先从 GitHub Release 下载预编译单文件并校验 `.sha256`（免装 Bun/Git）；尚无对应产物或传 `--from-source` 时自动回退源码编译。安装完成后直接运行 `devctl` 进入内联工作台；脚本与 CI 传入完整子命令，不等待输入，也不污染 `--json`。

```sh
devctl doctor                          # 本机开发环境总检
devctl skills scan --inventory-only    # 先只看 Skills 盘点，不跑扫描引擎
devctl security ports                  # 监听端口与 0.0.0.0 / :: 暴露面
```

**从源码安装或预演卸载**

```sh
scripts/install.sh --build       # 安装依赖、编译单文件并部署到 ~/.local/bin/devctl
scripts/uninstall.sh --dry-run   # 预演将移除的文件（仅按 .devkit-manifest 校验哈希）
```

**Windows（PowerShell）**　`windows-latest`（Windows Server 2025）已将类型检查、静态检查、单元测试、黄金语料、单文件构建冒烟与 `install.ps1` / `uninstall.ps1` 安装恢复演练全部纳入阻塞门禁并通过，并随发布矩阵产出 `devctl-windows-x64.exe` 与 `.sha256`；ConPTY 交互层实测、POSIX-only 跳过项与 Authenticode 代码签名边界见 [Windows 状态](docs/windows-status.md)。

```powershell
irm https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.ps1 | iex
```

## 为什么做 DevKit

在一台同时装了 **Claude Code / Codex / Cursor / OpenCode / Gemini CLI / Windsurf** 以及 **Docker / PostgreSQL / Java / Git 多仓库** 的开发机上，Skills 重复漂移、MCP 明文密钥、隐蔽 Hooks 放行规则、端口全网卡暴露、缓存爆盘往往分散在几十个目录和工具里。

**`devctl`** 把这些高频治理与排障动作收敛进一个**零第三方核心依赖、离线、可审计的单文件 CLI**，并为写操作保留预演、确认、备份与回滚路径。

## 核心能力

### AI Agent 资产治理

| 命令 | 能力说明 |
|---|---|
| `devctl skills scan` | 跨 Agent 发现 Skills，支持双引擎扫描（Cisco Skill Scanner + NVIDIA SkillSpector）、行为分析、内容去重与 SQLite 增量缓存 |
| `devctl skills unify check / apply` | 盘点多端重复 Skills，只读预演后经 `--yes` 备份并收敛为主仓库软链 |
| `devctl skills review set / list` | 按规则指纹记录人工复核结论（误报 / 已确认 / 备注） |
| `devctl skills isolate plan / apply / restore` | 可恢复隔离：先计划、校验 SHA-256、再显式 `--yes` 移动，绝不提供直接删除 |
| `devctl agent mcp` | 跨 Agent 盘点 MCP Server、可执行命令可用性与疑似明文凭据键（全程脱敏） |
| `devctl agent rules` | 跨 Agent 盘点全局指令文件、Hooks 与自动放行权限策略 |

### 工作站排障与观测

| 命令 | 能力说明 |
|---|---|
| `devctl doctor` | 一键总检运行时、工具链、配置与数据库状态 |
| `devctl security ports` | 只读列出本机监听 TCP 端口与进程，标出 `0.0.0.0` / `::` 全网卡暴露风险 |
| `devctl security secrets` | 只读扫描工作区明文密钥 / Token 线索，预览按敏感数据处理，需核对实际扫描文件数 |
| `devctl mac containers` | 查看 Docker 容器状态，识别 PostgreSQL / Valkey / Kafka / MinIO 等常用中间件 |
| `devctl mac disk` | 按体积排行盘点 Maven / uv / Bun / Homebrew / Docker / Xcode 等缓存大户 |
| `devctl git overview / worktrees / branches` | 扫描多仓库未提交 / 未推送改动、失效 worktree 与已合并 / 陈旧分支 |
| `devctl java doctor` | 检查 JDK / Maven / Gradle / `JAVA_HOME` 与构建工具链健康度 |
| `devctl network` / `postgres` / `package` / `backup` / `project` / `storage` | 代理环境变量、PostgreSQL 客户端工具、包管理器、备份与 SQLite 快照管理 |

### 设计取向

- **单包分层**：`core` / `modules` / `adapters` 不接触终端、不依赖展示层，只有 `cli/output.ts` 写 stdout；边界由 `test/boundary.test.ts` 自动强制。
- **嵌入式存储**：`bun:sqlite` + 版本化迁移，不引入服务、ORM、消息队列或插件平台。
- **报告可离线打开**：仅 MD / HTML / CSV，原生 HTML/CSS/JS，零 CDN、零第三方渲染。
- **外部工具受控**：只经 `core/runner.ts` 传参数数组，统一超时、输出上限、进程组终止，禁止 `shell: true`。

## 交互工作台

终端直接输入 `devctl` 即进入轻量内联工作台。设置 `DEVKIT_BASIC=1` 可退回零依赖 `node:readline` 基础层；需要 Ink + React 的界面只在交互 TTY 按需加载。

| 交互操作 | 说明 |
|---|---|
| 直接输入（如 `disk`、`mcp`、`unify`）或 `/` | 前缀 / 词段 / 缩写 / 中文描述实时模糊候选 + 近期使用频次排序；写命令带琥珀色 **`▲ 需确认`** 标识 |
| `←` / `→`（空行） | 3 项环形快捷命令轮播，`Enter` / `Tab` 快速填入 |
| `↑` / `↓`（空行） | 跨会话命令历史，仅存规范化只读命令名 |
| 非阻塞多任务 + `tasks` | 耗时扫描后台并发，顶部实时进度条，期间可继续输入其他命令 |
| `Ctrl+O` / `tasks show [id]` | 超长输出（>16 行）默认折叠，一键展开完整结果 |
| `open` / `open ` | 用系统默认应用打开最新报告；`open ` 弹出多任务报告选择器 |
| `cd <目录>` / `pwd` | 切换工作台当前目录（支持 `~` 与 `cd -`），报告默认输出到新目录 |
| 原位内联授权卡 | 写操作在原位渲染风险分色确认卡（目标 / 备份 / 回滚），独立无历史输入，默认取消 |
| `Esc` | 收起下拉 → 清空输入 → 取消运行中任务 → 空闲双击退出 |

> **隐藏彩蛋**：工作台右下角内置可配置伴侣小猫（4 套皮肤 × 6 款帽子；输入满 `cat` 呼出换装预览，`pet` 触发飘心）。可在 `~/.config/devkit/config.toml` 的 `[mascot]` 节或 `DEVKIT_CAT=0` 关闭 / 固定，详见[命令与配置](docs/commands.md)。

## 报告与隐私

所有诊断命令遵循 **「默认不写磁盘」**：默认只输出到终端，避免往 `~/Downloads` 堆报告。

```sh
# 默认仅终端输出
devctl doctor
devctl mac disk
devctl agent mcp
devctl skills scan --inventory-only

# 按需输出报告（原生 HTML/CSS/JS，零 CDN）
devctl doctor --report                        # MD + HTML + CSV
devctl mac disk --report-format md            # 仅 Markdown
devctl skills scan --report-format html --report-format csv

# 机器可读 JSON（脚本 / CI）
devctl security ports --json
devctl skills scan --inventory-only --json
```

凭据扫描只保留文件、行号与规则，不显示同行原值；终端其他输出仍可能包含未识别的敏感内容，分享前请复核输出、报告、参数与备注。

## 安全模型

- **默认只读、离线、零遥测**：无联网上报、无 AI SDK、无后台服务；`config.toml` 硬性拒绝开启 `network_allowed` 与 `auto_open`。
- **写入授权闸门**（`src/core/policy.ts`）：所有 `mutates: true` 命令必须声明 `requiresYes: true`、`--yes` 选项与 `describeMutation()`，由 `test/policy.test.ts` 自动审计；每次显式授权，绝不跨次缓存。
- **路径保护**：`assertSafeWritePath()` 在确认前与写入前检查备份目录、默认候选与最终目标；直接路径或软链指向 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、Keychain 及系统目录时拒绝。
- **子进程隔离与环境清洗**（`src/core/runner.ts`、`src/core/env.ts`）：统一参数数组调用，剥离 `LD_PRELOAD`、`DYLD_INSERT_LIBRARIES`、`NODE_OPTIONS` 等注入变量及 `*_KEY` / `*_TOKEN` / `*_SECRET` / `DATABASE_URL` / `GH_TOKEN` 等凭据环境变量。
- **可恢复写操作**：隔离与软链收敛均保留备份、清单与 SHA-256，可按原路径还原；不提供直接删除命令。

## 开发与验证

```sh
bun install --frozen-lockfile
bun run typecheck && bun run lint && bun test
GOLDEN_ALL=1 bun test test/golden.test.ts
bun run golden:check                            # 黄金语料只读比对
bun run test:coverage                           # 写入围栏单文件行覆盖门槛
bun run build                                   # 编译单文件至 dist/devctl，并写 .sha256
bun run scripts/bench.ts --skills 85 --files 85 --runs 3  # 固定语料性能观测（临时目录）
bun run bench:ci                                # CI 用的稳定项阈值
bun run rehearse:assets --limit 5               # 真实 skills 副本演练（skill 内越界软链会被拒绝）
```

黄金语料只有在审阅差异后才允许更新：`bun run golden:accept`。它保留 `parsers`、`generated_by` 等非 cases 字段，并按既有 1 空格缩进与 key 排序写回。

## 文档

- [命令与配置手册](docs/commands.md)
- [Skills 维护手册](docs/skills-maintenance.md)
- [安全边界](docs/security.md)
- [编码与分层边界规范](docs/coding-standards.md)（由 `test/boundary.test.ts` 自动强制）
- [系统设计 V2.1](docs/design.md) · [ADR-001 CLI](docs/adr-001-cli.md) · [ADR-002 TypeScript + Bun](docs/adr-002-typescript-bun.md)
- [验收与回滚记录](docs/cli-acceptance.md) · [整改计划与验收状态](docs/remediation.md)
- [Python 兼容层说明](docs/python-compat.md) · [Skills 迁移记录](docs/skills-migration.md) · [Python 移植笔记](docs/python-porting-notes.md)
- [Windows 状态与差距](docs/windows-status.md)

## 已知限制与回滚

- **平台验收范围**：macOS arm64、Linux x64、Windows x64 三平台均已纳入阻塞 CI 门禁与单文件发布矩阵（[ci.yml](.github/workflows/ci.yml)、[release.yml](.github/workflows/release.yml)）。macOS 与 Linux 覆盖全量单测、黄金语料、覆盖率与性能门槛及安装/恢复演练；Windows 覆盖类型检查、静态检查、单测 + 黄金语料、单文件构建冒烟与 PowerShell 安装/恢复演练，仅保留明确记录的平台差异（ConPTY 伪终端交互测试、POSIX-only 权限位/信号/FIFO 用例与 Authenticode 代码签名），详见 [Windows 状态](docs/windows-status.md)。
- **扫描器契约边界**：Cisco / NVIDIA 引擎未安装时记为 `MISSING_ENGINE`，绝不把未检查标为安全；未知版本输出降级为 `SCHEMA_MISMATCH`。NVIDIA 默认 `--no-llm`，属静态 / YARA / 行为规则分析，不替代人工审计。
- **回滚方案**：
  - 入口已修改或归属不明确时，勿执行 `scripts/uninstall.sh --restore`，请先独立备份并核对入口与备份的哈希；
  - 历史基线：`v2.1.0` 保留 V2.1 经典基线；Python V1.4 归档保留在 `legacy-py` 分支与 `py-v1.4-final` 标签；
  - 数据回滚：SQLite 迁移失败保留原库；隔离与软链收敛均保留备份与清单，可按原路径还原。

## 协议与声明

- **开源协议**：基于 **[Apache License 2.0](LICENSE)** 发布（完整归属与第三方组件声明见 [NOTICE](NOTICE)）。
- **第三方软件声明**：核心业务、CLI 解析、SQLite 存储、安全适配器与报告生成均保持 **0 第三方运行时依赖**；单文件产物基于 Bun 构建，仅交互式 TTY 工作台按需加载 `react`（MIT）与 `ink`（MIT），`DEVKIT_BASIC=1` 与直接命令不加载；Cisco Skill Scanner / NVIDIA SkillSpector / Git / Docker 等外部工具**不打包、不分发**，仅在用户本机已安装时以只读子进程调用。
- **代码签名与证书声明**：
  - 本项目以开源源码本地编译单文件方式分发，**默认未附加 Apple Developer ID 公证签名或 Windows Authenticode 代码签名证书**；本机安装与卸载均通过 `.devkit-manifest` 中的 SHA-256 校验文件完整性。
  - `bun run build` 生成 `dist/devctl.sha256`；tag 触发的 [release 工作流](.github/workflows/release.yml) 会为 Linux x64、macOS arm64 与 Windows x64 各生成一个二进制与同名 `.sha256`，但不签名、不公证。下载后请先比对 SHA-256，再决定是否运行。
  - DevKit **绝不安装、信任、修改或导出任何系统根证书（CA）、TLS 证书或钥匙串（Keychain）条目**，路径安全围栏硬性拦截对 `~/Library/Keychains`、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube` 及系统目录的一切写入。
  - 安全审计结果仅作本机静态 / 启发式诊断参考，按 Apache-2.0 第 7 条“按现状（AS IS）”提供，不构成第三方安全认证或合规背书。
