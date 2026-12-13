# DevKit 开发约束

以 docs/design.md V2.0 为基线：第 1–16 章的安全、只读、离线与报告规则继续有效，第 17 章定义 TypeScript + Bun 迁移。迁移提案获用户批准前，Python V1.4 是唯一正式实现；批准后按 T0→T6 顺序推进，不跳阶段。先完成 W0，再 W1；其他模块逐阶段实施。

## 通用红线（与语言无关，始终有效）

- 报告只默认 MD、HTML、CSV；原生 HTML/CSS/JS，禁止第三方渲染和 CDN。
- 默认只读、离线；修改前预演、备份、确认，绝不自动覆盖现有 skillsctl。
- 先对比本机 legacy 实际版本和 SHA-256；保留行为分析、双引擎、去重及缓存。
- 不把未检查、失败或未知结果标为安全；不得输出凭据。
- 每阶段提交测试、已知限制及回滚方案；禁止声称未测试功能已完成。
- 禁止服务、ORM、消息队列、事件总线、依赖注入容器、插件平台、全屏 TUI、联网遥测、AI SDK。SQLite 仅作嵌入式存储。

## 迁移期规则（Python → TypeScript + Bun）

- 方案以 [设计 §17](docs/design.md#17-typescript--bun-迁移专项设计v20) 与 [ADR-002](docs/adr-002-typescript-bun.md) 为准，用户已于 2026-12-13 批准并确认：单包 + 目录边界、不引入 zod、增强输入层推迟、发布为单文件。Bun 1.4.5 已按校验和装在 `~/.local/bin/bun`，T0 结果见设计 §17.12。用户确认 T0 结果前，不创建 `package.json`、不改本机入口；确认后才进入 T1。
- 输出层写 stdout 须等待写回调或设 `process.exitCode`，不得在大输出后直接 `process.exit()`，并要处理 `EPIPE`（S2 实测会截断管道输出）。
- 迁移期间 Python 只接受正确性与安全缺陷修复，不加新功能；修复后须同步更新黄金契约语料。TS 端以语料对拍作为行为一致的证据，不以人工比对代替。
- 两端共用同一份 `migrations/*.sql`，迁移校验 SHA-256；TS 与 Python 不得同时写同一数据库，对照时使用独立 `DEVKIT_HOME`。
- 每个 T 阶段独立提交，附适用 CLI 编号、测试证据、未测项、回滚命令。T6 才允许切换入口，且需用户确认；Python 代码只归档到 `legacy-py/`，未经用户另行批准不得删除。
- 引用 OpenCode、Gemini CLI 的做法必须附固定提交链接（现用 OpenCode `e63e5a4`、Gemini CLI `1ae374f`，见设计 §17.2）；未核对的参考只能标注“未核对”，不得据此新增依赖或结构。OpenCode 的 effect、drizzle、Hono、OpenTUI 不采用。

## 目标技术栈（TS 阶段适用）

- 运行时 Bun（版本写入 `.bun-version` 与 `packageManager`），TypeScript strict，`bun:sqlite`、Bun 内置 TOML、`Bun.spawn`；测试 `bun test`；开发依赖仅 `typescript`、`@types/bun`、`@biomejs/biome`。
- 运行时第三方依赖预算为 0。新增任何依赖（含候选 `zod`、`yargs`）须先写明替代方案、收益、体积与启动成本，并经用户批准；同步更新 `package.json`、`bun.lock`、CI 与回退说明。
- 提交 `bun.lock`，用 `bun install --frozen-lockfile`；不得提交 `node_modules`、数据库及其 `-wal/-shm`、报告和凭据。
- 发布形态为 `bun build --compile` 单文件；资源（SQL、CSS、JS、TOML）以文本导入嵌入，不依赖运行时联网或外部字体。

## 分层与编码边界

- 新功能默认写在 `src/`（TS）。`src/core/`、`src/modules/`、`src/adapters/` 不得读写 `process.stdout/stdin`，不得导入 `cli/`、`ui/`、`workbench/`；由边界测试强制。
- Shell 只用于准备环境、定位入口或 `exec ... "$@"` 原样转发参数和退出码。已有 `devctl` 入口直接复用。禁止 `eval`、拼命令、内嵌业务代码或解析业务输出。
- CLI 参数、配置、外部工具调用与结果判定、缓存、报告和用户数据变更统一由 TypeScript 负责。外部命令只经 `core/runner.ts` 传参数数组，统一超时、`AbortSignal`、输出上限与进程组终止；禁止 `shell: true`、字符串拼接命令，`Bun.$` 仅限测试中的固定字面量。写用户资产只经 `core/policy.ts`。不得在两种语言中重复实现规则。
- `legacy/` 只作对照，禁止照搬旧脚本架构。

## 统一 CLI 与工作台

- 维护 [W1.5 轻量工作台](docs/design.md#1321-统一入口与轻量工作台) 时，保留 W0/W1 回归和直接命令。各阶段实际范围见[验收记录](docs/cli-acceptance.md)。
- 新能力先提供可独立调用的 `devctl` 子命令。工作台和兼容入口只转换参数，复用同一份 `CommandSpec` 的定义、校验、执行、确认和结果模型。禁止菜单专属业务、重复参数表或解析终端文本。
- 仅无参数、标准输入和输出均为 TTY 且非 CI 时允许进入工作台。显式命令不进入会话，非交互调用不得等待输入或污染 JSON。
- 启动与补全不执行探测或写入。历史只在内存保留允许的命令名，不记录参数、确认或原始输入。工作台不得自动批准操作、执行任意 Shell 或引入全屏 TUI（Ink、OpenTUI 等均不采用）。
- 变更命令时同步更新 [命令说明](docs/commands.md)，验证直接调用与交互调用结果一致，并覆盖非交互和中断场景。

### W1.5 开发与审查

按[设计 §13.2.2](docs/design.md#1322-命令架构与迁移顺序)扩展。只读诊断复用 `commands/checks`，独立业务操作在 `commands/` 注册。以 [ADR-001](docs/adr-001-cli.md) 的 CLI-01 至 CLI-12 为验收清单，TS 迁移后编号与语义不变；提交时注明适用编号、测试证据与未测项。

- CLI-01～04：`main.ts` 选择入口，`commands/` 按模块注册，`modules/` 执行业务。参数、帮助、补全同源于 `CommandSpec`。完整路径、同层别名和导航保留名冲突必须报错并指出双方来源，禁止静默覆盖或自动改名。
- CLI-05～06、09：`workbench/` 只负责会话、导航和输入。补全只读静态候选，回车后重新精确解析。禁止子进程套调 `devctl`、动态插件扫描和从补全直接执行。
- CLI-07～08：每次调用重新解析和校验，不复用授权。结构化结果交给输出层，JSON 请求的 stdout 只写一个文档并确保退出前刷出，进度及诊断走 stderr。检查空结果、业务失败和重定向。
- CLI-10～12：空行不重放。只在解析阶段处理参数错误退出，区分编辑、确认和执行时的中断。关闭自动历史，无法控制时禁用历史。用临时 HOME、替身和伪终端验证取消清理、无敏感历史和无交互降级。

### W1.6 可选交互层

遵循[设计 §13.2.3](docs/design.md#1323-可选增强输入层)与 §17.6。TS 阶段基础层用 `node:readline`；增强层推迟到 T6 之后并另立 ADR，在此之前不得声称 W1.6 已迁移。

- 增强层仅在交互入口按需加载，核心、命令注册、报告或业务模块不得导入。输入阶段管理终端，提交后交给执行与输出，任务结束再恢复提示符。
- 候选、描述、互斥组、可重复选项与枚举均取自 `CommandSpec`。模糊匹配只用于展示。选择候选不得执行，提交后重新精确解析。覆盖 `--key=value`、空格、引号和中文输入。
- 禁止默认历史、原始命令持久化、系统命令提示和外部编辑器。仅允许成功的无参数 `/doctor`、`/modules`、`/status` 进入会话历史。搜索、确认和业务参数均不得入历史。
- `requiresYes` 操作由统一策略校验本次 `--yes`，工作台再用独立输入确认，默认取消。禁止用候选、历史或回车默认值代替确认。直接命令不追加问答。

## 验证命令

- Python 阶段：`uv sync --locked`、`uv run --no-sync pytest -q`、`uv run --no-sync ruff check src tests`（含 `tests/test_golden_corpus.py`；有意改变行为时重跑 `tests/golden/generate.py` 并审阅差异）；修改输入层须再执行 `uv sync --locked --extra workbench` 并重跑 pytest。
- TS 阶段：`bun install --frozen-lockfile`、`bun run typecheck`（`tsc --noEmit`）、`bun run lint`（Biome）、`bun test`，再跑黄金契约对拍；发布前 `bun build --compile` 并验证 `--help`、`doctor --json`、安装与回滚。
- 修改输入层须复核直接调用不加载编辑器，伪终端、降级、取消、JSON 和历史隔离均正常。
