<p align="left">
  <img src="docs/assets/devkit-logo.svg" alt="DevKit" width="360" />
</p>

# DevKit

**多 AI Coding Agent 本地工作站安全与环境治理中心 · 个人开发工作站统一中控台**

> 纯 TypeScript + Bun 1.4.5 单文件原生编译 · Apache-2.0 开源协议 · 核心业务零第三方依赖 · 默认只读离线零遥测

> **整改状态**　凭据预览、入口恢复、备份路径、相对软链、执行中断与空扫描六项问题已在当前工作区修复并通过本地回归，尚未提交或发布；使用已安装的旧版本时仍请阅读[安全与可靠性整改计划](docs/remediation-2026-12-14.md)。

---

## 为什么做 DevKit

在一台同时装了 **Claude Code / Codex / Cursor / OpenCode / Gemini CLI / Windsurf** 以及 **Docker / PostgreSQL / Java / Git 多仓库** 的开发机上，Skills 重复漂移、MCP 明文密钥、隐蔽 Hooks 放行规则、端口全网卡暴露、缓存爆盘往往分散在几十个目录和工具里。

**`devctl`** 把这些高频治理与排障动作收敛进一个**零依赖、离线、可审计的单文件 CLI 与内联交互工作台**。

---

## 核心能力一览

### 1. 多 AI Coding Agent 安全与资产治理
| 命令 | 能力说明 |
|---|---|
| `devctl skills scan` | 跨 Agent 发现 Skills，支持双引擎扫描（Cisco Skill Scanner + NVIDIA SkillSpector）、行为分析、内容去重与 SQLite 增量缓存 |
| `devctl skills unify check / apply` | 盘点多端重复 Skills，只读预演后经 `--yes` 备份并收敛为主仓库软链 |
| `devctl skills review set / list` | 按规则指纹记录人工复核结论（误报/已确认/备注） |
| `devctl skills isolate plan / apply / restore` | 可恢复隔离（先计划、校验 SHA-256、再显式 `--yes` 移动，绝不提供直接删除） |
| `devctl agent mcp` | 跨 Agent 盘点 MCP Server、可执行命令可用性与疑似明文凭据键（全程脱敏） |
| `devctl agent rules` | 跨 Agent 盘点全局指令文件、Hooks 与自动放行权限策略 |

### 2. 个人开发工作站排障与观测
| 命令 | 能力说明 |
|---|---|
| `devctl doctor` | 一键总检本机开发基础环境（运行时、工具链、配置与数据库状态） |
| `devctl security ports` | 只读列出本机监听 TCP 端口与进程，标出 `0.0.0.0` / `::` 全网卡暴露风险 |
| `devctl security secrets` | 只读扫描工作区明文密钥/Token 泄露线索，预览按敏感数据处理，需核对实际扫描文件数 |
| `devctl mac containers` | 查看本机 Docker 容器状态，自动识别 PostgreSQL / Valkey / Kafka / MinIO 等常用中间件 |
| `devctl mac disk` | 按体积排行盘点常见开发缓存大户（Maven / uv / Bun / Homebrew / Docker / Xcode 等） |
| `devctl git overview / worktrees / branches` | 扫描多仓库未提交/未推送改动、失效 worktree 与已合并/陈旧分支 |
| `devctl java doctor` | 检查 JDK / Maven / Gradle / `JAVA_HOME` 与构建工具链健康度 |
| `devctl network` / `postgres` / `package` / `backup` / `project` / `storage` | 代理环境变量设置状态、PostgreSQL 客户端工具路径、包管理器、备份与 SQLite 快照管理 |

---

## 一键安装

**macOS / Linux**：

```sh
curl -fsSL https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.sh | bash
```

**Windows (PowerShell)** *(脚本已提供，尚未在真实 Windows 主机端到端实测)*：

```powershell
irm https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.ps1 | iex
```

安装完成后直接运行 `devctl` 即可进入工作台（若缺少 Bun / Git 或 `~/.local/bin` 不在 `PATH`，脚本会给出可直接复制的修复命令）。

已克隆本仓库时，可在本地编译安装或预演卸载。

```sh
scripts/install.sh --build       # 安装依赖、编译单文件并部署到 ~/.local/bin/devctl
scripts/uninstall.sh --dry-run   # 预演将移除的文件（仅按 .devkit-manifest 校验哈希）
```

---

## 交互工作台（非全屏 Ink 增强层）

终端直接输入 `devctl` 即进入轻量内联工作台（设置 `DEVKIT_BASIC=1` 可随时退回零依赖 `node:readline` 基础层；脚本与 CI 直接传完整子命令，永不等待输入、不污染 `--json`）：

| 交互操作 | 说明 |
|---|---|
| 直接输入（如 `disk`、`mcp`、`unify`）或 `/` | 无斜杠直输，支持前缀/词段/缩写/中文描述实时模糊候选 + 7 天使用频次排序；写命令带琥珀色 **`▲ 需确认`** 标识 |
| `←` / `→`（空行） | 居中 3 项环形快捷命令轮播，`Enter` / `Tab` 快速填入 |
| `↑` / `↓`（空行） | 跨会话命令历史（顶部显示 `── History X/Y ───`），仅存规范化只读命令名 |
| 非阻塞多任务 + `tasks` | 耗时扫描后台并发执行，顶部实时显示进度条，期间可继续输入其他命令 |
| `Ctrl+O` / `tasks show [id]` | 智能折叠超长输出（>16 行默认折叠防刷屏），一键展开完整结果 |
| `open` / `open ` | 用系统默认应用打开最新报告；输入 `open ` 弹出多任务报告上下选择器 |
| `cd <目录>` / `pwd` | 切换工作台当前目录（支持 `~` 与 `cd -`）；切换后 `--report` 默认输出到新目录 |
| 原位内联授权卡 | 执行写操作时在原位渲染风险分色确认卡（目标/备份/回滚），独立无历史 `yes` 输入，默认取消 |
| `Esc` | 多级动作：收起下拉 → 清空输入 → 取消运行中任务 → 空闲双击退出 |

> **隐藏彩蛋**：工作台右下角内置可配置伴侣小猫（每次启动随机抽取 4 套皮肤与 6 款帽子，默认隐藏在主菜单外；输入满 `cat` 可呼出 `↑↓` 实时换装预览，输入 `pet` 触发 5 帧飘心）。可在 `~/.config/devkit/config.toml` 的 `[mascot]` 节或环境变量 `DEVKIT_CAT=0` 关闭/固定，详见 [命令与配置](docs/commands.md)。

---

## 全局报告策略与常用示例

所有诊断命令统一遵守 **「默认不写磁盘」** 策略，避免往 `~/Downloads` 堆垃圾文件：

```sh
# 默认仅输出到终端，不落盘
devctl doctor
devctl mac disk
devctl agent mcp
devctl skills scan --inventory-only

# 按需输出报告（原生 HTML/CSS/JS，零 CDN）
devctl doctor --report                        # 输出 MD + HTML + CSV
devctl mac disk --report-format md            # 仅输出 Markdown
devctl skills scan --report-format html --report-format csv

# 机器可读 JSON（脚本 / CI）
devctl security ports --json
devctl skills scan --inventory-only --json

# 目前建议只预演 Skills 合并。隔离写操作在工作台内另需独立输入 yes
devctl skills unify check
devctl skills isolate plan --asset-id <asset_id> --reason "人工复核"
devctl skills isolate apply --plan <plan_id> --yes
devctl skills isolate restore --id <isolation_id> --yes
```

---

## 权限、隐私与安全设计

- **默认只读、离线、零遥测**：无联网上报、无 AI SDK、无后台服务；`config.toml` 硬性拒绝配置开启 `network_allowed` 与 `auto_open`。
- **声明式写操作授权闸门（`src/core/policy.ts`）**：所有 `mutates: true` 命令必须声明 `requiresYes: true`、`--yes` 选项与 `describeMutation()`（由 `test/policy.test.ts` 自动审计），每次显式授权、绝不跨次缓存。
- **路径保护**。`assertSafeWritePath()` 在确认前和写入前检查 `skills unify apply` 的备份目录、默认候选与最终目标，以及隔离计划、执行和恢复涉及的路径；直接路径与软链指向保护区时均拒绝。
- **子进程隔离与环境清洗（`src/core/runner.ts`、`src/core/env.ts`）**：所有外部命令统一参数数组调用（禁止 `shell: true`），启动前自动剥离 `LD_PRELOAD`/`DYLD_INSERT_LIBRARIES`/`NODE_OPTIONS` 等注入变量及 `*_KEY`/`*_TOKEN`/`*_SECRET`/`DATABASE_URL`/`GH_TOKEN` 等凭据环境变量。
- **输出与隐私**。凭据扫描预览只保留文件、行号与规则，不再显示同行原值；终端其他输出仍可能保留未识别的敏感内容。分享前请复核输出和报告，避免在参数、路径或备注中填写凭据。

---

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
bun run rehearse:assets --limit 5               # 复制真实 skills 子集到临时 HOME 演练（skill 内越界软链会被拒绝）
```

黄金语料只有在审阅差异后才允许更新：`bun run golden:accept`。它保留 `parsers`、`generated_by` 等非 cases 字段，并按既有 1 空格缩进与 key 排序写回。

架构与规范文档：
- [命令与配置手册](docs/commands.md)
- [编码与分层边界规范](docs/coding-standards.md)（由 `test/boundary.test.ts` 自动强制）
- [Python 兼容层说明](docs/python-compat.md)
- [系统设计文档 V2.1](docs/design.md) · [ADR-001 CLI](docs/adr-001-cli.md) · [ADR-002 TypeScript + Bun](docs/adr-002-typescript-bun.md) · [验收与回滚记录](docs/cli-acceptance.md)

---

## 已知限制与回滚

- **平台验收范围**：Linux 由远端 CI `ubuntu-latest` 覆盖类型、静态检查、全量测试、黄金语料、覆盖率门槛、性能门槛、构建与安装/恢复演练；macOS 由 `macos-latest` 覆盖同一套门禁。macOS 本机验收场景见[本机验收](docs/cli-acceptance.md)。**Windows 明确不支持、未验证**：`src/core/platform.ts` 与 `scripts/bootstrap.ps1` 的 Windows 分支只有单测，没有真机端到端结果，不能据此声明可用。
- **扫描器契约边界**：Cisco / NVIDIA 引擎未安装时记为 `MISSING_ENGINE`，绝不把未检查标为安全；未知版本输出降级为 `SCHEMA_MISMATCH`。NVIDIA 默认 `--no-llm`，属静态/YARA/行为规则分析，不替代人工审计。
- **回滚方案**：
  - 入口已修改或归属不明确时，勿执行 `scripts/uninstall.sh --restore`，请先独立备份并核对入口和备份的哈希。
  - 历史基线：`v2.1.0` 保留 V2.1 经典基线；Python V1.4 归档保留在 `legacy-py` 分支与 `py-v1.4-final` 标签；
  - 数据回滚：SQLite 迁移失败保留原库；隔离与软链收敛均保留备份与清单，可按原路径还原。

---

## 开源协议、软件与证书声明

- **开源协议**：本项目基于 **[Apache License 2.0](LICENSE)** 开源发布（完整归属与第三方组件声明见 [NOTICE](NOTICE)）。
- **第三方软件声明**：核心业务、CLI 解析、SQLite 存储、安全适配器与报告生成均保持 **0 第三方运行时依赖**；单文件产物基于 Bun 运行时构建，仅交互式 TTY 工作台按需加载 `react`（MIT）与 `ink`（MIT），`DEVKIT_BASIC=1` 与直接命令行不加载；Cisco Skill Scanner / NVIDIA SkillSpector / Git / Docker 等外部工具**不打包、不分发**，仅在用户本机已安装时以只读子进程调用。
- **代码签名与证书声明**：
  - 本项目以开源源码本地编译单文件方式分发，**默认未附加 Apple Developer ID 公证签名或 Windows Authenticode 代码签名证书**；本机安装与卸载均通过 `.devkit-manifest` 中的 SHA-256 校验文件完整性；
  - `bun run build` 生成 `dist/devctl.sha256`；tag 触发的 [release 工作流](.github/workflows/release.yml) 会为 Linux x64 与 macOS arm64 各生成一个二进制和同名 `.sha256` 文件，但不签名、不公证。下载后请先比对 SHA-256，再决定是否运行；
  - DevKit **绝不安装、信任、修改或导出任何系统根证书（CA）、TLS 证书或钥匙串（Keychain）条目**，且路径安全围栏硬性拦截对 `~/Library/Keychains`、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube` 及系统目录的一切写入；
  - 安全审计结果仅作本机静态/启发式诊断参考，按 Apache-2.0 第 7 条“按现状（AS IS）”提供，不构成第三方安全认证或合规背书。

