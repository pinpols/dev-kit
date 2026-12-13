# ADR-001　统一 CLI 与逐行工作台

2026-12-13 · W1.5 设计决策，已接入逐行工作台。入口行为以[设计 §13.2.1](design.md#1321-统一入口与轻量工作台)为准。

## 决策和代价

保留 Python 3.11+、argparse 与 Rich。先让每项操作都能通过直接命令完成，再增加只处理导航和输入的会话层。两个入口调用同一进程内的分发函数。工作台可用性不影响脚本，代价是要明确处理单条命令的退出、取消和状态清理。

| 备选 | 优点 | 对 DevKit 的代价与结论 |
|---|---|---|
| 每次输入都启动子进程 | 进程隔离简单 | 重复启动，难以共享结构化结果和取消控制。仅外部工具走子进程 |
| 接入 cmd2 或全屏 UI 框架 | 现成编辑器和组件 | 超出依赖预算，额外命令、历史和 Shell 能力需要逐项限制。首版不引入 |
| 标准库逐行会话 | 可保持离线、直接命令和低依赖 | 接受不同终端补全体验有差异。无行编辑时保留帮助和手动输入，W1.6 的可选编辑器提供实时菜单及模糊匹配，插件暂缓 |

W1.6 的输入适配器选型、终端交接及回退策略见[设计 §13.2.3](design.md#1323-可选增强输入层)。沿用 CLI-01 至 CLI-12。基础和增强环境共用命令解析与输出契约。

## 四个项目的源码与测试证据

以下链接固定到本次读取的提交。核对范围是指定实现和测试源码，未运行上游项目或测试，也未对其性能作比较。各节最后一段为 DevKit 的取舍。

### Codex CLI · 入口、输出与中断

[入口分支](https://github.com/openai/codex/blob/002f77520466e64bb3bf522eed542608409a394a/codex-rs/cli/src/main.rs#L1232-L1260)将 exec 交给独立执行路径。[交互入口](https://github.com/openai/codex/blob/002f77520466e64bb3bf522eed542608409a394a/codex-rs/cli/src/main.rs#L2546-L2572)在进入终端界面前单独检查交互条件。[执行输出约束](https://github.com/openai/codex/blob/002f77520466e64bb3bf522eed542608409a394a/codex-rs/exec/src/lib.rs#L1-L13)区分末条结果与逐行 JSON 事件，并限制直接写 stdout。[输出测试](https://github.com/openai/codex/blob/002f77520466e64bb3bf522eed542608409a394a/codex-rs/exec/src/event_processor_with_human_output_tests.rs#L144-L177)分别改变 stdout 和 stderr 的终端状态。

[输入区域](https://github.com/openai/codex/blob/002f77520466e64bb3bf522eed542608409a394a/codex-rs/tui/src/bottom_pane/mod.rs#L2002-L2011)判断任务、弹窗及按键归属后才允许打断任务。[历史搜索测试](https://github.com/openai/codex/blob/002f77520466e64bb3bf522eed542608409a394a/codex-rs/tui/src/bottom_pane/mod.rs#L3403-L3432)验证取消搜索时保留草稿。

DevKit 按当前状态处理取消，单次中断只作用于当前操作。借鉴输出隔离，保留 §13.4 单个 JSON 文档，不新增 JSONL 报告、事件服务器或全屏界面。

### Gemini CLI · 命令发现和冲突

[CommandService](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/services/CommandService.ts#L44-L81)并行收集多个来源的命令，保留成功结果，再解析冲突并冻结列表。取消后不再发布冲突事件。[服务测试](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/services/CommandService.test.ts#L35-L130)覆盖来源失败、只读列表、取消信号和冲突委托。[解析器](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/services/SlashCommandResolver.ts#L28-L78)区分命令来源。[冲突测试](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/services/SlashCommandResolver.test.ts#L33-L163)包含扩展加前缀、同名内置命令后者优先及二次重名。

DevKit 仅注册静态内置命令。完整路径、同层别名和导航保留名冲突均拒绝注册，错误指出双方来源。禁止依赖加载顺序选赢家或自动改名。外部工具缺失只影响对应操作，不在注册阶段探测。未来若有外部命令源，再单独评估部分加载和信任模型。

### GitHub CLI · 参数、执行与输出

[pr list 构造与校验](https://github.com/cli/cli/blob/402901daf95f1035868ff9b3ca73ed4e5a9c9e5c/pkg/cmd/pr/list/list.go#L46-L126)将选项放入 ListOptions，先检查限制和冲突，再交给可替换的执行函数。[结果导出](https://github.com/cli/cli/blob/402901daf95f1035868ff9b3ca73ed4e5a9c9e5c/pkg/cmd/pr/list/list.go#L177-L215)在同一查询流程中处理字段选择、空列表与结构化输出。[CanPrompt](https://github.com/cli/cli/blob/402901daf95f1035868ff9b3ca73ed4e5a9c9e5c/pkg/iostreams/iostreams.go#L276-L282)同时考虑禁用提示和输入输出终端状态。[非终端测试](https://github.com/cli/cli/blob/402901daf95f1035868ff9b3ca73ed4e5a9c9e5c/pkg/cmd/pr/list/list_test.go#L100-L118)分别断言两个流，[无效参数测试](https://github.com/cli/cli/blob/402901daf95f1035868ff9b3ca73ed4e5a9c9e5c/pkg/cmd/pr/list/list_test.go#L285-L295)检查无效上限。

DevKit 每次调用创建新的参数对象，先校验再打开数据库或启动扫描器。测试用普通替身函数记录调用，分别捕获输出流。空列表仍是合法结果，不能因终端提示改变 JSON 类型。无需移植通用工厂。

### cmd2 · 解析失败与会话寿命

[with_argparser](https://github.com/python-cmd2/cmd2/blob/2fbc6d62504760282231c2eb7ef0e33e1e452b53/cmd2/decorators.py#L338-L355)只在参数解析附近转换 SystemExit。[命令周期](https://github.com/python-cmd2/cmd2/blob/2fbc6d62504760282231c2eb7ef0e33e1e452b53/cmd2/cmd2.py#L3190-L3285)区分解析、执行和收尾。[子命令补全测试](https://github.com/python-cmd2/cmd2/blob/2fbc6d62504760282231c2eb7ef0e33e1e452b53/tests/test_completion.py#L1656-L1665)检查帮助选项之后的补全位置，[历史测试](https://github.com/python-cmd2/cmd2/blob/2fbc6d62504760282231c2eb7ef0e33e1e452b53/tests/test_history.py#L1654-L1672)验证排除规则。

DevKit 只在解析边界处理帮助与用法错误。执行异常不能一律改成参数错误。历史采用允许列表，禁用 readline 自动记忆，再手动加入允许的命令路径。Python [cmd 的空行默认行为](https://docs.python.org/3.11/library/cmd.html#cmd.Cmd.emptyline)可能重放上一条命令，必须显式忽略空行。[readline 设置](https://docs.python.org/3.11/library/readline.html#readline.set_auto_history)不可控时禁用历史功能。无需宏、Shell 逃逸或通用钩子系统。

## 交互设计补充参考

以下只比较公开行为。Claude Code 仅作体验参照，不对内部实现作推断。

| 参考 | 采用 | 限制 |
|---|---|---|
| [Redis CLI](https://redis.io/docs/latest/develop/tools/cli/) | 直接执行与持续会话共存，提示符显示上下文 | 不把管道输入自动当成多条命令 |
| [pgcli](https://github.com/dbcli/pgcli) | 按当前命令和参数位置给出候选 | 只读取静态选项和枚举，不探测用户环境 |
| [K9s](https://github.com/derailed/k9s) | 只读模式、清晰的资源范围与返回路径 | 首页只看已有摘要，不轮询，不以隐藏菜单代替授权 |
| [SQLite CLI](https://www.sqlite.org/cli.html) | 会话控制指令独立解析 | 只保留显式导航指令，不接受缩写执行或任意系统命令 |

## CLI-01 至 CLI-12 验收矩阵

这是验收目标，实际范围见[验收记录](cli-acceptance.md)。使用临时 HOME、固定时钟、离线样本、替身调用计数和伪终端。比较业务字段、状态码与副作用，单独断言渲染和两个输出流。

| 编号 | 要求 | 可重复的验收场景 |
|---|---|---|
| CLI-01 | 直接命令完整 | 每个业务叶节点都有直接调用及帮助，禁用会话模块仍能执行 |
| CLI-02 | 入口等价 | 同一盘点经直接命令、根层、模块内调用得到相同结果，单次只分发一次 |
| CLI-03 | 参数、帮助、补全同源 | 新增一个枚举值后，解析、帮助、Tab 均包含它。制造路径、别名或保留名冲突，交换注册顺序均失败 |
| CLI-04 | 注册和执行分离 | 构建命令树、帮助、无效参数均不调用扫描器或建库。两次调用不共享参数 |
| CLI-05 | 上下文可见 | 进入 /skills 后提示符显示模块，/back 回根层，未实现模块无可执行候选 |
| CLI-06 | 按位置补全 | 在 /skills scan --engine 后仅提示 cisco、nvidia。半截引号不执行、不扫描目录 |
| CLI-07 | 明确授权 | 缺少确认、计划变化、备份失败或确认时 EOF 均不修改资产。前一次 --yes 不生效于下一次 |
| CLI-08 | 结果与提示隔离 | 对已解析的 JSON 请求分别测试空结果、成功与业务失败。stdout 只有一个可解析文档，诊断走 stderr，退出码与纯文本一致 |
| CLI-09 | 导航独立 | /help、/back、/exit 不调用业务。子命令 --help 后仍可继续，未知命令不给执行机会 |
| CLI-10 | 禁止隐式执行 | 空行、空白、缩写、未闭合引号均不重放命令。输入、确认、执行三阶段分别中断，验证清理和下一条命令 |
| CLI-11 | 历史最小化 | 用虚构标记填入路径和备注，检查行编辑历史、上下键、历史文件及诊断，确认无历史泄漏（业务复核记录单独验证）。写操作不入历史 |
| CLI-12 | 环境降级 | 伪终端、单流重定向、CI、无 readline、窄终端分别验证。无参数非交互返回 2，显式命令永不掉入会话 |

回滚按[设计 §13.2.1](design.md#1321-统一入口与轻量工作台)执行。保留直接命令的基线测试和旧入口，不回滚用户数据。
