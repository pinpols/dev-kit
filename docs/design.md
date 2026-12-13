# DevKit — 本地开发与环境维护工具集

版本：v1.3 架构基线 | 2026-12-13

本版变更：统一正式报告为 Markdown、HTML、CSV，强化零第三方渲染依赖和视觉规范。继承 v1.2：采用标准库 SQLite 管理本地状态、扫描缓存和历史索引；保留 TOML 配置、离线静态报告、Rich CLI 与所有既有模块。禁止独立数据库服务及重型框架。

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
| W1 | skillsctl 原样接入并逐步迁移 | 旧命令可用；同样目录对照旧版清单；85 为历史参考非硬编码；报告在 Downloads；真实双引擎 smoke test |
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
