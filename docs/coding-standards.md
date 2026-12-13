# DevKit 编码、架构边界与多语言规范（TypeScript + Bun）

本规范适用于 `main` 分支全部 TypeScript、Shell 与 SQL 代码。硬性规则由 `tsconfig.json`、`biome.json` 与 `test/boundary.test.ts` 自动强制，与 [AGENTS.md](../AGENTS.md)、[设计文档 §14 / §17](design.md) 保持一致。

---

## 1. 多语言边界（TS / Shell / SQL）

按职责划界，禁止在两种语言中重复实现同一业务规则。

| 语言 | 目录 | 允许职责 | 明确禁止 |
|---|---|---|---|
| **TypeScript** | `src/`、`test/` | 唯一业务逻辑载体：参数解析、配置合并、外部命令编排与超时控制、输出解析、风险判定、缓存、报告生成、用户资产写操作与回滚 | 绕过 `core/runner.ts` 启动子进程；绕过 `core/policy.ts` 修改用户资产；引入运行时第三方依赖 |
| **Shell** | `scripts/*.sh` | 环境前提检查、触发编译、幂等安装/卸载/备份恢复、纯参数透传（`exec ... "$@"`） | `eval`、字符串拼接命令、heredoc 内嵌业务逻辑、解析业务输出做安全判定、绕过 `--yes` 确认 |
| **SQL** | `src/migrations/*.sql`、`src/core/db.ts` | 声明式建表/索引迁移、参数化查询、显式事务 | ORM、字符串拼接构造 SQL、修改已发布迁移文件（只追加新版本号并校验 SHA-256）、隐式跨语句事务 |

补充约束：
- Shell 脚本必须显式声明解释器（`#!/bin/sh` 或 `#!/bin/bash`），所有路径变量加双引号，通过 `bash -n` 语法检查。
- `bun:sqlite` 每条语句自动提交；多步写操作必须包裹在 `db.transaction(() => { ... })` 中。
- SQL 迁移文件通过 `import ... with { type: "text" }` 嵌入编译后的单文件，严禁运行时从磁盘按相对路径寻找 `.sql`。

---

## 2. 模块与分层边界

依赖单向向下流动，禁止反向或跨层穿透：

```text
src/main.ts
  ├── src/cli/          (CommandSpec、解析、帮助、补全、分发、stdout/stderr 输出)
  ├── src/workbench/    (readline 会话、导航、静态候选、独立确认提示)
  └── src/commands/     (按模块注册 CommandSpec，薄胶水：组装参数 → 调 modules → 返回 Result)
        ├── src/modules/<name>/   (纯业务逻辑、判定、编排、报告)
        ├── src/adapters/         (外部工具与 Agent 适配)
        ├── src/core/             (config, db, storage, runner, policy, result, report, time)
        └── src/ui/               (纯格式化：ANSI 样式、表格、进度条、宽度计算)
```

各层硬性边界（由 `test/boundary.test.ts` 强制）：

1. **`src/core/`、`src/modules/`、`src/adapters/`**：
   - 禁止直接访问 `process.stdout`、`process.stdin`、`process.stderr`（除只读 `.isTTY` 判断外）与 `console.*`。
   - 禁止导入 `cli/`、`ui/`、`workbench/`、`commands/`。
   - 需要进度上报时接收回调参数（如 `progress?: (event, payload) => void`）；需要返回输出时返回结构化数据或纯字符串。
2. **`src/core/runner.ts`**：
   - 唯一允许调用 `Bun.spawn` / `child_process` 的源码文件。
   - 必须传参数数组、禁止 `shell: true`、统一超时、`AbortSignal`、输出字节上限与独立进程组终止（防止子进程残留）。
3. **`src/core/policy.ts`**：
   - 唯一修改用户资产的统一授权闸门（`requiresYes` + 工作台独立 `yes` 确认）。
4. **`src/cli/output.ts`**：
   - 唯一写 stdout/stderr 的出口。写 stdout 后不得直接 `process.exit()`（会导致管道截断，见设计 §17.12 S2），须使用 `process.exitCode` 并妥善处理 `EPIPE`。
5. **`src/core/db.ts`**：
   - 唯一直接导入 `bun:sqlite` 的源码文件；数据库延迟打开，`--help` / `--version` 等命令不触碰 SQLite。
6. **跨模块隔离**：
   - `src/modules/<A>/` 不得直接读写另一个模块的内部缓存或私表；共享逻辑下沉至 `src/core/`。

---

## 3. 设计模式取舍

### 倡导的模式

- **声明式单一真源与 Fail-Closed 授权（CommandSpec）**：命令路径、选项、互斥组、枚举、帮助、补全和参数校验统一源自 `CommandSpec`，禁止维护第二份参数表。所有变更用户资产的命令必须同时显式声明 `mutates: true`、`requiresYes: true` 与 `--yes` 选项（由 `test/boundary.test.ts` 强制，防漏配）。
- **零加载快路径与按需导入**：`src/main.ts` 对 `--version` 走零业务模块加载快路径（仅依赖 `src/version.ts` 与 `src/cli/output.ts`），交互工作台与重型子模块通过动态 `import()` 按需加载。
- **禁止模块顶层环境读取**：`src/core/`、`src/modules/`、`src/adapters/` 禁止在模块顶层读取 `process.env` 或调用 `homedir()`（由 `test/boundary.test.ts` 强制），统一在函数调用期延迟读取以保证测试隔离。
- **结构化结果模型（Result Value Object）**：命令处理函数统一返回 `Result`（`data`、`display`、`exitCode`），由输出层决定渲染为文本或单个 JSON 文档，业务层不关心输出介质。
- **函数式显式依赖注入（参数注入）**：业务函数通过 `options` 接收 `home`、`db`、`signal`、`progress` 等依赖，天然可测（临时目录 + 替身命令），无需引入 DI 容器。
- **手写类型守卫与契约解析**：外部工具 JSON（Cisco / NVIDIA）与用户 TOML 配置使用显式类型守卫解析，未知契约降级为 `SCHEMA_MISMATCH`，不猜测、不引入运行时校验框架。
- **保守状态机与显式四轴分离**：执行状态、审计完整性、风险级别、人工判定分离建模；`UNKNOWN` / `TIMEOUT` / `MISSING_ENGINE` 绝不折叠为安全。
- **写操作三段式（Pre-check → Backup → Atomic Mutate & Rollback）**：写用户资产前先只读预演，执行前复验哈希/签名，同文件系统原子备份，失败自动回滚。

### 明确禁止的模式

- 依赖注入容器、全局事件总线、动态插件扫描与加载。
- ORM / ActiveRecord / 通用仓储抽象层。
- 隐藏在模块顶层的可变全局单例状态（如在 import 阶段缓存 `homedir()` 或打开数据库连接）。
- 多层类继承树（优先组合、纯函数与窄接口）。
- 宽泛 `catch {}` 吞掉业务或安全错误后返回成功/空结果。

---

## 4. TypeScript 编码与类型规范

- **编译与检查门禁**：启用 `strict`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax`；类型导入必须使用 `import type`；通过 `bun run typecheck` 与 `bun run lint`（Biome 0 错误 0 警告）。
- **依赖边界**：核心层、命令层、业务模块与适配器保持 0 第三方依赖；仅 `src/workbench/ink-workbench.tsx` 按需加载 `ink` + `react`（非全屏 inline 模式，直接命令不加载，`DEVKIT_BASIC=1` 自动退回零依赖 `node:readline`）。只使用 Bun 与 Node 内置模块（显式 `node:*` / `bun:*` 前缀）。
- **命名约定**：
  - 文件名：单词小写或 `kebab-case`（如 `skills-terminal.ts`）。
  - 函数、变量、参数、CLI `dest`：`camelCase`。
  - 类型、接口、类：`PascalCase`。
  - 模块级不可变常量：`UPPER_SNAKE_CASE`。
  - **对外契约例外**：JSON 输出字段与 SQLite 列名保持 `snake_case`（如 `schema_version`、`backup_dir`、`content_hash`），不得随意改名破坏黄金契约。
- **错误与退出码语义**：
  - `0`：正常完成且无策略风险；
  - `1`：发现策略风险或诊断 `WARN`；
  - `2`：参数、配置或授权错误（抛出 `UsageError`）；
  - `3`：审计不完整、外部工具执行失败或 `ERROR`；
  - `130`：用户中断（`SIGINT`）。
- **安全与敏感信息**：
  - 外部子进程经 `src/core/runner.ts` 默认调用 `src/core/env.ts`（`sanitizeEnv`）剥离敏感凭据变量及 `LD_PRELOAD` / `DYLD_INSERT_LIBRARIES` / `NODE_OPTIONS` / `BUN_OPTIONS` 注入变量；
  - 文本日志与报错需脱敏时统一走 `src/core/redact.ts`（`redactSecrets`），动态正则必须先过 `isSafeRegex` 防 ReDoS；
  - 文件系统报错统一走 `src/core/fs-errors.ts`（`formatFsError`）；HTML 必须转义不可信文本，CSV 必须防公式注入；
  - 优雅退出清理统一向 `src/core/cleanup.ts`（`registerCleanup`）注册，Bun 超时信号使用 `src/core/abort.ts`（`timer.unref()`）。

---

## 5. 注释规范

注释用于记录**代码本身无法直接表达的契约、边界和原因**，保持克制与高信噪比。

1. **文件头注释（JSDoc）**：
   - 每个核心模块、业务模块与命令文件顶部写 2–5 行 `/** ... */`，说明模块职责、关键不变量（如“默认只读”“显式事务”“唯一子进程入口”）或对应设计章节。
2. **导出符号注释**：
   - 对非自明的导出函数/接口写简短 JSDoc，重点说明**副作用、退出码、并发/锁前提、跨平台差异或安全边界**。
   - 禁止无信息量注释（如在 `function close()` 上写 `// closes the database`）。
3. **行内注释（只写 Why，不写 What）**：
   - 用来解释反直觉但关键的工程决策，例如：
     - 为什么忽略 macOS `com.apple.provenance` 而不忽略其他 `xattr`；
     - 为什么写 stdout 后不能立刻 `process.exit()`；
     - 为什么 `renameSync` 前必须二次复验树签名。
4. **禁止项**：
   - 禁止保留大段注释掉的旧代码（历史代码在 Git 中）。
   - 禁止遗留无上下文的 `TODO` / `FIXME` 占位。
   - 禁止在注释中写入真实个人路径、令牌或敏感样本。

---

## 6. 终端 UI 与 macOS 工程防坑规则

1. **交互布局交由 Ink Yoga 管理**：禁止在 Ink 组件内手动输出 `\x1b[2J` 清屏或给 `resize` 加 `setTimeout` 防抖；外层 `<Box>` 使用 `width="100%"`，同一行混排文本必须嵌套在**同一个 `<Text wrap="truncate-end">`** 内，防止窄屏拆行。
2. **默认按窄屏设计，少画四周边框**：优先使用无外框布局 + 单行水平细线（`divider`），长路径使用 `tildePath` 与 `fitVisible` 截断，保证窄终端不折乱。
3. **图标统一为严格 1 格几何符号**：禁止混用带 `\uFE0F` 变体选择符的 Emoji 或宽字符导致列宽漂移；统一使用 `src/ui/theme.ts` 的 `COMMAND_ICONS_META`（`●` / `◆` / `■` / `▲`）。
4. **流式长任务走 `suspendTerminal()`**：工作台执行真实命令时交还原生 stdout/stderr 与 `SIGINT`，结束后无缝恢复提示符。
5. **统一语义色板（`COLORS` in `src/ui/theme.ts`）**：
   - 遵循“正常降噪、异常分级突出”原则，所有模块与工作台统一使用 `theme.ts` Token：
     - `critical`（加粗 `#F43F5E`）> `high`（`#FB923C`）> `medium` / `warn`（`#FBBF24`）> `low`（`#93C5FD`）四级风险阶梯；
     - 正常基线（`COMPLETE`、`INFO`、`—`、`0`）使用 `muted`（`#64748B`）退居背景，`ok`（`#34D399`）仅用于 `✓ NONE` / `✓ OK` / `✓ 完成`；
     - 临时反馈（错误、提示、`/open`、`/tasks cancel`）统一走工作台底部 Toast 区，不污染滚动历史。
6. **公共 UI 与跨平台接口复用**：
   - CLI 报告选项统一复用 `src/cli/spec.ts` 的 `reportOptions()` 与 `src/core/report.ts` 的 `resolveReportFormats()`（默认不写文件，按需 `--report` / `--report-format md|html|csv`）；
   - 任务结果块（`●` + `⎿` + >16 行智能折叠）与报告路径提取统一复用 `src/ui/task-block.ts`；
   - 写操作授权统一走 `src/core/policy.ts`（`authorize` + `assertSafeWritePath`）与 `src/workbench/confirm.ts`（`askYesConfirmation`）：所有 `mutates: true` 命令必须声明 `requiresYes: true`、`--yes` 选项与 `describeMutation`（产出风险等级、目标路径、备份路径与回滚说明），由 `test/policy.test.ts` 自动强检；写目标自动拦截系统目录、`$HOME`、凭据目录（`~/.ssh` / `~/.aws` / `~/.gnupg` / `~/.kube` / Keychains）及符号链接越界；
   - 跨平台差异统一收敛到 `src/core/platform.ts`；
   - 工作台伴侣小猫（`src/workbench/cat-mascot.tsx`）采用 7 态固定优先级状态机：`working` > `happy/warn/error`（3.5s，新按键立即打断）> `typing` > `idle`（活跃 <8s）> `resting`（无操作 ≥8s 自动入睡），全帧严格限制在 `CAT_STAGE_WIDTH`（20 列）内。
7. **macOS 专属安全细节**：
   - 安装/覆盖 Mach-O 可执行文件必须采用“同目录临时文件 + `mv -f`”换新 inode（`scripts/install.sh`），避免 Apple Silicon AMFI 触发 `SIGKILL 137`。
   - 扩展属性（`xattr`）校验忽略系统自动附加的 `com.apple.provenance`，但严格拦截 `com.apple.quarantine` 等真实属性。
