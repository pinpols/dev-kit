# DevKit 命令与工作台

> 使用 `security secrets`、`skills unify apply` 或恢复入口前，请先查看[安全与可靠性整改计划](remediation.md)。

通过 `scripts/install.sh --build` 安装后直接使用 `devctl`（仓库内开发可用 `bun run dev -- ...`）。安装只注册 `devctl` 一个可执行文件，原来的 `skillsctl` 保持独立。

## 交互工作台

无参数且 stdin、stdout 都连接终端、CI 环境变量为空时进入会话。其他无参数调用向 stderr 写用法并返回 2。显式子命令执行一次就退出。

```text
devkit ❯ /skills
devkit / skills ❯ /scan --inventory-only --no-db
devkit / skills ❯ /reports
devkit / skills ❯ /back
devkit ❯ /status
devkit ❯ /exit
```

根层也可用 `/skills scan --inventory-only --no-db`。盘点仍会生成报告。用 `/help` 查看本层帮助，Tab 补全命令、选项及静态枚举。只记住无参数的 `/doctor`、`/modules`、`/status`，仅在本次会话内用上下键调取。`TERM=dumb` 或无法安全控制历史时退回逐行输入。空行不重放，Ctrl-C 取消，空闲 Ctrl-D 退出。不会把输入当作 Shell。

### 交互快捷键与工作台能力（Ink 增强层）

交互终端进入 `devctl` 后默认启用非全屏 React + Ink 工作台（设置 `DEVKIT_BASIC=1` 可退回基础逐行输入；macOS 窄终端自动拉宽至 112 列，可用 `DEVKIT_COLS` 指定或 `DEVKIT_NO_RESIZE=1` 关闭）：

| 操作 / 命令 | 效果 |
|---|---|
| 直接输入命令（如 `disk`、`mcp`、`unify`）或 `/` | 扁平化实时候选（前缀/词段/缩写/中文描述 + 7 天使用频次排序），支持无斜杠直输 |
| `Tab` / `Enter` | 选中高亮候选填入输入框（半截前缀按 `Enter` 自动采纳首项，不直接执行写操作）；完整命令按 `Enter` 立即执行 |
| `←` / `→`（空行） | 居中 3 项环形快捷命令轮播（`│ … prev [ curr ] next … │`），`Enter`/`Tab` 填入 |
| `↑` / `↓`（空行） | 翻看跨会话命令历史（顶部显示 `── History X/Y ───`），仅存规范化只读命令名，绝不存参数或密钥 |
| `Ctrl+R` | 会话内反向搜索允许的只读历史；再次 `Ctrl+R` 切下一个匹配，`Enter`/`Tab` 填入输入框（不直接执行），`Esc` 取消并恢复原草稿 |
| `Ctrl+O` / `tasks show [id]` | 展开被自动折叠的长输出（> 16 行默认折叠防刷屏） |
| `tasks` / `tasks cancel [id]` | 查看或取消后台非阻塞运行中的任务 |
| `open` / `open ` | 打开最新生成的报告；输入 `open `（空格）或 `open <编号>` 弹出多任务报告上下选择器 |
| `cd <目录>` / `pwd` | 切换工作台当前目录（支持 `~` 与 `cd -`）；切换后 `--report` 默认保存到新目录 |
| `cat` / `cat hat` / `pet` | 切换 4 套小猫皮肤（`chibi`/`drape`/`sit`/`classic` 或 `1-4`/`random`）、帽子（`crown`/`tophat`/`halo`/`wizard`/`beanie`/`propeller`/`none`）、开关（`on`/`off`）与 5 帧飘心互动 |
| `Esc` | 多级动作：收起下拉 → 清空输入/快捷项 → 取消运行中任务 → 空闲双击退出 |

伴侣小猫支持在 `~/.config/devkit/config.toml` 中持久化配置（也可被环境变量 `DEVKIT_CAT` / `DEVKIT_CAT_STYLE` / `DEVKIT_CAT_HAT` / `DEVKIT_CAT_SLEEP` 覆盖）：

```toml
[mascot]
enabled = true        # false 或 DEVKIT_CAT=0 关闭
style = "random"      # random | chibi | drape | sit | classic
hat = "random"        # random | none | crown | tophat | halo | wizard | beanie | propeller
sleep_seconds = 8     # 无操作入睡秒数（1..600）
```

### 全局报告输出控制

所有诊断命令（`doctor`、`agent`、`package`、`git`、`security`、`java`、`mac`、`network`、`postgres`、`backup`、`project`）及 `skills scan` 统一遵守“**默认不写磁盘**”策略：

- 默认只输出到终端，不往 `~/Downloads` 写文件；
- `--report`：同时输出 `summary.md`、`index.html`、`results.csv`；
- `--report-format md|html|csv`（可重复）：仅输出指定格式（如 `devctl mac disk --report-format md`）；
- `--output-dir PATH`：指定输出目录（工作台执行过 `cd` 后未传该参数时默认落到新工作目录）。

### 降级与确认契约

设置 `NO_COLOR=1` 关闭颜色。设置 `DEVKIT_BASIC=1` 强制使用零依赖基础逐行输入。工作台中，隔离执行、隔离恢复、`skills unify apply` 和 SQLite 恢复同时要求命令带 `--yes` 并在独立无历史提示中输入 `yes`（默认取消）。直接命令仍按原参数执行，脚本不会出现新的输入等待。

## 直接命令

下表省略 `devctl` 前缀。每个叶子命令都可追加 `--help`。脚本直接使用 `--json`，不要解析交互界面。正常结果写 stdout，诊断和进度写 stderr。复核、隔离和报告的列表保留 JSON 数组，扫描和诊断使用对象。

| 命令 | 范围与副作用 |
|---|---|
| `modules`、`--version` | 已接入模块与操作、程序版本 |
| `status [--db-path PATH]` | 读取上一次 Skills 任务的时间及数量。超过 24 小时标旧，有 WAL 或回滚日志则跳过读取 |
| `doctor [--plain] [--report] [--policy FILE] [--bundle]` | 探测工具是否在 PATH 中；`--policy` 按声明式 TOML 基线执行合规检查（示例见 [policy.example.toml](../config/policy.example.toml)，违规返回 3）；`--bundle` 聚合权限、Agent、MCP 与规则为单份脱敏汇总 |
| `skills diff [--from RUN] [--to RUN] [--db-path PATH]` | 对比两次历史扫描的新增/消除风险与资产风险升降级（只读） |
| `skills verify [--extra PATH] [--db-path PATH]` | 处置后复核隔离记录完整性、同内容残留副本与软链健康度（只读） |
| `skills scan --inventory-only` | 盘点与去重，不启动版本探测或扫描器 |
| `skills scan [--engine cisco] [--engine nvidia] [--jobs N] [--timeout N]` | 默认双引擎，生成报告。用 `--extra PATH` 增加根目录，`--full` 增加配置的插件目录并纳入缓存和历史子目录 |
| `skills reports [--output-dir PATH] [--open] [--format html\|md\|csv\|dir]` | 列出新旧报告，或用系统默认应用打开 HTML / MD / CSV / 目录（工作台可用 `/open [html\|md\|csv\|dir\|路径]`） |
| `skills review list`、`skills review set --help` | 查询或显式记录复核。备注写入本地数据库，不在 CLI 回显 |
| `skills isolate list`、`skills isolate plan --asset-id ID --reason TEXT` | 查看记录或生成计划。自定义扫描根需在计划时再次用 `--extra` 指定 |
| `skills isolate apply --plan ID --yes`、`skills isolate restore --id ID --yes` | 执行前校验计划和备份。恢复使用隔离 ID，禁止覆盖 |
| `skills unify check [--verbose]`、`skills unify apply --yes` | 重复 Skill 保守软链整理：默认只读预演，apply 须显式 `--yes` 并先同盘备份再替换 |
| `storage status`、`storage check`、`storage prune --dry-run` | 库版本、文件大小与备份，SQLite 快检，过期缓存计数。无删除功能 |
| `storage backup --db-path PATH` | 一致性快照写到库旁的 backups 目录，返回新文件路径 |
| `backup verify PATH` | 检查 DevKit 快照完整性、迁移校验和和权限 |
| `storage restore --from SNAPSHOT --db-path NEW --yes` | 校验后仅恢复到新文件，不替换当前数据库 |
| `storage purge-check [--data-dir PATH] [--json]` | 只读核验卸载清理前是否存在未恢复或无法确认的隔离资产（含默认库、隔离计划与自定义隔离目录），不安全时退出码 3 |

扫描支持 `--jobs 1` 到 `--jobs 32`。默认增量，`--incremental` 显式启用，`--refresh` 忽略已有缓存并更新，`--no-cache` 不读写扫描缓存，`--no-db` 不使用 SQLite。默认不打开报告，`--open` 仅限交互终端的文本输出。扫描返回 0 表示策略未触发或盘点完成，1 表示风险，2 表示参数或配置错误，3 表示不完整或运行失败，130 表示中断。盘点不产生安全结论。

## 只读诊断

以下入口均支持 `--plain` 或 `--json`，用 `--report [--output-dir PATH]` 显式生成 MD、HTML 和 CSV。WARN 返回 1，ERROR 返回 3。SKIP 和 INFO 不表示通过。

| 模块 | 可用操作 | 边界 |
|---|---|---|
| agent | `list`、`duplicates`、`doctor`、`privacy`、`mcp`、`rules`、`context`、`drift [--baseline FILE] [--snapshot]`、`auth`、`workspaces` | 查 PATH 目标/重复安装、离线 CLI 版本与配置目录健康度、遥测/隐私配置证据、MCP Server（含未锁版本动态拉取与明文凭据键检测）、全局指令/Hooks/放行策略、开局上下文体积与估算 Token、配置基线漂移、Shell 与各 Agent 凭据/Provider 脱敏总览（零明文）及历史项目失效目录/重复/异常根路径盘点 |
| package | `list`、`duplicates`、`runtimes` | 预设命令 PATH 目标与重复安装（shim 单列），以及 Node/Bun/Python/uv/npm/pnpm 多运行时版本与 PATH 遮蔽冲突检查 |
| git | `status`、`worktrees`、`branches`、`conflicts`、`overview`（均支持 `--root DIR`） | 统计 worktree 归属/失效状态、本地分支差异、进行中合并/变基与未解决冲突及多项目未提交/未推送总览，不 fetch，不修改仓库 |
| security | `permissions`、`ports [--port N]`、`secrets [--root DIR]`、`staged [--root DIR]`、`dotfiles` | 检查 DevKit 目录权限、本机监听 TCP 端口（支持 `--port` 精准过滤与进程命令行）、离线明文凭据扫描、Git 暂存区防误提交扫描与敏感 dotfiles（`~/.ssh` / `.npmrc` / `.netrc` / `.gitconfig`）权限及凭据线索 |
| java | `doctor`、`jar-check FILE` | 工具路径、JDK/`JAVA_HOME`/Maven/`pom.xml` 版本一致性校验，JAR 类与清单统计，不运行 Java 或解压 |
| mac | `doctor`、`disk`、`clean-preview [--target ...]`、`clean --target <bun\|npm\|pip\|uv\|homebrew\|all> --yes`、`startup`、`containers` | 系统架构与磁盘余量、开发缓存大户体积排行（只读）、缓存清理预演与白名单保守清理（`--yes` 授权、跳过软链）、macOS 用户 LaunchAgents 启动项与本机 Docker 容器状态 |
| network | `proxy`、`dns` | 只显示代理变量是否设置及离线 `/etc/resolv.conf` / `ipconfig` DNS 配置，不输出代理值、不联网 |
| postgres | `doctor` | 只看客户端工具，不连接数据库 |
| backup | `verify FILE`、`list [--db-path PATH]` | 仅 DevKit SQLite 快照校验与 `backups/` 清单巡检 |
| project | `doctor`、`audit`（均支持 `--root DIR`） | 根目录构建清单、锁文件或 wrapper、`.gitignore`/`.env` 暴露、`package.json`/`pyproject.toml`/`pom.xml` 供应链风险及基础工程体检，不执行构建 |

`security secrets` 的根目录不存在或不可读返回 ERROR/3；部分子目录失败或触及发现上限返回 WARN/1；目录内没有可检查文件返回 SKIP/0；只有完成有效检查且无发现才返回 OK/0。文本、JSON 与报告使用同一结论。

`skills unify apply` 在目标带扩展属性、属性检查失败、目标被占用或链接指向异常时保留原件并报告冲突；中断后按清单回滚本次已完成步骤，返回 130。

### 中断语义

写入型命令（`skills isolate apply`、`skills isolate restore`、`skills unify apply`、`storage restore`、`review record`）在入口和最后一个可中断边界检查取消信号：

- 尚未开始写入即被中断：返回 130，工作区零改动。
- 写入已经开始：当前同步步骤执行完成后报告真实结果，不在写入途中返回 130。`skills unify apply` 按清单回滚本次已完成步骤；`skills isolate apply` 若在复制完成、替换原目录前被中断，会删除本次创建的隔离目录。
- 工作台的确认、编辑和执行阶段都可中断；直接命令沿用同一语义，不追加交互问答。

## 配置优先级

显式参数 > `~/.config/devkit/config.toml` > 打包的 [defaults.toml](../config/defaults.toml)。可只覆盖需要的字段。自动打开和网络授权不接受配置开启。根目录列表独立使用 `~/.config/devkit/agents.toml`，同名 Agent 替换同节内置值，示例见 [agents.toml](../config/agents.toml)。

```toml
[scan]
jobs = 4
timeout_seconds = 180
cache_ttl_days = 7
incremental = true

[storage]
db_path = "~/.local/share/devkit/devkit.db"
busy_timeout_ms = 5000

[report]
output_dir = "~/Downloads"
```
