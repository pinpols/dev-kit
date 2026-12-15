# Python → TypeScript 移植守则（历史记录）

参考实现已归档于分支 `legacy-py` 与标签 `py-v1.4-final`（`main` 分支已移除 Python）。TS 正式实现位于 `src/`，规则见 AGENTS.md 与设计 §17。

## 目标
行为等价，不是重写。同样输入得到同样的 JSON 字段、退出码、SQLite 内容（表、列、值格式）、缓存键、报告文件名与内容（规范化后）。冻结的黄金语料位于 `test/fixtures/golden/corpus.json`，回放：`GOLDEN_ALL=1 bun test test/golden.test.ts`。它是冻结自 Python V1.4 的行为契约基线，用于发现 CLI、schema 与解析器漂移，不再表示持续验证 Python 等价。生成器只保留在 `legacy-py` 分支的 `tests/golden/generate.py`；`main` 上只有确认是有意的行为变更时才更新语料，并在提交中写明原因。

## 命名与风格
- 文件名沿用 Python 的单词名，改后缀为 `.ts`，如 `modules/skills/models.py` → `modules/skills/models.ts`；多词用短横线。
- 函数、变量、参数用 camelCase；类型/类用 PascalCase。**序列化到 JSON/SQLite/CLI 输出的字段名保持 Python 原样（snake_case）**，不要改名。
- Python `dataclass` → TS `interface` + 工厂函数（需要默认值/校验时），或 `class`；`to_dict()` 必须输出与 Python 一致的键序（语料对比对象键是排序后的，但仍应保持）。
- Python `Enum(str)` → `as const` 对象 + 联合类型，值与 Python 的 `.value` 完全一致。
- 运行时第三方依赖为 0；只用 Bun / node 内置。不要引入 zod。解析外部 JSON 用手写类型守卫，失败行为与 Python 一致。

## 分层（由 test/boundary.test.ts 强制）
- `src/core/`、`src/modules/`、`src/adapters/`：禁止 `process.stdout/stdin/stderr`、`console.*`、导入 `cli/ ui/ workbench/ commands/`。需要进度/输出时通过参数回调或返回字符串。
- 只有 `src/core/runner.ts` 可以启动子进程（`run(argv, opts)`，参数数组，超时，AbortSignal，输出上限，进程组终止）。
- 只有 `src/cli/output.ts` 写 stdout/stderr。写 stdout 后不要 `process.exit()`；用 `process.exitCode`。
- 写用户资产只能经 `core/policy.ts`。

## 工具箱（已就绪，可直接用）
- `core/result.ts`：`result(data, display, code)`、`failure`、`UsageError`、`toJson`、`printable`。
- `core/db.ts`：`Database`（`open/all/get/run/exec/transaction/close`）、`openDatabase`、`snapshot`、`verifySchema`、`checksum`。`strict: true`：命名参数用 `{name: v}` 对应 SQL 里的 `:name`/`$name`；位置参数用数组。**bun:sqlite 每条语句自动提交**：Python 里依赖隐式事务+`commit()` 的地方必须显式 `db.transaction(() => {...})`。`row_factory=Row` 的 `row["x"]` → 对象 `row.x`；`row[0]` → 用 `SELECT ... AS` 别名。
- `core/config.ts`（`loadConfig`、`expandUser`、`agents`）、`core/time.ts`（`isoLocal/isoUtc/stampLocal`，与 Python `isoformat()` 格式一致）、`core/report.ts`（`md/cell/csvLine/escapeHtml/writeReport`）。
- `cli/spec.ts`：`CommandSpec` + `flag/str/int/append/modeOptions` 辅助。参数 dest 一律 camelCase（`--db-path` → `dbPath`，`--engine` → `engines`）。`handler(args, ctx)` 可 async，返回 `Result`。`ctx.progress(text)` 写 stderr，`ctx.signal` 是 AbortSignal。
- 注册：`src/commands/index.ts` 的 `buildRegistry`。模块名顺序即 `devctl modules` 输出顺序。

## 工作方式
1. 先读对应 Python 文件，**逐行**对照移植，保留所有校验、边界和错误分支；不要简化。
2. 每个移植文件配 `test/<名>.test.ts`（把 `tests/test_*.py` 里对应用例翻译过来，包括 fixture：`tests/fixtures/scans/*`）。
3. 检查：`bun x tsc --noEmit`、`bun x biome check <你的文件>`、`bun test <你的测试>`。只格式化/修复你自己的文件（`bun x biome check --write <文件>`），不要对全仓库 `--write`。
4. 不要 git commit（由协调者统一提交）。不要修改你职责范围之外的文件；确需修改共享文件（如 `src/commands/index.ts`）时只做最小增量并在回复里说明。
5. 不确定的行为差异，写进回复的“已知差异”，不要静默改变语义。
