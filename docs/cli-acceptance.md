# DevKit CLI 本机验收与回滚

> 2026-12-14 在 `debba19` 上新增六项异常场景复现，涵盖凭据预览、入口恢复、备份目录、相对软链、中断与空扫描。修复与本地复核结果见[整改计划 §5](remediation.md#5-2026-12-14-本地实施与验收记录)。旧版验收记录保留。

2026-12-13 · macOS Apple Silicon · 变更基于 1fad6b3，范围为本地工作区。这里只记录已验证的路径，不代表发布或各阶段全部功能验收。

## 阶段证据

| 阶段 | 本次验证 | 限制与回滚 |
|---|---|---|
| W0 | Python 3.12.13、3.14.5 各运行 pytest 105 项。Ruff、actionlint、安装脚本语法、uv 锁文件检查通过。临时虚拟环境安装 wheel、执行 doctor 与盘点、卸载后入口消失。事务、跨进程锁竞争、进程退出、迁移失败、校验和、快照及新文件恢复见 test_storage.py | 未运行远端 Actions。回退本次代码或卸载独立环境中的 devkit-local。数据库禁止原地降级，保留原库与快照，按下方步骤核对 |
| W1 | 本机旧脚本副本与新版对同一临时 HOME 的 3 个目录均识别出 2 份唯一内容。真实双引擎结果见下表。对独立样本执行 CLI plan、apply、restore，恢复后文件字节哈希一致。测试包括备份失败与篡改目标拒绝 | 旧版 check/apply/doctor 仍由原 skillsctl 提供。没有替换用户入口，没有全量扫描、真实资产隔离、真实报告视觉或容量验收。回退前先恢复已隔离资产 |
| W1.5 | 29 个叶子命令帮助，命令分发、工作台和非交互测试。3.14 环境启动 --help 20 次中位数约 60 ms | 伪终端覆盖常见模式，未遍历真实终端、输入法与窄屏组合。回退后使用直接命令，无参数回到旧版退出码 2 |
| W2 | PATH 测试含软链接别名、shim 和重复可执行目标 | 只报来源线索，未验证包管理器完整清单或执行升级 |
| W3 | 临时 Git 仓库与本项目本地引用，临时目录权限检查，未输出文件内容 | 不拉取远端，不判断未提交变更，不代表完整安全审计 |
| W4 | 合成 JAR 目录、磁盘信息、代理变量值不回显 | 未执行 JAR 或发起网络请求 |
| W5 | PostgreSQL 客户端路径、DevKit SQLite 快照校验、构建清单与报告输出 | 未连接 PostgreSQL 或演练其恢复。W2 至 W5 只读入口可通过回退对应注册和 inspect.py 撤销，已生成报告按原路径保留 |

## W1 双引擎小样本

临时 HOME 下建立三个纯文本 Skill，其中两个完全相同。使用 Cisco 2.3.3 行为分析和 NVIDIA 2.13.9 无 LLM 模式。每种配置一次，两个内容单元共四个引擎任务。所有运行都是 2 项完整，2 项 LOW，退出码 1。仅验证汇总一致和缓存复用，不代表用户资产风险或实际吞吐上限。

| 参数 | 墙钟秒 | CPU 秒（用户态加内核态） | 系统返回的 ru_maxrss 字节 | 缓存命中 |
|---|---:|---:|---:|---:|
| --jobs 1 --no-cache | 12.59 | 11.80 | 171016192 | 0 |
| --jobs 4 --no-cache | 5.32 | 12.44 | 172064768 | 0 |
| --jobs 8 --no-cache | 5.52 | 13.08 | 162168832 | 0 |
| --refresh | 6.45 | 14.10 | 174473216 | 0 |
| --incremental | 0.47 | 0.46 | 59375616 | 4 |

使用 perf_counter 和 macOS wait4，ru_maxrss 不代表并发进程的合计峰值。没有独立测量 SQLite 写入成本。修复前刷新后 0/4 命中，旧证据文件与新哈希不匹配。现在原子替换缓存证据，测试还覆盖移动原报告后仍能复用独立缓存。

## 复测入口

- CLI-01～06、09～12 见 [test_workbench.py](../tests/test_workbench.py) 与 [test_modules.py](../tests/test_modules.py)。覆盖伪终端、CI、管道、重定向、TERM=dumb、静态候选、解析失败后继续、空行、历史允许列表、任务组取消和退出码。历史通过替身验证，未声称所有终端的实际 Tab 和方向键行为一致。
- CLI-07～08 另见 [test_skills_cli.py](../tests/test_skills_cli.py)、[test_skills_isolation.py](../tests/test_skills_isolation.py) 和 [test_storage.py](../tests/test_storage.py)。隔离执行与恢复须本次显式 --yes。W1.6 工作台增加独立确认，直接调用保持原契约。未覆盖断电时跨文件系统与数据库的原子性。
- 运行 `uv sync --locked`、`uv run pytest -q`、`uv run ruff check src tests`。CI 另配 Linux 和 macOS 的 3.11、3.14 矩阵，见 [ci.yml](../.github/workflows/ci.yml)。

## 恢复步骤

1. 有隔离资产时先用 `devctl skills isolate list` 核对状态、清单及目标。确认原路径空闲，再用 `devctl skills isolate restore --id ID --yes`。自定义数据库须沿用相同 --db-path。中断或不一致时保留 payload、backup 和 manifest，核对后再处理。
2. 回滚数据库时先停止写入。用 `devctl backup verify SNAPSHOT` 检查备份，再用 `devctl storage restore --from SNAPSHOT --db-path NEW --yes` 写到新路径。用 `devctl storage check --db-path NEW` 检查，确认版本兼容后才切换 db_path。禁止覆盖已有文件或只复制 WAL 主库。
3. 使用独立环境的旧代码和相应数据库。保留现有 ~/bin、用户配置、旧报告和快照。不要用全仓库强制重置覆盖其他工作。

## W1.6 可选编辑器复验

2026-12-13 在同一台 macOS 主机分别建立基础与增强虚拟环境。对应 CLI-01～12，测试见 [test_workbench_enhanced.py](../tests/test_workbench_enhanced.py) 和 [test_workbench.py](../tests/test_workbench.py)。前文的 105 项为 W1.5 阶段记录。

| 环境 | 结果 |
|---|---|
| Python 3.14.5 基础安装 | 109 通过，9 项仅适用增强输入的测试跳过，无 prompt_toolkit |
| Python 3.14.5 和 3.12.13 增强安装 | 各 118 通过。锁文件使用 prompt-toolkit 3.0.53、wcwidth 0.9.6 |
| 分发与回退 | 独立 wheel 基础安装无编辑器，安装 workbench extra 后可导入，再同步至基础依赖后编辑器移除 |
| 入口与性能 | 直接命令未加载编辑器。分开测量 --help 各 20 次，基础和增强环境中位数约 79 ms 和 55 ms。结果仅说明本机均低于 200 ms，不推断增强版提速 |
| 终端 | 60、120 列增强伪终端输入 /skls、Tab 选择、两次回车进入 Skills、退出。80 列强制基础模式可进入与退出。管道输入验证搜索、换行、自动历史拦截、取消和确认 |

未在所有终端、输入法和平台验证颜色与按键差异。未运行远端 CI，未引入后台队列。用 `DEVKIT_BASIC=1 uv run --no-sync devctl` 临时回退输入。项目专用虚拟环境可先用 `uv sync --locked --dry-run` 核对，再用 `uv sync --locked` 恢复基础依赖。同步会清理环境中未声明的包，不操作用户资产。代码回退须一并还原本阶段的依赖声明、锁文件、命令与工作台代码，复跑 W1.5 测试。

## TypeScript + Bun 迁移（T3–T6）

2026-12-13 · macOS arm64 · Bun 1.4.5（`~/.local/bin/bun`）· 基线 `py-v1.4-final`（`0cc6afb`）。以下记录 T3–T6 验证结果；本机入口切换与 `legacy-py/` 归档见文末小节。

### 门禁与测试

| 项目 | 命令 | 结果 |
|---|---|---|
| 依赖冻结 | `bun install --frozen-lockfile` | 37 包，无变更 |
| 类型 | `bun run typecheck`（`tsc --noEmit`） | 通过 |
| Lint | `bun run lint`（Biome） | 71 文件，0 错误 0 警告 |
| TS 测试 | `bun test` | 178 通过 / 0 失败，929 断言，18 文件 |
| Python 参照 | `uv run --no-sync pytest -q` | 119 通过 |
| Python Lint | `uv run --no-sync ruff check src tests` | 通过 |
| 黄金语料 | `GOLDEN_ALL=1 bun test test/golden.test.ts` | 通过（29 用例，路径/时间戳/随机后缀规范化后逐字节一致；冻结自 Python V1.4 的行为基线） |
| 编译 | `bun run build` | 单文件 89,325,186 字节；`--version` 中位数 22.7 ms（20 次） |

分文件用例数：boundary 5、checks 7、golden-schema 2、golden 1、skills-audit 10、skills-cache 10、skills-cli 8、skills-db-interop 3、skills-engines 16、skills-inventory 10、skills-isolation 13、skills-models 16、skills-parsers-golden 8、skills-parsers 22、skills-report 6、skills-review 10、skills-terminal 10、workbench 21。

### T3 工作台（基础层）

`test/workbench.test.ts` 21 项覆盖伪终端导航、静态候选、`shlex`、空行不重放、解析失败后继续、历史仅允许 `doctor/modules/status`、`/back` 与模块提示符、`SIGINT`/EOF 分阶段中断、非交互与 `CI` 降级。2026-12-14 后交互入口默认使用非全屏 inline React + Ink 工作台，`DEVKIT_BASIC=1` 回退 `node:readline` 基础层；任务订阅已抽出 `src/workbench/use-task-feed.ts`。W1.6 的会话内 Ctrl+R 搜索仍未评估。

### T4 Skills 模块

按 `models → parsers → runner/engines → inventory → cache → source → impact → audit → review → isolation → terminal` 顺序落地。解析器先用 `tests/fixtures/scans` 的 8 个真实样本对齐（`skills-parsers`、`skills-parsers-golden`），缓存失效矩阵、Python 库互开、隔离 plan/apply/restore 与 CLI 确认分别由 `skills-cache`、`skills-db-interop`、`skills-isolation`、`skills-cli` 覆盖。

双引擎真实 smoke：临时 HOME 下对真实 `agent-browser` Skill 运行 `skills scan --limit 1`，Cisco 2.3.3 + NVIDIA 2.13.9 均返回 `NONE/OK`、1/1 完整，报告写入临时目录。Python↔TS 对照：同一夹具（`--inventory-only`，排除引擎与时间差异）经 HTML 元素之外的 JSON 归一化后逐字段一致，唯一差异是两侧临时 HOME 路径与时间戳/运行 ID。

### T5 报告

`summary.md`、`index.html`、`results.csv`、`findings.csv`、`coverage.csv`、`impact.csv`、`reviews.csv`、`suppressed.csv`、`evidence.csv` 九份产物在 full 与 inventory 两种模式下与 Python 逐字节一致（`skills-report` 的跨语言对照）。HTML 使用原生内联 CSS/JS，无 CDN/外部字体；`<script>` 注入被转义，INFO 与风险分栏，仅盘点模式输出 `UNSCANNED` 且不产生风险结论。

### T6 其余模块与打包

十个只读模块（backup/postgres/project/java/mac/network/git/security/agent/package）由 `src/commands/checks.ts` 注册，`test/checks.test.ts` 覆盖路径别名、shim、重复目标与 JSON 结构；`devctl modules` 列出 11 个模块。`dist/devctl --help`、`--version`、`doctor --json`（9 项检查、stdout 仅一个 JSON 文档、无 stderr、临时 HOME 无写入）均通过。

安装/卸载/回滚演练（`scripts/install.sh`、`scripts/uninstall.sh`，临时 prefix）：

| 场景 | 结果 |
|---|---|
| 全新安装 | 写入 `devctl` 与 `.devkit-manifest`，入口 `--version` 正常 |
| 幂等重装 | 校验和一致时不动文件 |
| 卸载 dry-run / 实际卸载 | 仅删除清单内且哈希一致的文件与清单 |
| 同名第三方命令 | 默认拒绝并保留原文件；`--force` 先备份 `devctl.bak.<时间>` 再安装 |
| 回滚 | `uninstall.sh --restore` 从最近备份恢复原入口 |

CI（[ci.yml](../.github/workflows/ci.yml)）为 TS 单一矩阵（ubuntu/macos：frozen install、typecheck、lint、bun test、build、二进制验证、安装/恢复/冲突演练）；Python 任务与 `uv sync` 已在归档时移除。

### 已知限制与回滚

- 非全屏 inline Ink 工作台已提供；全屏 TUI、联网、遥测均未引入。核心、命令、报告与适配器运行时依赖保持 0，`ink` + `react` 仅在交互入口按需加载。
- 远端 GitHub Actions 已通过 `main` 提交 `10adbb9` 的 6 个任务：Python（ubuntu/macos × 3.11/3.14，ruff、pytest、增强工作台、wheel 安装回滚）与 TS（ubuntu/macos，frozen install、typecheck、lint、bun test、build、二进制验证、安装回滚演练）。CI 中的 Python 只跳过 `test_corpus_is_current`：该语料绑定生成环境（argparse 换行、JSONDecodeError 文案、磁盘 WARN 状态），跨语言一致性由 TS 黄金回放保障。`py-v1.4-final` 标签当时的旧工作流运行失败属于历史记录，不改动标签。
- 未做真实用户资产的全量扫描、报表视觉走查或断电级隔离原子性验收；不将未测项标为通过。
- 回滚：未切换入口时丢弃本地提交即可，用户环境不受影响；`py-v1.4-final` tag 与 `src/devkit` 保证 Python 版可重新安装。切换后（需用户确认）用 `git checkout py-v1.4-final` 与旧 wrapper 备份恢复；不删除任何 Python 文件，`legacy-py/` 归档须另行批准。

### T6 本机入口切换（2026-12-13，经用户确认）

| 项目 | 结果 |
|---|---|
| 安装 | `scripts/install.sh --build` → `~/.local/bin/devctl`，SHA-256 `08e75963aa5eae2882add1e9eb7ab244317ceca4ff64bd94e1f86a265555463c` |
| PATH | `~/.local/bin` 位于 PATH 首位；`which -a devctl` 仅解析到该项目入口 |
| 冒烟 | `devctl --version` = `0.1.0`；`devctl modules` 列出 11 个模块；`doctor --json` 9 项检查；临时 HOME 内 `skills scan --inventory-only` 退出 0 并生成报告 |
| 旧入口 | `~/bin/skillsctl` 未修改，SHA-256 仍为 `69c249380fb17d63abb4b05f9b2538b60b4210ce288707cf75c7e40d0e28ca65` |
| Python 归档与移除 | 经用户确认，已备份至本地 `~/Downloads/devkit-python-backup-20261213.tar.gz`（SHA-256 `2c57b45dacba8d7e7cae401f769f9d58a8cbd30324eaf998f157438f763b8fe4`）并保留于分支 `legacy-py` 及标签 `py-v1.4-final`；`main` 分支已彻底移除 Python 代码、依赖配置与 CI Python 任务，仅保留纯 TS + Bun 实现与静态黄金语料/扫描夹具（`test/fixtures/`） |

### T6 收尾与归档复验（2026-12-13，经用户确认）

- 归档与清理：本地备份 Python 至 `~/Downloads/devkit-python-backup-20261213.tar.gz`（SHA-256 `2c57b45dacba8d7e7cae401f769f9d58a8cbd30324eaf998f157438f763b8fe4`），同时在分支 `legacy-py` 与标签 `py-v1.4-final` 保留完整 Python 历史；`main` 分支彻底移除 Python 源码、测试、`pyproject.toml`、`uv.lock` 与 CI Python 任务，将 `001_initial.sql`、`002_security_audit.sql` 提升至 `src/migrations/`，将静态扫描样本与黄金语料迁至 `test/fixtures/`，并同步收口文档。
- TS 门禁：`bun install --frozen-lockfile`、`bun run typecheck`、`bun run lint`（69 文件 0 错误）、`bun test`（173 通过 / 0 失败，844 断言，17 文件）、`GOLDEN_ALL=1 bun test test/golden.test.ts`（通过）。
- 编译与本机入口：`scripts/install.sh --build` 产物哈希与切换前一致（`08e75963aa5eae2882add1e9eb7ab244317ceca4ff64bd94e1f86a265555463c`），`devctl --version`、`devctl modules`、`devctl doctor --json` 通过，`~/bin/skillsctl` 哈希未变。
- 里程碑标签：`ts-v2.0-cutover`（与 `py-v1.4-final` 对应）。

回滚：`scripts/uninstall.sh --restore` 恢复备份入口；需要回到 Python 时 `git checkout py-v1.4-final` 后按旧流程安装。卸载只删除 manifest 中哈希一致的文件，不触碰 `~/bin/skillsctl`、Skills 或用户数据。

### 2026-12-14 整改本地复核（工作区，未提交）

在 macOS arm64 / Bun 1.4.5 上，使用临时 HOME、临时安装前缀和合成数据复核：

| 项目 | 结果 |
|---|---|
| 门禁 | `bun install --frozen-lockfile`、`bun run typecheck`、`bun run lint`（123 文件，0 错误 0 警告）通过 |
| 回归 | `bun test`：255 通过 / 0 失败，28,829 次断言，35 文件；`GOLDEN_ALL=1 bun test test/golden.test.ts`：1 通过，70 次断言 |
| 编译 | `bun run build`：90,002,178 字节，SHA-256 `4a62b4ef1772882b5d1d253a268e1d705aa49dc03275185984331ea45611629c` |
| 产物冒烟 | `--help` 首行正常，`--help \| head -n 1` 管道不截断；临时 HOME 下 `doctor --json` stdout 单个 JSON、stderr 为空 |
| 安装/恢复 | 新产物安装哈希一致、重复安装幂等、正常 `--restore` 恢复原入口；清单不匹配与缺失清单均退出 3，目标/清单/备份哈希不变；全部 `scripts/*.sh` 通过 `bash -n` |
| 性能 | 见[整改计划 §5.6](remediation.md#56-阶段六性能观测)：85 Skills 扫描冷/暖中位数 27,479.2 / 23,554.0 ms，暖缓存命中 10，峰值 RSS 37.7 MiB |

未运行远端 CI、Linux/Windows 实机、真实用户资产全量扫描或断电级隔离验收；这些项目不记为通过。

### 2026-12-16 本机验收收口、Windows 缺口推进与新增只读命令

在 macOS arm64 / Bun 1.4.5 上复核：

| 项目 | 结果 |
|---|---|
| 门禁 | `bun install --frozen-lockfile`、`bun run typecheck`、`bun run lint`（151 文件，0 错误 0 警告）通过 |
| 回归 | `bun test`：285 通过 / 1 跳过 / 0 失败，28,991 次断言，41 文件；`GOLDEN_ALL=1 bun test test/golden.test.ts` 与 `bun run golden:check` 通过 |
| 覆盖率 | `bun run test:coverage` 通过：policy 89.13%、isolation 90.36%、unify 79.31%、全仓 80.42% |
| 性能 | `bun run bench:ci` 通过：85 Skills 盘点冷 37.0 ms / 暖 24.8 ms、凭据扫描 3.3 ms、峰值 RSS 26.0 MiB、一致性 OK |
| 真实副本演练 | `bun run rehearse:assets --limit 10 --json` 通过（`ok: true`，隔离 plan/apply/restore 哈希一致且原目录未写入） |
| 中断回归 | `test/interrupt.test.ts` 新增 `skills review set` 中断用例（退出 130 且零写入） |
| 新增只读命令 | 新增 `backup list`、`git conflicts`、`mac startup`、`network dns`（均离线只读，`test/new-checks.test.ts` 5 项通过） |
| Windows 缺口推进 | 新增 `scripts/install.ps1` / `scripts/uninstall.ps1` 并纳入 `ci.yml` Windows 演练；3 项引擎 `probe` 用例改为 `.cmd` 跨平台（Windows 跳过项预计由 23 降至 20）；`scripts/golden-cases.ts` 补齐 Windows 路径/CRLF 归一化 |
| 本机入口刷新 | `scripts/install.sh --build` 同步至 `~/.local/bin/devctl`，SHA-256 `f78f2788b1f0835fa732b5fd5d80b3f35a9e45052d82b77077fce6710f644728`；`--version`、`modules`、`doctor --json`、`network dns --json`、`git conflicts --root . --json` 冒烟通过 |

2026-12-16 远端 CI [run 49808105046](https://github.com/pinpols/devkit/actions/runs/49808105046)（提交 `58b9299`）已在 `ubuntu-latest` 与 `windows-latest` 通过（含 PowerShell 安装/恢复/P0-02 冲突保护演练、`.cmd` 探针与黄金语料，`macos-latest` 同期于 `d8632da` 通过）。仍保留的边界：Windows ConPTY 伪终端交互实测、商业代码签名/公证、真实报告视觉走查与断电级隔离原子性验收。
