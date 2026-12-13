# DevKit 命令与工作台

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

### 增强输入与降级

TypeScript + Bun 正式版当前提供 `node:readline` 基础工作台，`DEVKIT_BASIC=1` 语义保持；W1.6 增强输入层（实时菜单、模糊候选、Ctrl+R 历史搜索）按设计 §17.6 推迟到迁移后另立 ADR。下表记录 Python V1.4 可选增强层（保留在 `legacy-py` 分支与 `py-v1.4-final` 标签）的行为口径，作为后续 TS 增强层的验收基线：

| 输入 | 效果 |
|---|---|
| `/sk`、`/skls` | 实时前缀匹配或模糊候选。只有精确命令可以执行 |
| `/skills scan --engine=c` | 建议 `--engine=cisco`。也支持把选项和值分开输入 |
| Tab、↑↓、Esc | 查看、切换或收起候选。选中时 Enter 先填入，未选中时 Enter 提交 |
| Alt+Enter | 换行编辑一条命令，不能把多行命令排队执行 |
| Ctrl+R | 反向搜索本次会话中允许保存的命令 |
| Ctrl+C、空闲 Ctrl+D | 取消当前输入或退出。前台运行期间 Ctrl+C 交给任务取消逻辑 |

设置 `NO_COLOR=1` 关闭颜色。设置 `DEVKIT_BASIC=1` 强制使用基础输入。同步任务结束后才能继续输入。

工作台中，隔离执行、隔离恢复和 SQLite 恢复同时要求命令带 `--yes` 并在独立提示中输入 `yes`。空回车、其他回答、EOF 和中断均不授权。直接命令仍按原参数执行，脚本不会出现新的输入等待。

## 直接命令

下表省略 `devctl` 前缀。每个叶子命令都可追加 `--help`。脚本直接使用 `--json`，不要解析交互界面。正常结果写 stdout，诊断和进度写 stderr。复核、隔离和报告的列表保留 JSON 数组，扫描和诊断使用对象。

| 命令 | 范围与副作用 |
|---|---|
| `modules`、`--version` | 已接入模块与操作、程序版本 |
| `status [--db-path PATH]` | 读取上一次 Skills 任务的时间及数量。超过 24 小时标旧，有 WAL 或回滚日志则跳过读取 |
| `doctor [--plain] [--report]` | 探测工具是否在 PATH 中。保持旧契约，调用成功返回 0，缺失项看 WARN |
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

扫描支持 `--jobs 1` 到 `--jobs 32`。默认增量，`--incremental` 显式启用，`--refresh` 忽略已有缓存并更新，`--no-cache` 不读写扫描缓存，`--no-db` 不使用 SQLite。默认不打开报告，`--open` 仅限交互终端的文本输出。扫描返回 0 表示策略未触发或盘点完成，1 表示风险，2 表示参数或配置错误，3 表示不完整或运行失败，130 表示中断。盘点不产生安全结论。

## 只读诊断

以下入口均支持 `--plain` 或 `--json`，用 `--report [--output-dir PATH]` 显式生成 MD、HTML 和 CSV。WARN 返回 1，ERROR 返回 3。SKIP 和 INFO 不表示通过。

| 模块 | 可用操作 | 边界 |
|---|---|---|
| agent | `list`、`duplicates`、`mcp`、`rules` | 查 PATH 目标/重复安装，跨 Agent 盘点 MCP Server（断链/明文键）与全局指令、Hooks 及高权限放行策略 |
| package | `list`、`duplicates` | 仅检查预设命令的 PATH 目标，按设备和 inode 去重。shim 单列，来源为路径线索 |
| git | `status`、`worktrees`、`branches`、`overview`（均支持 `--root DIR`） | 统计 worktree 归属/失效状态、本地分支差异及多项目未提交/未推送总览，不 fetch，不修改仓库 |
| security | `permissions`、`ports`、`secrets [--root DIR]` | 检查 DevKit 目录权限、本机监听 TCP 端口（识别 PG/Valkey/Kafka/MinIO 及全网卡暴露）与离线明文凭据扫描（脱敏） |
| java | `doctor`、`jar-check FILE` | 工具路径、JDK/`JAVA_HOME`/Maven/`pom.xml` 版本一致性校验，JAR 类与清单统计，不运行 Java 或解压 |
| mac | `doctor`、`disk`、`containers` | 系统架构与磁盘余量、开发缓存大户体积排行（只读不删）、本机 Docker 容器状态（PG/Valkey/Kafka/MinIO） |
| network | `proxy` | 只显示代理变量是否设置，不输出值、不联网 |
| postgres | `doctor` | 只看客户端工具，不连接数据库 |
| backup | `verify FILE` | 仅 DevKit SQLite 快照 |
| project | `doctor [--root DIR]` | 根目录构建清单、锁文件或 wrapper，不执行构建 |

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
