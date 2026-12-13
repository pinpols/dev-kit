# DevKit — 本地开发与环境维护工具集

版本：v1.4 Skills 安全审计专项基线 | 2026-12-13

本版变更：在 v1.3 报告与轻量架构基线上，新增第 16 章 Skills 安全审计专项设计，重构双引擎适配、判定模型、证据、复核、误报、来源校验、跨 Agent 影响、可恢复隔离与缓存失效规则，并更新 W1 任务。继承 v1.3：正式报告仍只有 Markdown、HTML、CSV，原始 JSON 仅作证据附件；技术基线仍为 Python 3.11+、argparse、Rich、原生 SQLite、TOML，不新增报告渲染依赖。禁止独立数据库服务及重型框架。

> 安全结论优先级：第 16 章关于扫描状态、风险等级、审计完整性、误报与隔离的规则高于历史章节中的简化描述。

## 1. 背景与目标

面向 macOS Apple Silicon、Java/Spring Boot、PostgreSQL、多 AI Coding Agent 的个人开发工作站。将现有 skillsctl 及后续维护工具收敛到一个本地 Git 仓库，降低脚本散落、重复安装、配置漂移和维护成本。第一阶段迁移现有能力，不以重写为目的。

非目标：不建设常驻服务、Web 后端、独立数据库服务、云端遥测、自动生产运维平台（允许标准库嵌入式 SQLite）；不接管 Agent 登录、订阅或认证信息。工具默认离线、对被管理对象只读、可审计；允许写入自身数据库、缓存和报告；联网检查需明确触发。

## 2. 技术选型

| 层次 | 选择 | 原因 |
|---|---|---|
| 运行环境 | Python 3.11+，uv 管理 | 便于迁移现有 Python 扫描逻辑、跨工具调用 |
| CLI | argparse + Rich，独立入口由 pyproject.toml 注册 | 保留旧参数契约，Rich 提供表格、进度和终端适配 |
| 配置 | TOML + 本地覆盖 | Python 标准库 tomllib 可读取 |
| 并发 | ThreadPoolExecutor + subprocess | 外部 CLI 并发、限制资源 |
| 持久化 | 标准库 sqlite3 + TOML + JSON | SQLite 保存状态、索引及缓存；TOML 保存配置；JSON 仅保存内部数据和原始引擎附件，无 ORM、无数据库服务 |
| 测试 | pytest，临时 HOME、模拟外部命令 | 不触碰真实用户配置 |
| 质量 | Ruff、类型注解、CI（可选） | 便于多个 Agent 协作 |

仓库默认建议 `~/Projects/devkit`；安装入口 `~/.local/bin`；保持原有 `~/bin/skillsctl` 兼容，切换前备份且检查 PATH 优先级。

## 3. 项目结构

```text
devkit/
├── pyproject.toml
├── uv.lock
├── README.md
├── AGENTS.md
├── .gitignore
├── docs/
│   ├── design.md
│   ├── migration.md
│   ├── commands.md
│   └── security.md
├── config/
│   ├── defaults.toml
│   └── agents.toml
├── src/devkit/
│   ├── cli.py
│   ├── ui/                # console, progress, prompts, help, report renderer
│   ├── migrations/        # 随包发布的 SQL 版本迁移
│   ├── core/              # config, runner, status, logging, report,
│   │                      # cache, fingerprint, locking, backup, plan, storage
│   ├── modules/
│   │   ├── skills/        # inventory, unify, scanner, engines
│   │   ├── agent/
│   │   ├── package/
│   │   ├── git/
│   │   ├── security/
│   │   ├── java/
│   │   ├── postgres/
│   │   ├── mac/
│   │   ├── network/
│   │   ├── backup/
│   │   └── project/
│   └── adapters/          # brew, mise, npm, uv, git, psql, Agent adapters
├── legacy/                # 原始脚本快照，不包含个人配置
├── scripts/               # install.sh, uninstall.sh
└── tests/                 # unit, integration, fixtures
```

核心层不依赖模块；模块通过统一接口返回结果，适配器封装外部命令。跨模块共享探测结果，不重复执行 CLI。禁止模块互相直接读写内部缓存。

## 4. 模块规划与场景

| 模块 / 兼容命令 | 典型命令（目标接口） | 使用场景 / 边界 | 优先级 |
|---|---|---|---|
| skills / skillsctl | check、apply、scan、doctor、reports | CC Switch 同步、完整内容去重、双引擎安全检查；已有功能优先迁移 | P0 |
| agent / agentctl | list、doctor、outdated、privacy、mcp、duplicates | Agent 版本、配置、重复安装、MCP、遥测；不读出令牌 | P0 |
| package / pkgctl | list、duplicates、outdated、upgrade --dry-run | Homebrew、mise、npm、uv、pipx 的安装来源与 PATH 冲突 | P0 |
| git / gitctl | status、branches、worktrees、conflicts、clean --dry-run | 多 Agent 并行编码、遗留分支、未推送提交；禁止默认删除 | P0 |
| security / secctl | scan、secrets、permissions、ports、telemetry | 凭据泄露、文件权限、监听端口、启动项；仅报告脱敏结果 | P0 |
| java / javactl | doctor、dependencies、conflicts、jar-check、test | JDK/Maven 冲突、Spring Boot JAR 主类和依赖检查；构建需显式运行 | P1 |
| postgres / pgctl | doctor、locks、slow-query、schema-diff、backup、restore-check | PG 管理、迁移、备份与恢复；默认只读，写操作隔离 | P1 |
| mac / macctl | doctor、disk、startup、processes、leftovers、clean --dry-run | 磁盘、后台服务、缓存和卸载残留；不直接清理 | P1 |
| network / netctl | doctor、proxy、dns、api、latency | API 连接、代理、DNS、TLS；探测需用户允许，不打印密钥 | P1 |
| backup / backupctl | create、list、verify、restore --dry-run | 配置和工具清单备份、恢复演练；敏感数据默认排除 | P1 |
| project / projectctl | doctor、audit、dependencies、quality、report | 多 Java 项目依赖、构建、测试、迁移脚本和质量检查 | P2 |
| core / devctl | doctor、status、report、help、version | 汇总上述模块；默认不运行重型扫描、构建或数据库访问 | P0 基础/P2 完整集成 |

同类职责归一：agentctl 负责 Agent 专属语义，pkgctl 负责安装来源，secctl 负责通用安全，skillsctl 负责 Skills；不重复实现扫描器。

## 5. 现有 skillsctl 迁移（核心要求）

### 5.1 基线与兼容性

现有本机文件：`~/bin/skillsctl`、`~/bin/skills-unify.sh`、`~/bin/agent-security-scan.sh`、`~/Documents/Skills维护手册.md`。其中 V4 扫描脚本已存在于本次会话附件。其源码支持默认 4 个引擎任务并发、默认增量、7 天缓存、时间戳报告、双引擎耗时统计。用户实测 V3 快速盘点为 331 个物理目录、85 个内容唯一项；CC Switch 74 个。V4 的真实引擎性能尚待本机验证。迁移前保存真实本机版本和哈希，不能假设历史附件与本机完全一致。

兼容现有命令：`skillsctl check/apply/doctor/reports`，`scan --full --inventory-only --incremental --refresh --no-cache --jobs N --timeout N --extra PATH --no-open --output-dir PATH`。保留旧报告访问能力；修复 reports 仍指向旧目录的问题。第一阶段通过适配器调用原脚本，待对照测试通过后再逐段迁移至 Python 模块。

### 5.2 扫描范围与分类

日常扫描以 CC Switch 和各 Agent 的明确 Skills 根目录为准，不递归整个 HOME 或应用目录。实际已确认根目录（均相对于 HOME）：

| Agent | 日常根目录 |
|---|---|
| CC Switch / Global | .cc-switch/skills；.agents/skills |
| Claude / Codex | .claude/skills；.codex/skills（系统目录单列） |
| DeepSeek / Kimi / ZCode | .dsh/skills；.kimi-code/skills；.zcode/skills |
| WorkBuddy / CodeBuddy | .workbuddy/skills；.workbuddy-ai/skills；.codebuddy/skills |
| Cursor / Grok | .cursor/skills；.grok/skills |
| OpenCode / Pi | .config/opencode/skills；.pi/agent/skills |
| Antigravity | .gemini/skills；.gemini/config/skills；.gemini/antigravity/skills |
| Qoder / Trae | .qoder/skills；.trae/skills |

其他 Agent（Muse、Oh My Pi、Orca、Paseo、T3 Code）及环境变量路径作为可配置候选，不存在则跳过；额外目录显式加入。全量模式额外纳入插件、内置、市场缓存和历史版本；按配置定义覆盖和排除范围，不能把全量描述为完整运行时审计。插件缓存可能就是实际加载位置，不能一律视作垃圾。依据实际安装清单优先识别，无法确认时标为候选/未知。保留每个路径的分类和来源映射；排除 Electron Singleton 等运行时文件。

### 5.3 去重与安全扫描

先按真实目录路径去重，再以稳定排序的相对路径、文件类型、权限、完整文件字节计算 SHA-256。不能仅使用 SKILL.md 或同名判断。内部软链接、特殊文件、读取失败、扫描期间变化须保守处理：标记异常，不复用缓存或跨目录去重。绝对路径依赖、外部资源依赖等上下文差异需单独扫描或明确限制。保留所有别名及 Agent 归属；同内容扫描结果不等于所有运行上下文均安全。

引擎：Cisco `skill-scanner scan ... --use-behavioral` 与 NVIDIA `skillspector scan ... --no-llm`，以本机版本 help 和真实输出契约验证参数。不得为了提速静默关闭检测；不自动上传源码或凭据。行为分析不运行不可信 Skill 的真实业务脚本；审查扫描器的数据外传和执行行为。

默认 4 个引擎任务总并发（不是 4×2）；支持 1–32，实际建议从 4 开始测 CPU 和内存再调。单任务超时默认 180 秒；执行使用参数数组、不用 shell=True、单独输出日志，超时/中断终止进程组并保留已完成结果。记录发现、指纹、队列、引擎、报告阶段耗时；显示任务完成百分比、缓存命中和 ETA（仅估算）。

缓存键包含内容指纹、引擎标识及版本、规则/配置指纹、参数、必要路径上下文和缓存 schema；默认 TTL 7 天，使用 SQLite 事务与唯一键保证一致性；跨进程扫描采用任务租约或模块级文件锁。SQLite 缓存通过事务写入，报告文件仍采用原子写入。只有可解释且完整的结果可缓存，风险发现可缓存但不能当作通过；错误、超时、未知格式不得缓存为成功。规则更新或内容变化自动失效。中断后复用已完成有效缓存，未完成项重新执行。

### 5.4 整理与合并

check 默认只读预演。apply 仅执行审阅通过的计划：同内容副本才允许合并为链接；同名异内容保持独立；先退出 Agent 并暂停 CC Switch 同步，重新校验计划，备份并记录回滚映射。不得以扫描数量为理由删除插件、内置 Skills、历史版本或用户文件。

## 6. CLI 与输出契约

```bash
devctl doctor                     # 轻量本地健康检查
devctl skills scan --inventory-only
devctl skills scan --jobs 4       # 默认增量
devctl skills scan --full --refresh
skillsctl scan --inventory-only   # 兼容入口
agentctl duplicates
pkgctl outdated                   # 允许联网检查时执行
gitctl status --root ~/Projects
```

状态：✅ 完成且未发现所检查范围内的问题；⚠️ 风险/异常/待人工确认；❌ 高危或执行失败（文字明确区分）；⏭️ 跳过/未检查；📄 报告。Agent 数量不设固定 70 阈值；只有读取失败、失效链接、分类未知等实际异常或用户配置的阈值才标注。详细路径仅在 verbose 或报告中显示。无颜色终端可用 `--plain`；机器输出使用 `--json`，不得混入进度文本。

```text
Skills 资产盘点 | 331 物理目录 / 85 内容唯一项
CC Switch          74
Claude             72
Codex              71
Antigravity        73
✅ 盘点完成（未执行安全扫描）

双引擎扫描 | 85 项 | 并发 4
✅ [01/85] java-junit    Cisco NONE 2.1s | NVIDIA NONE 1.3s
⚠️ [02/85] sample        Cisco MEDIUM 3.0s | NVIDIA NONE 1.2s
❌ [03/85] example       Cisco TIMEOUT | NVIDIA NONE 1.0s
进度 3/85 · 3.5% · 缓存命中 0 · ETA 估算
```

上例后半为模拟结果。统一退出码目标：0 完成且无策略违规；1 有策略风险；2 参数/配置错误；3 审计不完整或执行失败；130 中断。组合模块返回最严重状态；迁移期兼容旧退出码并在文档注明。风险级别与执行状态是两个独立字段。

## 7. 配置、日志、报告与数据目录

```text
~/.config/devkit/config.toml      # 用户配置，不提交 Git
~/.config/devkit/agents.toml      # 自定义路径和适配器
~/.cache/devkit/                 # 可重新生成的临时文件
~/.local/share/devkit/devkit.db   # SQLite：资产、任务、缓存、历史及报告索引
~/.local/share/devkit/backups/    # 数据库快照与操作备份
~/.local/state/devkit/            # 运行日志、恢复记录（不含凭据）
~/Downloads/devkit-skills-20261213-130000-xxxx/
  index.html, summary.md, results.csv, findings.csv
  artifacts/  # 内部 JSON、原始引擎输出（按需）
  logs/
```

默认报告目录 Downloads，所有模块带模块名和时间戳及防冲突后缀，支持 `--output-dir`。旧 V4 报告名 `agent-security-*` 和缓存 `~/agent-security-reports/.scan-cache` 保留读取；迁移缓存前验证 schema、引擎版本、规则、参数、内容及路径上下文；无法证明兼容的旧缓存不导入。reports 打开最新报告或列表；不自动删除历史报告。HTML 纯本地、转义不可信字段；CSV 防公式注入；JSON 带 schema_version、run_id、时间、工具版本、覆盖范围、结果与异常。日志不记录完整 API Key、Cookie、Authorization、数据库密码或环境变量全集；原始扫描输出按敏感数据处理，权限 0700/0600，禁止自动上传及提交 Git。

配置示例（目标接口）：

```toml
[report]
output_dir = "~/Downloads"
auto_open = true
[scan]
jobs = 4
timeout_seconds = 180
cache_ttl_days = 7
incremental = true
[storage]
db_path = "~/.local/share/devkit/devkit.db"
busy_timeout_ms = 5000
[git]
roots = ["~/Projects"]
[security]
network_allowed = false
```

配置优先级：CLI > 用户配置 > 内置默认。环境变量仅按白名单读取；禁止通过配置注入 Shell 命令。涉及路径写操作必须限定作用域并防软链接越界。

## 8. 关键模块实现规则

- Agent/Package：通过 `command -v`、PATH 枚举、真实路径、包管理器清单交叉确认；区分 shim 和真实重复安装。遥测状态必须有官方配置证据，未知不能标为已关闭。更新只给计划，不默认全量升级。
- Git：只扫描配置根目录，识别 worktree 归属；使用 porcelain 输出；默认不 fetch、不 push、不 checkout、不删除。清理前确认已合并目标分支、干净工作树、无未推送提交、不被其他 worktree 使用；远端状态陈旧时不得执行清理。
- Java/Project：识别 Maven Wrapper、JDK、pom 和 JAR manifest；构建/测试可能执行项目代码，需显式调用；依赖漏洞检查调用已配置工具并注明数据源。
- PostgreSQL：只读诊断使用受限账户、连接及语句超时；备份/恢复需明确目标实例；恢复验证仅限隔离库，禁止默认操作生产。密码由系统凭据或现有 pgpass 提供，不进入命令行或报告。
- Mac/Backup：不使用 sudo 自动修复，不清理系统/应用数据目录；备份包含校验清单，恢复先预演。不要将敏感配置打包进普通归档。
- Network/Security：联网探测使用明确目标、限制超时；秘密扫描仅显示位置、类型和脱敏摘要，不读取或导出系统钥匙串全量数据。

## 9. 安装、版本管理与回滚

推荐仓库使用私有 Git；无需立即推送远端。源码、测试、默认配置、SQL 迁移及文档进入 Git；本机配置、报告、缓存、备份、密钥、SQLite 数据库及其 -wal/-shm 文件全部忽略。通过 uv tool install --editable 安装开发态入口；正式发布使用固定版本。安装脚本幂等、检查命令冲突、备份旧 wrapper，禁止覆盖第三方同名命令。卸载只删除本项目拥有的入口，不删除 Skills 或用户数据。回滚通过 Git tag 与旧 wrapper 备份完成。

## 10. 实施阶段与验收

| 阶段 | 交付 | 验收标准 |
|---|---|---|
| W0 | 仓库、核心 CLI、配置、SQLite 存储与迁移、报告、测试框架 | help/version、Rich 输出、plain/JSON、静态报告模板可用；SQLite 事务、迁移、锁竞争、备份恢复测试通过；临时 HOME 测试，安装回滚可用 |
| W1 | skillsctl 原样接入并逐步迁移；V1.4 安全审计核心 | 旧命令可用；同样目录对照旧版清单；85 为历史参考非硬编码；报告在 Downloads；真实双引擎 smoke test；执行状态/完整性/风险/人工判定四轴分离；真实样本回归通过（见 16.12） |
| W2 | agentctl + pkgctl | 能识别真实安装来源及重复 CLI；不误判 shim；只读检查不改配置 |
| W3 | gitctl + secctl | worktree/未推送/敏感信息测试通过；不执行默认删除或泄漏秘密 |
| W4 | javactl、macctl、netctl | JAR 检查、环境诊断、网络显式授权；报告统一 |
| W5 | pgctl、backupctl、projectctl、完整 devctl 汇总 | 隔离库恢复演练、备份校验、轻量汇总和完整回归 |

每阶段单独 PR/commit，先测试再替换本机入口；不要求一次完成所有工具。W1 必测：相同内容副本、同名不同脚本、内部软链接、失效路径、权限异常、空目录、引擎失败/超时/未知格式、并发上限、缓存失效、Ctrl-C、报告 escaping、实际 macOS 两引擎参数。性能对照使用同一批资产、关闭缓存进行 1/4/8 并发测试，再测试热缓存；记录墙钟时间、峰值 CPU/内存和风险输出一致性，不承诺固定倍数。

## 11. 初始开发任务（交给 Coding Agent）

先创建项目骨架与 AGENTS.md；落实第 14 章轻量架构红线及 SQLite 最小存储层；读取本机现有三个 Skills 脚本及手册，记录 SHA-256 和命令契约。复制原始源码到 legacy 前检查敏感信息。实现 devctl 和 skillsctl 兼容入口，暂时委托旧脚本。统一 reports 路径索引与状态输出，建立回归测试；完成 W1 验收后才替换已在使用的入口。不得自动执行 apply、升级、删除、真实数据库写入或提交密钥。每个阶段提交实现说明、测试证据、已知限制与回滚命令。

## 12. 当前限制与待确认事项

这是设计与实施规范，不是已交付的完整 DevKit 实现。真实 Agent 加载目录与遥测能力需按版本核实；V4 真实双引擎及并发效果未验证；旧 reports 命令需修复。仓库名、路径、Python 版本、优先级、报告 schema 为本次建议，可调整。是否需要跨平台 Windows/Linux 支持暂缓决定，当前优先 macOS。所有安全结论只覆盖检查范围，未报告风险不等于安全。


## 13. CLI 与界面体验专项设计（沿用 v1.1）

### 13.1 成熟方案与取舍

| 参考 / 方案 | 可借鉴能力 | DevKit 决策 |
|---|---|---|
| Rich | 表格、Progress、Live、状态、终端宽度与颜色适配 | 采用，唯一新增直接运行时 UI 依赖，锁定版本 |
| argparse | 标准库参数解析，兼容已有命令 | 保留，不重写已成熟的解析层 |
| Typer | 类型驱动命令、自动补全、帮助体验 | 候选；不与 argparse 并行维护，待命令树复杂度确有需要再评估 |
| GitHub CLI (gh) | 人类可读与结构化输出分离 | 借鉴 `--json`、一致的帮助和子命令 |
| CLI Guidelines | TTY 判断、可发现性、输出流、可组合性 | 作为交互设计基线 |
| Textual / 全屏 TUI | 持续交互、复杂多面板 | 暂不引入；仅当真实工作流需要持续浏览或编辑才评估 |
| 静态 HTML + CSS + 少量原生 JS | 浏览器内筛选、详情、排序 | 采用；离线文件，无 Node 构建、无服务端、无 CDN |

参考资料（2026-12-13 核查）：
- Rich: https://rich.readthedocs.io/en/stable/introduction.html
- Rich Console: https://rich.readthedocs.io/en/stable/console.html
- Typer: https://typer.tiangolo.com/features/
- CLI Guidelines: https://clig.dev/
- GitHub CLI formatting: https://cli.github.com/manual/gh_help_formatting

选择依据为功能契合度和迁移成本，不是下载量或未经测量的性能排名。Rich 的传递依赖由 uv.lock 管理；纯文本和 JSON 路径不必初始化 Rich。无需 Electron、React、Vue、Tailwind、Web 服务、常驻进程或终端字体安装。

### 13.2 交互结构与信息层级

- `devctl` 无参数显示短帮助、已实现模块与常用命令，不触发检测；`devctl doctor` 执行轻量检查；`devctl status` 显示最近报告及健康摘要，标明时间与过期状态。
- 各模块使用一致的 `list/status/doctor/scan/report` 语义（仅注册适用且已实现的命令）；`--help` 附常用示例、风险说明和退出码。未知命令给相近建议，不自动执行。独立命令与统一入口共享解析逻辑。
- 默认输出按标题、关键数量、问题、下一步、报告路径排列；正常条目尽量单行，详细路径通过 `--verbose` 或报告展开。不设固定 70 个阈值；用户可配置数量告警，默认关闭。
- 所有删除、更新、合并、恢复先生成预演计划，展示目标、影响、备份、回滚路径；确认默认否。非交互或 CI 不允许等待输入，必须显式审批参数且满足安全检查；`--yes` 不绕过安全约束。
- `devctl completion zsh` 生成补全脚本到 stdout（目标接口，W0/W1 实施）；手动安装或显式安装，不静默修改 .zshrc。无需常驻菜单；可选 `devctl menu` 延后，且不能成为核心功能的唯一入口。

### 13.3 视觉规范与扫描进度

使用终端默认背景和字体，青蓝用于信息、绿色用于完成、黄色用于警告、红色用于风险或失败，灰色用于次要信息。避免巨型 ASCII Logo、过多边框、满屏彩色和逐行刷屏。状态同时有文字，不能依赖颜色或 emoji 区分。图标 ✅/⚠️/❌/⏭️/📄 可降级为 OK/WARN/FAIL/SKIP/REPORT。高危与执行失败使用不同状态文字；未检查绝不显示为通过。

以下为设计示例，不代表真实安全结果：

```text
DevKit / Skills · 日常盘点
物理目录 331   内容唯一项 85
CC Switch       74
Claude          72
Codex           71
Antigravity     73
✅ 盘点完成（未执行安全扫描）

DevKit / Skills · 双引擎扫描
85 Skills · 170 引擎任务 · 并发 4 · 增量开启
[██████████░░░░░░░░░░] 50%  85/170  耗时 00:52  ETA ~00:52
正在执行  Cisco arkcli-helper  3.2s | NVIDIA java-junit  1.1s
缓存命中 40  · 完成 Skills 42/85 · 待检查 43
⚠️ frontend-design  MEDIUM  (Cisco)
❌ example-skill    TIMEOUT (NVIDIA，审计不完整)
📄 ~/Downloads/devkit-skills-<timestamp>/index.html
```

进度以引擎任务为单位，另列完整 Skill 数；命中缓存也算已解决任务但独立统计；结束状态分别计成功、风险、失败、跳过。并发工作线程只投递结构化事件，由主线程单独更新 Rich Live/Progress；刷新上限建议 4 Hz，避免线程争用和终端 I/O。长任务显示正在运行的引擎及耗时；ETA 采用完成速率平滑估计，样本不足显示未知。Ctrl-C 结束进程组、恢复光标、保存部分报告和已完成缓存，返回 130。普通结果表可截断长路径但详情保留完整。窄终端小于 80 列自动改为纵向短行；中英文混排按终端实际字符宽度测试。

### 13.4 输出模式与自动化契约

| 模式 | 行为 |
|---|---|
| 默认 auto | TTY 用 Rich；非 TTY 用稳定纯文本，无动画 |
| --plain | ASCII 状态、无颜色、无光标控制、无 emoji |
| --no-color / NO_COLOR | 禁用颜色；其他交互能力由 TTY 判断 |
| --json | stdout 仅一个带 schema_version 的 JSON 文档；失败也返回结构化错误；stderr 日志，无自动打开浏览器 |
| --quiet | 抑制非必要进度和普通日志，不吞错误，不改变退出码 |
| --verbose | 显示来源路径、阶段/引擎耗时、诊断与修复建议，仍脱敏 |
| --no-open | 不自动打开报告；所有非交互模式默认不打开 |

明确 stdout 为结果，stderr 为进度、诊断和确认；分别检测 TTY；`TERM=dumb` 禁用动画。管道、重定向、AI Agent、CI 均可用。`--json` 与 `--plain` 互斥；输出模式不改变业务逻辑。对不可信文本使用 Rich Text 或关闭 markup 并移除控制字符，避免 ANSI/OSC 注入。错误信息包含错误码、原因、建议操作，默认不打印堆栈。退出码沿用第 6 章。

### 13.5 HTML 报告界面（离线轻量）

每次运行仍输出到 `~/Downloads/devkit-<module>-<timestamp>-<suffix>/`，`index.html` 可直接双击打开，无 HTTP 服务。首屏为运行范围、时间、版本、耗时、覆盖、风险与未完成数量；下方为风险优先表格、引擎结果、目录覆盖、耗时 TOP 10、原始附件链接。盘点报告明确未执行安全审计。支持搜索 Skill、筛选风险/Agent/引擎/缓存状态、排序耗时、展开详情、复制路径、下载已有 CSV、打开 Markdown。默认风险和未完成优先；正常项可折叠，但所有数据可访问。

视觉采用系统字体、浅/深色随 `prefers-color-scheme`、清晰对比、适度留白、细分隔线、响应式单栏/双栏统计。使用语义 HTML、原生 details/summary、键盘可达控件、可见焦点、表头及文本标签。CSS 和 JS 内嵌或本地文件；不发起外部请求，不依赖 CDN、字体、图标库或前端构建。数据较大时使用本地分页（默认 50 行）或按类别分文件；静态 HTML 无 JS 时仍可阅读关键结果。HTML 转义、无不可信 innerHTML；JSON 内嵌避免 script 结束标签注入；本地链接限定报告目录。原始日志敏感内容保持脱敏、权限受限。界面不提供直接执行系统修改的按钮。

### 13.6 Markdown 与 CSV 报告规范（v1.3）

Markdown 与 HTML 都是正式阅读报告，不把 Markdown 降级为简单摘要。每次运行默认同时生成 `summary.md`、`index.html`、`results.csv`，必要时增加 `findings.csv`、`coverage.csv` 等同格式明细。JSON 不作为默认面向用户的第四种报告格式；原始引擎 JSON、内部清单和 CLI `--json` 契约保留，原始附件置于 artifacts/ 并受权限和脱敏规则约束。

**Markdown**：使用通用 Markdown 及 GFM 表格，原生标题、简洁摘要、状态图标及文字、风险优先表格、分组明细、修复建议、覆盖范围和相对附件链接。统一标题层级、空行、表格列、数字精度与时间单位；长路径置于明细，避免宽表。不得依赖 HTML 标签、专有告警块、Mermaid 或第三方 Markdown 渲染器。直接打开文本也能阅读；在 GitHub、VS Code 等已有阅读器中自然呈现，最终字体与主题由阅读器决定。

**CSV**：使用标准库 csv，UTF-8 BOM、稳定列名、明确时间与单位、正确引用换行与分隔符；状态使用稳定枚举及独立风险字段，不依赖颜色或 emoji。防止公式注入；不因 HTML 分页、过滤而丢失记录。每个模块使用适合其业务的固定 schema。

### 13.7 实现边界与验收

`ui/console.py` 管理 Console、主题和模式；`ui/progress.py` 消费 ScanEvent；`ui/prompts.py` 实现安全确认；`ui/help.py` 统一帮助示例；`ui/report.py` 负责静态报告渲染。模块返回 Result/Issue/ScanEvent 数据，不直接输出 ANSI，不依赖 Rich。MD、HTML、CSV、CLI JSON 和终端共享同一结果对象，不从终端日志反向解析。

W0 实施统一主题、帮助、输出模式、静态模板、SQLite 最小存储层与伪终端测试；W1 接入 Skills 真实并发事件与报告筛选，迁移旧 reports；后续模块复用，无独立 UI 框架。

验收目标（非实测）：本地 Apple Silicon 热启动 `--help` 中位数不超过 200ms（20 次测量，记录环境）；运行时 UI 仅 Rich 一个直接依赖；无后台进程；报告可断网打开。以 85/1000 项模拟数据验证输出无截断关键字段、JSON 可解析、报告筛选排序、终端 60/80/120 列、深浅色、无颜色、非 TTY、Ctrl-C、失败和并发日志不串行混乱。记录 UI 开关前后耗时与内存；优先保证安全结果一致性，不为达性能指标关闭扫描。若目标未达，记录瓶颈再优化，不承诺固定性能。


## 14. 轻量架构与 SQLite 专项设计（v1.2，强制约束）

### 14.1 架构红线与依赖预算

DevKit 是按需运行的本地 CLI，而不是服务型平台。Python 3.11+、argparse、Rich、sqlite3、tomllib、concurrent.futures、subprocess、pathlib 为基线。核心直接第三方运行时依赖只有 Rich（其传递依赖由 uv.lock 固定）；pytest、Ruff 仅开发使用。Cisco/NVIDIA、Git、Maven、psql 等是按模块探测的外部工具，缺失不得导致其他模块无法启动。

- 允许 SQLite；禁止 PostgreSQL/MySQL/Redis 等作为 DevKit 自身存储依赖，禁止 ORM、SQLAlchemy、消息队列、HTTP 服务、容器化运行前提及后台守护进程。
- 禁止 React/Vue/Electron/全屏 TUI 等重型框架；报告仍为离线 HTML/CSS/原生 JS。无需 Node 构建、CDN、字体包或外部网络。
- 不新增 AI SDK、不默认联网、不遥测、不自动上传报告。新增核心依赖必须记录替代方案、实际收益、启动/安装成本并获得用户批准。
- 优先直白函数及少量数据类，不建立通用插件平台、事件总线、依赖注入容器、通用 ORM 或复杂仓储继承体系。
- 数据库只在需要持久化的命令中延迟打开；help/version 不初始化存储、扫描器或 Rich。默认不创建后台进程或监听端口。

### 14.2 数据职责与生命周期

| 数据 | 权威存储 | 规则 |
|---|---|---|
| 用户设置、Agent 路径、扫描策略 | TOML | 人工可编辑，CLI 覆盖，不把密钥写入配置 |
| 当前资产、来源路径及内容指纹 | SQLite | 记录观察时间、分类依据和覆盖范围；不等同真实运行时加载清单 |
| 扫描缓存、任务状态、历史摘要 | SQLite | 事务、TTL、版本键；缓存可重建，失败不当成功 |
| 操作计划及回滚清单 | SQLite 索引 + 独立备份清单 | 涉及修改时先持久化备份及计划；恢复不能仅依赖数据库 |
| 原始扫描器输出、用户报告 | 内部 JSON；正式报告 MD/HTML/CSV | 时间戳目录独立保存，可离线打开；不把大文件重复塞进数据库 |
| 临时文件 | ~/.cache/devkit/ | 可安全重建，按明确范围清理 |

数据库损坏不影响既有独立报告阅读，不自动丢弃历史或覆盖备份。报告目录被移动或删除时标记不可用；不把过期记录伪装为当前状态。默认报告仍位于 Downloads，`reports` 支持新旧路径，按时间戳和记录选择。

### 14.3 最小表结构（W0/W1）

只实现当前 Skills 迁移实际需要的表，其他模块按阶段扩充，不预建一堆空表。以下是逻辑字段，实际 SQL 迁移文件需随代码提交；时间统一 UTC，展示转换为本地时间。

| 表 | 关键字段 / 约束 |
|---|---|
| schema_migrations | version 主键、applied_at、checksum |
| runs | run_id 主键、module、scope、status、started_at、finished_at、report_path、summary_json |
| skill_assets | asset_id 主键、canonical_path 唯一、content_hash、fingerprint_status、last_seen_at |
| skill_sources | asset_id、agent、alias_path、category、last_seen_at；联合唯一键；保留所有来源 |
| scan_tasks | run_id、task_id、asset_id、engine、status、risk_level、elapsed_ms、cache_hit、result_path；联合主键 |
| scan_cache | cache_key 主键、engine、engine_version、fingerprint、context_hash、created_at、expires_at、result_json |

索引只为实际查询创建：runs(module, started_at)、skill_assets(content_hash)、scan_cache(expires_at) 等。任务执行状态与风险等级分开；`UNKNOWN` 不得映射为 `NONE`。缓存只保存脱敏、可解析的规范结果及必要元数据，原始结果保留为报告附件；缓存命中时仍能生成完整当前报告，不能引用已删除的旧报告而宣称完整。不要把所有模块抽象为泛型 EAV 数据库。

### 14.4 并发、事务与中断恢复

- 使用原生 sqlite3 和参数化 SQL；每次连接开启 foreign_keys，设置合理 busy_timeout（默认 5000ms）。数据库仅位于本机磁盘，禁止直接放在 NAS/NFS 或云盘同步目录。
- 默认 WAL；初始化检查实际 journal_mode，无法启用时明确降级并限制并发。默认 synchronous=FULL，后续只有基准测试及耐久性评估支持时才调整。
- 扫描 worker 仅执行外部引擎并返回事件；主线程或单一写入者持有写连接，短事务提交任务状态和有效缓存。禁止在事务内等待外部扫描完成；禁止跨线程共享同一 SQLite 连接。默认 4 个总引擎任务并发，避免 4×2 意外倍增。
- 同一资产重复扫描通过内容指纹、完整上下文与引擎版本键去重；跨进程使用模块级锁或带过期回收的租约，不依赖 WAL 自动避免重复执行。遇到读取失败、外部软链接、文件变化或不可信版本信息，保守禁用缓存。
- Ctrl-C 停止调度、终止子进程组、提交已完成任务、生成部分报告，退出码 130。下一次仅复用仍有效的完整结果；未完成任务重新执行。异常退出后的 running 状态标记为中断/待恢复，不标记通过。
- 报告与数据库不是同一个事务：先写入临时报告并原子发布，再更新 runs.report_path 和完成状态。启动时对未完成发布进行检查，保留可恢复附件，不自动删除。

### 14.5 迁移、备份与维护

SQL 迁移使用简单顺序版本文件（例如 migrations/001_initial.sql），校验版本及校验和；迁移前备份，事务执行，失败停止并保留旧库。禁止自动降级 schema 或删除未知版本库。使用 sqlite3.Connection.backup 获取一致快照，不在 WAL 活跃时仅复制主 db 文件。恢复前检查快照完整性并要求明确确认，关闭活跃写入者；备份权限 0600，目录 0700。定期检查 quick_check，必要时 integrity_check；缓存过期清理在显式维护命令或有限批次机会式清理中完成，不启动守护进程。

建议命令（W0 最小实现，后续按需增加）：

```bash
devctl storage status                  # schema、库大小、最近备份、可用性
devctl storage check                   # quick_check；不自动修复
devctl storage backup                  # 一致性快照，时间戳命名
devctl storage prune --dry-run         # 仅列出过期缓存及用户选择的历史范围
```

默认 TTL 7 天只适用于可重建扫描缓存；历史报告、资产历史及回滚备份不按 TTL 自动删除。历史清理和报告文件删除分别审批。旧 V4 JSON 缓存与报告保持可读；仅在完整键及 schema 兼容验证后导入缓存，否则重新扫描。迁移不得修改已有 Skills、第三方 Agent 配置或旧报告。

### 14.6 W0/W1 补充验收与性能预算

| 验收点 | 目标 |
|---|---|
| 运行时重量 | 核心直接第三方依赖仅 Rich；sqlite3 来自 Python；无后台服务或端口 |
| CLI 启动 | --help 热启动中位数目标 ≤200ms；不创建数据库；记录实测环境 |
| 数据一致性 | 唯一键、事务回滚、两进程锁竞争、迁移失败、崩溃恢复测试通过 |
| 缓存正确性 | 修改内容、引擎、参数、规则、上下文、过期时间均能正确失效；失败不缓存为成功 |
| 报告兼容 | 下载目录时间戳输出、旧报告可访问、断网查看与 MD/HTML/CSV 一致 |
| 性能 | 同批资产比较串行/4/8 并发及热缓存；记录各阶段耗时、CPU/内存、数据库写入开销 |
| 数据安全 | 权限、脱敏、备份恢复、SQL 参数化及报告注入测试通过 |

所有指标为设计验收目标，非现有实现的测试成绩。只有实测证明需要时才增加存储复杂度。W0 先实现连接、迁移、事务和备份的最小闭环；W1 再接入 Skills 缓存和任务历史；其他模块共享基础设施但独立维护业务数据。保留现有脚本直到迁移对照通过。


## 15. 统一报告设计与零渲染依赖（v1.3 强制规范）

本章为报告相关最终约束；若历史章节存在冲突，以本章为准。其他 v1.2 架构、SQLite、CLI、模块、迁移和安全规范不变。

### 15.1 视觉与信息架构

| 区域 | Markdown | HTML |
|---|---|---|
| 页首 | 标题、时间、运行范围、版本 | 紧凑标题、元数据、报告导航 |
| 概览 | 关键数字表、状态文字与图标 | 中性色统计卡、覆盖与风险摘要 |
| 问题 | 高危及失败优先，分级表格 | 风险优先、搜索筛选、详情展开 |
| 明细 | 按模块/Agent 分节、完整记录 | 可排序表格、分页、详情、路径复制 |
| 结尾 | 修复建议、局限、附件链接 | 同样内容、CSV/MD 链接、打印样式 |

统一使用 ✅ 未报告风险且检查完成、⚠️ 风险或待确认、❌ 高危或失败（文字区分）、⏭️ 未检查；不能仅靠颜色区分状态。HTML 使用系统字体、CSS 自定义属性、浅/深色主题、约 1120px 最大正文宽度、适度留白、细边框、响应式布局、可见焦点与打印样式。避免大面积高饱和颜色、装饰动画及无用图表。需要进度或比例图时采用 CSS 或原生 SVG，并保留数值文字。不同模块复用同一视觉模板，不能各自新增界面框架。

### 15.2 实现方式

- Python 标准库：`html.escape`、`string.Template`（或明确的字符串模板）、`csv`、`pathlib`、`datetime`。MD 直接按结构化数据生成；HTML 直接从同一数据模型生成，不经过 Markdown 转 HTML。
- HTML/CSS/少量原生 JS 随包发布，可直接打开 file:// 下的 index.html。默认无网络请求、无外部字体、无 CDN、无 fetch 依赖；静态正文在禁用 JS 时仍可读。仅筛选、排序、展开、复制等增强功能使用 JS；剪贴板不可用时提供可选中文本。
- 禁止引入 Jinja2、Markdown、markdown-it、Mistune、Pandoc、Chart.js、Bootstrap、Tailwind、React、Vue 或其他第三方报告渲染依赖。Rich 仅用于 CLI，不承担报告渲染。无需 Node、浏览器自动化运行时或本地 Web 服务。
- 从统一结构化 Result 生成三种格式；先脱敏、再按目标上下文转义。MD 处理管道、换行、反引号、链接及不可信 HTML；HTML 禁止把不可信文本注入 innerHTML 或脚本；CSV 防公式注入。报告不包含认证信息，不自动联网。
- 默认目录 `~/Downloads/devkit-<module>-<YYYYMMDD-HHMMSS>-<suffix>/`，以本地时间标注时区，原子发布，避免覆盖。支持 `--output-dir`、`--no-open`；reports 默认打开最新 HTML，MD/CSV 同目录可用。中断或部分失败仍输出三种格式并标注不完整，不伪造通过结论。

### 15.3 验收

W0 建立三种格式的共用模板和测试；W1 迁移 Skills 结果。使用 0、85、1000 条记录及中英文、长路径、恶意文本、失败、中断等样例，检查三种报告数量、风险、覆盖、耗时一致，CSV 可读，MD 原文及常见 GFM 阅读器效果清晰，HTML 在 Safari/Chromium 离线、深浅色、窄屏及打印环境下可阅读。检查禁用 JS 的核心信息、无外部请求、无新增第三方渲染依赖及转义安全。上述为实施验收目标，尚非已实现或实测结果。


## 16. Skills 安全审计专项设计（v1.4 强制规范）

### 16.1 问题、根因与修订目标

V1.3 的双引擎扫描能产出报告，但报告可信度不足以支撑处置决策。V1.4 不通过减少检测项或放宽规则来“降低告警”，而是把“扫描是否完成”“风险有多高”“是否恶意”“是否已人工复核”拆成独立事实，并为每条结论保留可复查证据。

| 现存问题 | 根因 | V1.4 决策 |
|---|---|---|
| 安全报告可信度不足 | 状态、风险、结论混在一个 verdict；证据链不完整 | 四轴模型（16.3）；原始 JSON + SHA-256 + 命令/版本/退出码入证据清单；报告 headline 同时展示风险与完整性 |
| 扫描状态与风险等级混淆 | 把 `TIMEOUT/NONZERO` 与 `HIGH` 共用颜色/字段 | 任务状态与风险等级分列；`UNKNOWN` 永不映射为 `NONE`；未完成不得显示为通过 |
| NVIDIA 风险解析不完整 | 只读取 `severity`，忽略 `risk_score`、`recommendation`、`max_issue_severity`、`analysis_completeness`、`execution_successful` | 专用解析器读取完整契约；退出码 1 在存在有效报告时按“完成但高风险”处理 |
| INFO 被误计为安全风险 | 把所有非零严重度都当作风险 | `INFO` 只进入“提示与建议”，不计入风险数，不影响风险等级；仍完整展示，不隐藏 |
| 缓存失效条件不足 | 仅以内容 + 路径 + 引擎版本粗粒度缓存 | 键包含 schema、引擎版本、二进制摘要、规则/策略指纹、参数、内容、路径上下文、扫描深度与工具版本；失败/超时/解析异常/不完整不缓存 |
| 只有“风险/安全”二元结论 | 没有来源、影响、复核与处置层 | 新增来源校验、跨 Agent 影响、人工复核、精确误报、可恢复隔离；风险等级不等于恶意判定 |

不可违背的约束：

1. 不为了减少告警暂停、降级或跳过任何已启用的扫描器分析器；不删除 `--use-behavioral` / `--no-llm` 等既定深度参数来换速度。
2. 风险等级是“检查结果”，不是“恶意判定”。系统自动结论只能是 `NO_RISK_REPORTED / ADVISORY_ONLY / RISK_REPORTED / REVIEW_REQUIRED / AUDIT_INCOMPLETE`，`CONFIRMED_MALICIOUS` 只能由人工复核写入。
3. 禁止自动删除 Skills、插件或个人文件。隔离必须是显式计划、显式确认、可恢复、有清单的操作。
4. 原始引擎输出必须保留为证据附件；报告只引用，不覆盖、不篡改。原始证据与报告同权限保护（目录 0700、文件 0600）。
5. 未报告风险不代表安全；审计不完整不得显示为通过。

### 16.2 真实版本与契约核查（2026-12-13 本机）

核查对象为当前 Mac 的实际安装，不以历史附件或训练记忆为准。

| 引擎 | 本机版本 | 可执行文件 | 规则/策略来源 |
|---|---|---|---|
| Cisco Skill Scanner | `skill-scanner 2.3.3` | `~/.local/bin/skill-scanner` | 包内 `data/packs/**/*.yaml|*.yar`、`data/*_policy.yaml`、YARA 与 Python analyzer |
| NVIDIA SkillSpector | `SkillSpector v2.13.9` | `~/.local/bin/skillspector` | 包内 `yara_rules/*.yar`、`nodes/analyzers/*.py` 规则常量与评分策略 |

#### 16.2.1 退出码协议

Cisco `skill-scanner scan`（2.3.3）：

| 退出码 | 含义 | DevKit 解释 |
|---|---|---|
| 0 | 扫描流程完成并写出报告 | 解析报告；0 不代表无风险 |
| 1 | `--fail-on-findings` / `--fail-on-severity` 命中，或扫描过程异常 | DevKit 不传 gate 参数；若存在可解析 JSON 且有 `findings` 结构，按完成处理并记录 `exit=1`；否则 `EXIT_ERROR` |
| 2 | 参数/策略/分析器配置错误 | `CONFIG_ERROR`，审计不完整 |
| 130 | 用户中断 | `INTERRUPTED`，保留已完成结果 |

NVIDIA `skillspector scan`（2.13.9）：

| 退出码 | 含义 | DevKit 解释 |
|---|---|---|
| 0 | 扫描完成 | 解析报告；0 不代表无风险 |
| 1 | 默认 `risk_score > 50`，或 `--fail-on-findings` / `--fail-on-incomplete` / `--min-coverage` 命中 | 若 JSON 完整且 `execution_successful=true`，按“完成但高风险/不完整”处理；不得当作执行失败 |
| 2 | 输入/配置/执行异常（包括 `execution_successful=false`） | `EXECUTION_ERROR`，审计不完整 |
| 130 | 用户中断 | `INTERRUPTED` |

实测：`skillspector scan ~/.cc-switch/skills/apple-hig --no-llm --format json` 返回 1，同时生成完整 JSON（`risk_assessment.score=100`）。旧逻辑把退出码 1 当作 `NONZERO` 并标记“未完成审计”，这是必须修复的核心误判。

#### 16.2.2 输出 JSON 契约

Cisco 单 Skill JSON（`scan`，非 `scan-all`）：

```text
skill_name, skill_path, is_safe, max_severity, findings_count, findings[],
scan_duration_seconds, duration_ms, analyzers_used, timestamp, scan_metadata,
[analyzers_failed], [llm_usage], [suppressed_findings]
```

- `findings[]`：`id, rule_id, category, severity, title, description, file_path, line_number, snippet, remediation, analyzer, metadata`。
- `is_safe` 仅在不存在 `CRITICAL/HIGH` 时为真；`MEDIUM/LOW/INFO` 仍可 `is_safe=true`。因此 `is_safe` 不能替代风险等级。
- `scan_metadata` 含策略名/版本、`policy_fingerprint_sha256`、CEL 模式、规则契约状态、taxonomy 版本，可作为缓存与审计证据。

NVIDIA 单 Skill JSON：

```text
skill{name,source,scanned_at,origin}, risk_assessment{score,severity,recommendation,max_issue_severity},
components[], structured_summaries[], issues[], suppressed_count, suppressed[],
metadata{has_executable_scripts,skillspector_version,llm_requested,llm_available,meta_analysis_applied,inference_usage,llm_provenance,filtering_mode},
execution_successful, analysis_completeness{total_components,scanned_components,coverage_percent,is_complete,status,execution_successful,fully_inspected_files,partially_inspected_files,entirely_uninspected_files,ledger_exceptions[]}
```

- `issues[]`：`id, finding_id, category, pattern, severity, confidence, location{file,start_line,end_line,start_column}, finding, explanation, remediation, code_snippet, intent, tags, evidence, match_fingerprint, occurrences[], surface`。
- 风险分档：`>=81 CRITICAL`、`>=51 HIGH`、`>=21 MEDIUM`、`>=0 LOW`；`recommendation` 为 `SAFE / CAUTION / DO_NOT_INSTALL`，是建议不是恶意判定。
- `max_issue_severity` 与 `risk_assessment.severity` 可以不同（例如单条 `HIGH` 但总分 `LOW`）；报告必须同时展示，不得互相覆盖。
- `analysis_completeness.is_complete=false` 或 `status=partial` 表示覆盖不完整；即使 `execution_successful=true`，也只能标 `PARTIAL`，不能标“通过”。

两个引擎的 JSON 都可能出现未知新增字段。解析器必须容错：已知字段缺失要降级为 `SCHEMA_MISMATCH` 而不是猜测；未知字段原样保留在证据中，不据此臆造严重度。

#### 16.2.3 规则指纹

`rules_fingerprint(engine)` 由以下内容计算 SHA-256，并在扫描前一次性求值：

- Cisco：`<exe> --version` 输出、`data/*_policy.yaml`、`data/packs/**/pack.yaml`、`data/packs/**/signatures/**`、YARA 文件；若报告给出 `policy_fingerprint_sha256`，再与其交叉校验。
- NVIDIA：`<exe> --version` 输出、`yara_rules/**`、`nodes/analyzers/**/*.py` 的摘要（只读，不执行）。
- 无法读取规则文件时记录 `rules_fingerprint=UNKNOWN`，并且该次结果禁止写入长期缓存。

### 16.3 判定模型：执行状态、完整性、风险、人工结论四轴分离

每个 Skill 的审计结果至少包含以下独立字段：

| 轴 | 取值 | 规则 |
|---|---|---|
| 执行状态 `task_status` | `OK / PARTIAL / TIMEOUT / EXIT_ERROR / CONFIG_ERROR / PARSE_ERROR / SCHEMA_MISMATCH / MISSING_ENGINE / SKIPPED / INTERRUPTED` | 描述“扫描跑得怎么样”，不得携带风险含义 |
| 审计完整性 `completeness` | `COMPLETE / PARTIAL / FAILED / NOT_RUN` | 由引擎是否全部完成、证据是否可解析、覆盖是否 100%、来源是否可确认综合得出 |
| 风险等级 `risk_level` | `NONE / INFO / LOW / MEDIUM / HIGH / CRITICAL / UNKNOWN` | 只由有效发现计算；`INFO` 为提示，不计入风险 |
| 人工结论 `review_status` | `UNREVIEWED / ACKNOWLEDGED / CONFIRMED_RISK / FALSE_POSITIVE / ACCEPTED_RISK / MITIGATED` | 只由人工写入；未复核不得推断为安全或恶意 |

派生显示结论 `verdict`：

- `AUDIT_INCOMPLETE`：任一必需引擎失败、超时、解析异常、缺失或完整性 `FAILED`。
- `REVIEW_REQUIRED`：完整但双引擎分歧、HIGH/CRITICAL、来源可疑、或影响面涉及多个 Agent 且存在 MEDIUM 以上风险。
- `RISK_REPORTED`：完整、存在 LOW/MEDIUM/HIGH/CRITICAL 且无需强制复核。
- `ADVISORY_ONLY`：只有 INFO/提示，没有风险级发现。
- `NO_RISK_REPORTED`：完整且没有任何发现。

`verdict` 不等于恶意。报告和终端必须同时显示 `risk_level`、`completeness`、`review_status`，禁止只显示一个图标就下结论。

严重度映射：

| 来源 | 映射 |
|---|---|
| Cisco `CRITICAL/HIGH/MEDIUM/LOW/INFO` | 同名映射；`SAFE` → `NONE` |
| NVIDIA `issues[].severity` | 同名映射；无 issue → `NONE` |
| NVIDIA `risk_assessment.severity` | 仅作为引擎汇总，不覆盖逐条发现；与逐条最高级别不同时标 `DIVERGENT_WITHIN_ENGINE` |
| 未知字符串 | `UNKNOWN`，审计完整性降级；不得当作 `NONE` 或 `INFO` |

`INFO` 处理：单独字段 `advisory_count` 与 `advisories[]`；`findings.csv` 中 `disposition=ADVISORY`；风险汇总不计入。提示仍然完整展示规则、文件、行号和修复建议，不得为了“少告警”删除。

### 16.4 引擎适配器与专用解析器

统一接口（Python 标准库）：

```text
EngineAdapter
  id / display_name
  probe() -> EngineProbe(installed, version, exe_path, rules_fingerprint, error)
  build_argv(skill_path, artifact_path) -> list[str]   # 参数数组，绝不 shell=True
  parse(artifact_bytes, exit_code, stderr_text) -> EngineResult
  describe_depth() -> dict   # 已启用/未启用的分析器，用于报告审计深度
```

硬性规则：

- 命令固定为 `skill-scanner scan <path> --use-behavioral --format json --output <artifact> --compact` 与 `skillspector scan <path> --no-llm --format json --output <artifact>`。
- DevKit 不添加 `--fail-on-*` 门禁参数，避免把“策略门禁”与“扫描失败”混为一谈；退出码含义由适配器解释。
- 每次执行写独立 `artifacts/raw/<skill-id>/<engine>.json`，同目录记录 `<engine>.meta.json`（argv、cwd、退出码、耗时、stderr 摘要、stdout 摘要、文件 SHA-256、引擎版本、规则指纹）。
- stderr/stdout 只保留截断后的诊断摘要；完整原文进日志附件。禁止把凭据、Cookie、Authorization 写入报告。
- 解析器只读证据，不重新扫描。解析失败必须给出可定位原因：空文件、非 UTF-8、JSON 截断、顶层类型错误、必填字段缺失、发现项类型错误。
- `analyzers_failed` / `suppressed_findings` / `ledger_exceptions` 不丢弃；分别进入“引擎自述异常”“被策略抑制（仍记录）”“覆盖例外”。
- 不把引擎的 `safe`/`SAFE` 字段直接当作 DevKit 风险结论。

Cisco 解析要点：单 Skill 顶层是 `ScanResult`；若收到 `scan-all` 的 `Report` 形状（`scan_results[]`），只取与目标路径匹配的结果；多结果或路径不匹配 → `SCHEMA_MISMATCH`。`findings_count` 与 `len(findings)` 不一致时记录不一致，不擅自补齐。

NVIDIA 解析要点：`risk_assessment` 缺失 → `SCHEMA_MISMATCH`；`execution_successful=false` → `EXIT_ERROR`；`analysis_completeness` 缺失 → `PARTIAL`；`issues[].severity` 未知 → 该条 `UNKNOWN` 并使完整性降级；`suppressed_count != len(suppressed)` → 记录证据告警。

### 16.5 来源校验（离线）

对每个内容唯一项生成 `SourceAssessment`：

- `canonical_path` 必须能 `resolve(strict=True)`；解析失败 → `BROKEN_LINK`，不缓存。
- 路径必须位于声明根目录（配置的 Agent roots 或 `--extra`）内；越界软链接 → `OUT_OF_SCOPE_LINK`，标 `SUSPICIOUS`。
- 所有者必须是当前用户；组可写/其他可写、setuid/setgid、设备文件、FIFO → `SUSPICIOUS` 并给出原因。
- SKILL.md frontmatter 使用标准库做最小解析：`name`、`version`、`license`、`allowed-tools`、外部 URL。目录名与 `name` 不一致、缺少 license、声明 `allowed-tools` 过宽 → `ADVISORY`，不直接判恶意。
- 记录文件数量、可执行文件数量、隐藏文件数量、符号链接数量、总字节；超过合理上限时标 `LARGE_ASSET` 提示，但不跳过扫描。
- 签名/发布者：本机无代码签名验证能力时固定为 `UNSIGNED_UNVERIFIED`；不得显示“已验证发布者”。
- 若目录内存在 `.git`，只读记录 HEAD commit 与是否存在 remote（不读取 URL 中的凭据、不联网）。

来源状态：`VERIFIED_LOCAL / ADVISORY / SUSPICIOUS / BROKEN / UNKNOWN`。只有 `VERIFIED_LOCAL` 可用于“来源无异常”的文字；其他状态在报告中显示为待确认。

### 16.6 跨 Agent 影响分析

- 以内容指纹聚合 `skill_assets`，以 `skill_sources` 保留全部 Agent、别名路径、类别与观察时间。
- 影响面 = 所有引用该内容的 Agent 集合（包括软链接、共享目录、CC Switch 同步副本）。同内容不等于所有运行上下文同等安全；报告注明“内容相同，运行上下文未逐一验证”。
- 任一风险发现产生 `ImpactAssessment`：受影响 Agent 列表、别名数量、是否跨 Agent 共享、是否存在插件/内置/缓存来源、是否仅盘点未审计的配置候选。
- 影响面不参与风险等级计算，只影响复核优先级与处置建议。禁止用 Agent 数量阈值自动判定高危。
- 报告提供 `impact.csv`：asset_id、content_hash、engine、rule_id、risk_level、impacted_agents、alias_count、source_status、review_status。

### 16.7 人工复核与精确误报管理

复核记录存 SQLite（`skill_reviews`），字段至少包含：`review_id`、`asset_id`、`content_hash`、`engine`、`rule_id`、`finding_fingerprint`、`status`、`reviewer`、`note`、`created_at`、`engine_version`、`rules_fingerprint`、`expires_at`。

- `finding_fingerprint` 由 `engine + rule_id + 规范化文件相对路径 + 起始行 + 归一化匹配文本/证据摘要 + content_hash` 计算；不使用 Skill 名称或报告序号。
- 误报必须是“单条发现级”标注；默认不支持按规则全局抑制。确需规则级豁免时，必须单独记录作用域、理由、审批人，并在报告中显著标注“范围豁免”，且不降低扫描深度。
- 内容、引擎版本或规则指纹变化时，旧误报自动失效并回到 `UNREVIEWED`；不得跨版本继承。
- 误报只影响“有效风险/待复核队列”，不影响原始发现数量、证据和审计完整性；`findings.csv` 同时保留 `raw_disposition` 与 `review_status`。
- 复核状态变更写审计日志（追加式），不物理删除历史记录。
- 终端 `skills review list/set` 与报告中的复核队列共享同一数据源。

### 16.8 可恢复隔离（禁止删除）

隔离是处置建议的执行方式，不是扫描器的自动动作。

流程：

1. `skills isolate plan --asset-id ... --reason ...` 默认只读，输出目标、真实路径、内容哈希、受影响 Agent、将移动到的隔离目录、回滚命令。
2. `skills isolate apply --plan <id> --yes` 才执行；无 `--yes` 一律不动作。
3. 隔离目录为 `~/.local/share/devkit/quarantine/<UTC时间戳>-<随机后缀>/`，`manifest.json` 记录原始路径、真实路径、类型、权限、内容哈希、Agent、发现指纹、操作者、时间、计划 ID。
4. 仅允许移动配置根目录内的对象；跨文件系统、路径越界、目标已存在、哈希变化时拒绝执行。
5. 不删除隔离内容；不递归删除符号链接目标；对共享内容移动真实目录后，所有别名会失效，计划中必须列出。
6. `skills isolate restore --id ... --yes`：校验清单与哈希，原路径必须为空；恢复后重新计算哈希；冲突时保留隔离件并要求人工处理。
7. 所有隔离/恢复事件写入 SQLite 与追加日志；报告中显示“已隔离/已恢复/待处理”，但不把隔离当作风险等级。

### 16.9 缓存失效矩阵

缓存键（SHA-256，canonical JSON）：

```text
cache_schema_version, devkit_version, engine_id, engine_version, exe_sha256,
rules_fingerprint, argv, scan_depth, content_hash, canonical_path,
source_context_hash, timeout_seconds
```

| 变化 | 是否失效 | 说明 |
|---|---|---|
| 文件内容/权限/相对路径变化 | 是 | 指纹包含完整字节与权限 |
| 引擎版本或二进制变化 | 是 | 防止规则/行为变化复用旧结果 |
| 规则/策略/YARA 指纹变化 | 是 | 规则更新必须重扫 |
| 参数或扫描深度变化 | 是 | 含分析器开关、超时 |
| 路径/Agent 来源上下文变化 | 是 | 绝对路径依赖与加载上下文可能不同 |
| cache schema 或 DevKit 版本变化 | 是 | 解析语义可能变化 |
| TTL 过期（默认 7 天） | 是 | 过期即重扫 |
| 证据附件缺失或哈希不符 | 是 | 不允许引用已删除旧报告 |
| 任务状态非 `OK`/`PARTIAL` | 不写入 | 超时、解析异常、执行失败不得缓存为成功 |
| 完整性 `FAILED` | 不写入 | 只缓存可解释、证据完整的规范化结果 |
| 人工误报/复核变化 | 否 | 复核是独立层，不改变扫描缓存 |

命中缓存时仍生成当前报告、复制证据校验信息、标注“缓存命中”；不得引用旧报告路径宣称完整。缓存只存规范化结果与证据摘要，原始 JSON 仍在报告 artifacts 中。

### 16.10 证据、报告与终端交互

报告目录：

```text
devkit-skills-<timestamp>-<suffix>/
  index.html
  summary.md
  results.csv
  findings.csv        # 含 INFO(ADVISORY)、复核状态、影响 Agent、证据哈希
  coverage.csv        # 目录/引擎覆盖、退出码、耗时、缓存、失败原因
  impact.csv
  reviews.csv
  evidence.csv        # 每个引擎原始附件、SHA-256、命令、版本、规则指纹
  artifacts/raw/<skill-id>/<engine>.json
  artifacts/meta/<skill-id>/<engine>.meta.json
  logs/
```

报告首屏必须同时出现：运行范围、引擎与版本、风险汇总（不含 INFO）、提示数量、审计完整性（完成/部分/失败）、待复核数、缓存命中、未检查项。风险表默认按 `CRITICAL → HIGH → MEDIUM → LOW` 排序，INFO 单独分区。每行展示：Skill、风险、完整性、引擎状态、双引擎是否分歧、影响 Agent、来源状态、复核状态、证据链接。

终端输出示例（模拟，非实测）：

```text
DevKit / Skills · 双引擎安全审计
Cisco 2.3.3 (behavioral) · NVIDIA 2.13.9 (no-llm) · 并发 4 · 增量开启
[████████████░░░░░░░░] 60%  51/85
风险 HIGH 2 · 提示 INFO 7 · 审计完整 78/85 · 待复核 4 · 缓存命中 23

⛔ apple-hig          CRITICAL  PARTIAL   Cisco LOW/OK  NVIDIA CRITICAL/exit1  ⚠️分歧  👥 3 Agents  🔎待复核
⚠️ arkcli-auth       MEDIUM    COMPLETE  Cisco INFO/OK NVIDIA MEDIUM/OK      👥 2 Agents
✅ frontend-design   NONE      COMPLETE  Cisco NONE/OK NVIDIA LOW/OK(提示 1)
⏭️ example-skill     UNKNOWN   FAILED    Cisco TIMEOUT NVIDIA PARSE_ERROR     审计不完整
📄 ~/Downloads/devkit-skills-<timestamp>/index.html
```

- 状态词与风险词分开：`OK/PARTIAL/TIMEOUT/FAILED` 不与 `HIGH/CRITICAL` 共用同一语义。
- 颜色只做辅助，必须有文字；`INFO` 不使用红色风险图标。
- 详情默认折叠；`--verbose` 显示规则、文件、行号、证据摘要、退出码与复核入口。
- HTML 增加筛选：风险、完整性、引擎状态、复核状态、来源状态、影响 Agent；详情展开显示证据与处置建议。无 JS 时核心表格仍可读。
- 报告不提供“一键删除/一键隔离”按钮；隔离只能通过带确认的 CLI 计划执行。

### 16.11 真实样本回归基线

`tests/fixtures/scans/` 保存脱敏后的真实输出及来源说明：

| 样本 | 来源/命令 | 覆盖点 |
|---|---|---|
| `cisco_info.json` | `skill-scanner scan .../java-junit --use-behavioral --format json` | INFO 误报、`is_safe=true`、Cisco 0 退出 |
| `cisco_low_info.json` | `.../apple-hig` | LOW + INFO 混合，风险与提示分离 |
| `cisco_clean.json` | `.../frontend-design` | 无发现、`max_severity=SAFE` |
| `nvidia_critical_partial.json` | `skillspector scan .../apple-hig --no-llm`，退出码 1 | 非零退出 + 有效报告、`score=100`、`is_complete=false`、`max_issue_severity=HIGH` |
| `nvidia_medium_high.json` | `.../arkcli-auth`，退出码 0 | `score=26`、`MEDIUM/CAUTION`、逐条 HIGH |
| `nvidia_low_high.json` | `.../frontend-design`，退出码 0 | 逐条 HIGH 但总分 LOW/SAFE，风险等级不叠加 |
| `nvidia_clean.json` | `.../agent-browser` | 零发现 |
| `cisco_truncated.json` | 由真实样本截断 | 解析异常，证据保留，不缓存 |

每个 fixture 附 `fixture_manifest.json`：原始命令、引擎版本、捕获时间、原始 SHA-256、脱敏规则（仅替换本机用户目录，不改结构/严重度）、真实退出码。派生样本必须显式标注 `derived=true`，不能伪装为真实完整输出。

回归测试至少覆盖：非零退出码、超时、解析异常、INFO 提示、双引擎分歧、缓存失效、隔离恢复、来源可疑、跨 Agent 影响、报告转义、复核/误报失效。

### 16.12 W1 实施任务更新（V1.4）

W1 拆为三个可独立验收的提交序列，先设计/样本，再代码：

| 任务 | 交付 | 验收 |
|---|---|---|
| W1-D1 设计与取证 | 本章、真实样本、fixture manifest、退出码/契约记录 | 文档与真实 JSON 一致；样本可复现命令与版本；不把派生样本标为真实 |
| W1-D2 引擎与解析 | `EngineAdapter`、Cisco/NVIDIA 专用解析器、规范化模型、证据清单、缓存键 | 单测覆盖 6 类状态；INFO 不计风险；NVIDIA rc=1 有报告时按完成；未知字段/缺字段降级；失败不缓存 |
| W1-D3 审计编排 | 库存/指纹、来源校验、影响分析、SQLite 复核与缓存、隔离计划/恢复、MD/HTML/CSV、终端 | CLI 可跑；报告四轴分离；误报失效；隔离可恢复；真实样本端到端；无自动删除 |

W1 必测（在 v1.3 基础上追加）：

- 同一真实样本重复解析结果稳定；缓存命中与重扫结果一致。
- 修改内容/权限/引擎版本/规则指纹/参数/路径/TTL 分别使缓存失效；超时/解析失败不写入。
- 双引擎一方 0 发现、另一方 CRITICAL 时标 `REVIEW_REQUIRED`，不标 `NO_RISK_REPORTED`。
- INFO 只进入提示区；`findings.csv` 的 `disposition` 与风险汇总一致。
- 误报标注后原始发现仍在、证据仍可打开、内容变化后误报失效。
- 隔离计划默认不执行；`--yes` 后原路径消失、隔离清单可读、恢复后哈希一致；不存在自动删除入口。
- 报告在断网、禁用 JS、深浅色、窄屏下可读；MD/HTML/CSV 计数一致；无新增第三方渲染依赖。
- 性能测试不关闭任何分析器；记录各阶段耗时、CPU/内存与缓存收益。

### 16.13 已知限制与回滚

- 两个扫描器都可能更新 JSON 字段、退出码或规则；适配器必须按版本探测并在未知契约时降级为 `SCHEMA_MISMATCH`，不得猜测。
- 本机未验证代码签名、发布者身份或网络信誉；来源校验只覆盖本地文件系统与清单事实。
- `--no-llm` 的 NVIDIA 扫描覆盖静态/YARA/行为规则，不等同 LLM 语义审计；报告必须标注 `llm_requested=false`。
- 行为分析器不执行不可信 Skill 的真实业务脚本；扫描器自身的网络/上传能力默认不启用。
- 隔离只保证“可恢复移动”，不保证运行中的 Agent 已卸载；恢复前仍需人工确认 Agent 状态。
- 回滚：代码通过 Git tag/commit 回退；数据库迁移失败保留旧库；隔离通过 manifest 恢复；报告目录不自动删除。
