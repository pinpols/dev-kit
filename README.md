<p align="center">
  <img src="docs/assets/devkit-logo.svg" alt="DevKit" width="320" />
</p>

<h1 align="center">DevKit</h1>

<p align="center"><strong>多 AI Coding Agent 本地工作站的安全与环境治理中控台</strong></p>

<p align="center">
  Skills 漂移、MCP 明文密钥、隐蔽 Hooks、上下文膨胀、端口全网卡暴露、缓存爆盘——<br />
  用一个零核心依赖、离线、可审计的单文件 CLI 做只读盘点、预演与可恢复处置。
</p>

<p align="center">
  <a href="https://github.com/pinpols/dev-kit/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/pinpols/dev-kit/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI%20%28Linux%20%26%20Win%29" alt="CI (Linux & Windows)" /></a>
  <a href="https://github.com/pinpols/dev-kit/actions/workflows/ci-macos.yml"><img src="https://img.shields.io/github/actions/workflow/status/pinpols/dev-kit/ci-macos.yml?branch=main&style=flat-square&logo=apple&logoColor=white&label=CI%20%28macOS%29" alt="CI (macOS)" /></a>
  <a href="https://github.com/pinpols/dev-kit/actions/workflows/codeql.yml"><img src="https://img.shields.io/github/actions/workflow/status/pinpols/dev-kit/codeql.yml?branch=main&style=flat-square&logo=github&logoColor=white&label=CodeQL" alt="CodeQL" /></a>
  <a href="https://github.com/pinpols/dev-kit/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/pinpols/dev-kit/release.yml?style=flat-square&logo=github&logoColor=white&label=Release" alt="Release" /></a>
  <br />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-3b82f6?style=flat-square" alt="License: Apache-2.0" /></a>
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

> **当前状态**　六项安全与可靠性整改（P0/P1）均已关闭（6/6），本地全量回归、17 条边界/规约自动化守门与 Linux / macOS / Windows 三平台 CI 门禁通过；发版流水线内置 `.sha256`、GitHub SLSA 构建溯源证明与 Homebrew / Scoop 清单，详见[整改与验收状态](docs/remediation.md)与[分发说明](packaging/README.md)。

## 快速开始

**macOS / Linux（优先免 Bun 下载预编译单文件并校验 SHA-256，无产物时自动回退源码编译）**

```sh
curl -fsSL https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/bootstrap.sh | bash
```

**Windows（PowerShell）**

```powershell
irm https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/bootstrap.ps1 | iex
```

安装完成后直接运行 `devctl` 进入内联工作台；脚本与 CI 传入完整子命令，不等待输入，也不污染 `--json`。

```sh
devctl doctor                                       # 本机开发环境总检
devctl doctor --policy config/policy.example.toml   # 按声明式安全基线执行离线合规检查
devctl skills scan --inventory-only                 # 先只看 Skills 盘点，不跑扫描引擎
devctl agent context                                # 统计各 Agent 开局指令与 Skills Token 占用
devctl security ports                               # 监听端口与 0.0.0.0 / :: 暴露面
```

**从源码安装、本地 pre-commit hook 或便捷卸载**

```sh
scripts/install.sh --build       # 安装依赖、编译单文件并部署到 ~/.local/bin/devctl
scripts/install-hooks.sh         # 可选：安装零依赖本地 pre-commit hook（lint + 暂存区防泄露）
scripts/uninstall.sh --dry-run   # 预演将移除的文件（仅按 .devkit-manifest 校验哈希）
scripts/uninstall.sh --purge --yes  # 卸载并一并清理 ~/.config/devkit、~/.cache/devkit 与运行库（自动保留非空 quarantine/）
```

**免源码远程一键卸载（macOS / Linux）**

```sh
# 1. 先只读预演（含配置/缓存/数据目录）
curl -fsSL https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/uninstall.sh | bash -s -- --dry-run --purge

# 2. 仅卸载 devctl 入口（默认保留本地配置、SQLite 库与隔离区）
curl -fsSL https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/uninstall.sh | bash

# 3. 彻底卸载并清理 DevKit 数据（非空 quarantine/ 仍会自动保留防误删）
curl -fsSL https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/uninstall.sh | bash -s -- --purge --yes
```

**免源码远程卸载（Windows PowerShell）**

```powershell
$u = Join-Path $env:TEMP "devkit-uninstall.ps1"
irm https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/uninstall.ps1 -OutFile $u
pwsh -File $u -DryRun -Purge   # 先预演
pwsh -File $u -Purge -Yes      # 确认卸载并清理数据（非空 quarantine\ 自动保留）
Remove-Item $u
```

## 为什么做 DevKit

在一台同时装了 **Claude Code / Codex / Gemini & Antigravity / Cursor / OpenCode / Pi / OMP / Muse / Paseo / T3 / Orca / DeepSeek Harness / WorkBuddy** 以及 **Docker / PostgreSQL / Java / Git 多仓库** 的开发机上，Skills 重复漂移、MCP 明文密钥与未锁版本拉取、隐蔽 Hooks 放行规则、开局上下文膨胀、端口全网卡暴露、缓存爆盘往往分散在几十个目录和工具里。

**`devctl`** 把这些高频治理与排障动作收敛进一个**零第三方核心依赖、离线、可审计的单文件 CLI**，并为所有写操作保留预演、确认、备份与回滚路径。

## 核心能力

### 1. AI Coding Agent 与 Skills 治理
*(统一聚焦 13 个主流 Agent，由 [agent-catalog.ts](src/adapters/agent-catalog.ts) 单一真源与 [agents.toml](config/agents.toml) 自动对齐)*

| 命令 | 能力说明 |
|---|---|
| `devctl skills scan` | 跨 Agent 发现 Skills，支持双引擎扫描（Cisco Skill Scanner + NVIDIA SkillSpector）、行为分析、内容去重与 SQLite 增量缓存 |
| `devctl skills diff` / `verify` | 对比两次历史扫描的新增/消除风险与升降级；处置后复核隔离完整性、残留副本与软链健康度 |
| `devctl skills unify check / apply` | 盘点多端重复 Skills，只读预演后经 `--yes` 备份并收敛为主仓库绝对软链 |
| `devctl skills collisions` | 按 Skill 名直查跨 Agent 同名冲突、重复物理副本与内容漂移（附各副本修改时间与哈希） |
| `devctl skills review set / list` | 按规则指纹记录人工复核结论（误报 / 已确认 / 备注） |
| `devctl skills isolate plan / apply / restore` | 可恢复隔离：先计划、校验 SHA-256、再显式 `--yes` 移动，绝不提供直接删除 |
| `devctl agent mcp` / `rules` | 跨 Agent 盘点 MCP（命令可用性、未锁版本 `npx`/`uvx` 动态拉取、明文凭据键脱敏）与全局指令 / Hooks / 放行策略 |
| `devctl agent auth` / `workspaces` | 离线脱敏盘点 Shell 与各 Agent 已配置 Provider / OAuth / API Key（零明文）；巡检 OpenCode / Claude / Codex 失效项目目录、重复记录与误开 `$HOME`/配置目录 |
| `devctl agent context` / `drift` | 统计各 Agent 开局指令与 Skills 占用体积及估算 Token；`--snapshot` 导出脱敏基线、`--baseline` 离线比对漂移 |
| `devctl agent doctor` / `privacy` | 并发探测 CLI 版本与配置目录健康度，离线核查遥测/隐私退出配置证据（未知绝不标已关闭） |

### 2. 本地凭据、供应链与合规门禁

| 命令 | 能力说明 |
|---|---|
| `devctl security secrets [--root DIR]` | 离线只读扫描明文凭据，仅保留 `file:line` 与规则名（零原行预览），区分根目录错误 / 部分失败 / 空目录 / 干净 |
| `devctl security staged [--root DIR]` | 仅扫描 `git diff --cached` 暂存区新增行，毫秒级拦截密钥误提交 |
| `devctl security dotfiles` / `permissions` | 检查 `~/.ssh` / `.npmrc` / `.netrc` / `.pypirc` / `.docker/config.json` / `.gitconfig` 权限过宽与明文凭据线索，以及 DevKit 目录权限（Windows 走 `icacls` ACL） |
| `devctl security ports [--port N]` | 列出本机监听 TCP 端口与全网卡暴露风险；传 `--port` 精准定位占用进程并输出脱敏命令行 |
| `devctl project audit [--root DIR]` | 检查 `.gitignore`/`.env` 暴露，离线审计 `package.json` / `pyproject.toml` / `pom.xml` 未锁版本、明文 HTTP 源与 install 生命周期钩子 |
| `devctl doctor --policy FILE` / `--bundle` | 按声明式 TOML 基线执行离线合规检查（违规退出 3，示例见 [policy.example.toml](config/policy.example.toml)）；`--bundle` 一键聚合权限、Agent、MCP 与规则脱敏汇总 |

### 3. 开发工作站排障与保守清理

| 命令 | 能力说明 |
|---|---|
| `devctl mac disk` / `clean-preview` / `clean` | 盘点常见开发缓存大户；`clean-preview` 只读预估可释放体积，`clean --target <...> --yes` 白名单保守清理并跳过软链 |
| `devctl mac containers` / `startup` / `doctor` | 查看 Docker 容器状态（识别 PG / Valkey / Kafka / MinIO）、macOS LaunchAgents 残留启动项与磁盘余量 |
| `devctl git overview / worktrees / branches / conflicts` | 扫描多仓库未提交 / 未推送改动、失效 worktree、陈旧分支与未解决合并冲突 |
| `devctl package runtimes / list / duplicates` | 离线检查 Node / Bun / npm / pnpm / Python / uv / pip3 版本与 PATH 遮蔽冲突 |
| `devctl java doctor / jar-check` | 检查 JDK / Maven / Gradle / `JAVA_HOME` 一致性，只读统计 JAR 类与重复项 |
| `devctl network` / `postgres` / `backup` / `storage` | 离线代理与 DNS 检查、PostgreSQL 客户端路径、SQLite 快照校验与一致性备份恢复 |

### 设计取向

- **严格单向分层与零循环依赖**：`core` / `modules` / `adapters` 不接触终端、不依赖展示层，只有 `cli/output.ts` 写 stdout；17 条红线与环检测由 [test/boundary.test.ts](test/boundary.test.ts) 自动强制。
- **嵌入式存储**：`bun:sqlite` + 版本化迁移，不引入后台服务、ORM、消息队列、AI SDK 或插件平台。
- **报告可离线打开**：仅 MD / HTML / CSV，原生 HTML/CSS/JS，零 CDN、零第三方渲染。
- **外部工具受控**：只经 `core/runner.ts` 传参数数组，统一超时、输出上限、进程组终止，禁止 `shell: true`。

## 交互工作台

终端直接输入 `devctl` 即进入轻量内联工作台。设置 `DEVKIT_BASIC=1` 可退回零依赖 `node:readline` 基础层；Ink + React 仅在交互 TTY 按需加载。

| 交互操作 | 说明 |
|---|---|
| 直接输入（如 `disk`、`mcp`、`unify`）或 `/` | 前缀 / 词段 / 缩写 / 中文描述实时模糊候选 + 近期使用频次排序；写命令带琥珀色 **`▲ 需确认`** 标识 |
| `←` / `→`（空行） | 3 项环形快捷命令轮播，`Enter` / `Tab` 快速填入 |
| `↑` / `↓`（空行） / `Ctrl+R` | 翻看或反向搜索会话历史，仅存规范化只读命令名，绝不存参数或密钥 |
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

凭据扫描仅输出文件、行号与规则，绝不输出同行原值；分享任何诊断输出或报告前仍请复核路径、参数与备注。

## 安全模型

- **默认只读、离线、零遥测**：无联网上报、无 AI SDK、无后台服务；`config.toml` 硬性拒绝开启 `network_allowed` 与 `auto_open`，且 `boundary.test.ts` 禁止 `src/` 出现任何网络/服务 API。
- **写入授权闸门**（`src/core/policy.ts`）：所有 `mutates: true` 命令必须声明 `requiresYes: true`、`--yes` 选项与 `describeMutation()`，由 `test/policy.test.ts` 自动审计；每次显式授权，绝不跨次缓存。
- **路径保护**：`assertSafeWritePath()` 在确认前与写入前检查备份目录、默认候选与最终目标；直接路径或既有/悬空软链指向 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、Keychain 及系统目录时拒绝。
- **子进程隔离与环境清洗**（`src/core/runner.ts`、`src/core/env.ts`）：统一参数数组调用，剥离 `LD_PRELOAD`、`DYLD_INSERT_LIBRARIES`、`NODE_OPTIONS` 等注入变量及 `*_KEY` / `*_TOKEN` / `*_SECRET` / `DATABASE_URL` / `GH_TOKEN` 等凭据环境变量。
- **可恢复写操作**：隔离与软链收敛均保留备份、清单与 SHA-256，可按原路径还原；缓存清理仅限白名单且跳过软链。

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

- [命令与配置手册](docs/commands.md) · [分发与签名说明](packaging/README.md) · [安全策略](.github/SECURITY.md) · [参与贡献](CONTRIBUTING.md) · [变更日志](CHANGELOG.md)
- [Skills 维护手册](docs/skills-maintenance.md) · [安全边界](docs/security.md)
- [编码与分层边界规范](docs/coding-standards.md)（由 `test/boundary.test.ts` 自动强制）
- [系统设计 V2.1](docs/design.md) · [ADR-001 CLI](docs/adr-001-cli.md) · [ADR-002 TypeScript + Bun](docs/adr-002-typescript-bun.md)
- [DevKit CLI 验证方法派工单](docs/pstack-pilot.md)
- [验收与回滚记录](docs/cli-acceptance.md) · [整改计划与验收状态](docs/remediation.md) · [Windows 状态与边界](docs/windows-status.md)
- [Python 兼容层说明](docs/python-compat.md) · [Skills 迁移记录](docs/skills-migration.md) · [Python 移植笔记](docs/python-porting-notes.md)

## 已知限制与回滚

- **平台验收范围**：macOS arm64、Linux x64、Windows x64 三平台均已纳入阻塞 CI 门禁与单文件发布矩阵（[ci.yml](.github/workflows/ci.yml)、[ci-macos.yml](.github/workflows/ci-macos.yml)、[release.yml](.github/workflows/release.yml)）。Linux 与 macOS 覆盖全量单测、黄金语料、构建冒烟与安装/恢复演练；Windows 覆盖类型检查、静态检查、单测 + Ink 布局快照 + 黄金语料、单文件构建冒烟与 PowerShell 安装/恢复演练，仅保留明确记录的平台边界（ConPTY 实时交互测试、POSIX-only 用例与 Authenticode 代码签名），详见 [Windows 状态](docs/windows-status.md)。
- **扫描器契约边界**：Cisco / NVIDIA 引擎未安装时记为 `MISSING_ENGINE` 并输出安装命令指引，绝不把未检查标为安全；未知版本输出降级为 `SCHEMA_MISMATCH`。NVIDIA 默认 `--no-llm`，属静态 / YARA / 行为规则分析，不替代人工审计。
- **回滚方案**：
  - 入口已修改或归属不明确时，`scripts/uninstall.sh --restore` / `uninstall.ps1 -Restore` 会拒绝覆盖并保留原入口、清单与备份，请先核对三方哈希；
  - 数据回滚：SQLite 迁移失败保留原库；隔离与软链收敛均保留备份与清单，可按原路径还原。

## 协议与声明

- **开源协议**：基于 **[Apache License 2.0](LICENSE)** 发布（完整第三方组件归属与免责声明见 [NOTICE](NOTICE)）。
- **第三方软件声明**：核心业务、CLI 解析、SQLite 存储、安全适配器与报告生成均保持 **0 第三方运行时依赖**；单文件产物基于 Bun 构建，仅交互式 TTY 工作台按需加载 `react`（MIT）与 `ink`（MIT，其全部传递依赖均为 MIT / ISC / CC0-1.0 宽松协议，零 copyleft），`DEVKIT_BASIC=1` 与直接命令不加载；Cisco Skill Scanner / NVIDIA SkillSpector / Git / Docker 等外部工具**不打包、不分发**，仅在用户本机已安装时以只读子进程调用。
- **代码签名、溯源与证书声明**：
  - Tag 触发的 [release 工作流](.github/workflows/release.yml) 为 Linux x64、macOS arm64 与 Windows x64 产出单文件二进制、`.sha256`、`LICENSE`、`NOTICE`、Homebrew `devkit.rb`、Scoop `devkit.json` 及 **GitHub SLSA Build Provenance** 溯源证明（可用 `gh attestation verify <binary> -R pinpols/dev-kit` 校验）。
  - 除非对应发版配置了商业签名 Secrets（见 [packaging/README.md](packaging/README.md)），二进制**默认未附加 Apple Developer ID 公证或 Windows Authenticode 证书**；macOS 用户推荐使用 Homebrew 安装或校验 SHA-256 + SLSA 溯源。
  - DevKit **绝不安装、信任、修改或导出任何系统根证书（CA）、TLS 证书或钥匙串（Keychain）条目**，路径安全围栏硬性拦截对 `~/Library/Keychains`、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube` 及系统目录的一切写入。
  - 安全审计结果仅作本机静态 / 启发式诊断参考，按 Apache-2.0 第 7 条“按现状（AS IS）”提供，不构成第三方安全认证或合规背书。
