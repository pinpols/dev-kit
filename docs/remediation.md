# DevKit 安全与可靠性整改计划

2026-12-14 · 审查基线 `main@debba19a92b85d88f295f9f79bb0f08a71245718` · Bun 1.4.5

**已复现 6 项，已修复待验收 6/6，已验收关闭 0/6。** 本文记录审查证据、实施顺序和 2026-12-14 的本地复核结果。阶段一、二共用下表跟踪状态；阶段三至六已按计划落地，后续整改见 [5.7](#57-2026-12-14-补充整改p0p1)、[5.8](#58-2026-12-14-后续整改验证面发布与维护) 与 [5.9](#59-2026-12-14-演练脚本复制边界整改p1p2)。六项修复已随提交 `bba7818` 推送并通过远端 CI；本轮补齐项随 `3db6b6f` 推送，远端 CLI 工作流 [49241853340](https://github.com/pinpols/devkit/actions/runs/49241853340) 在 `ubuntu-latest` 与 `macos-latest` 均通过，其中 Linux 实跑了覆盖率与性能门槛（policy 89.13%、isolation 90.36%、unify 79.31%、全仓 81.98%；盘点冷 624.4 ms、暖 99.9 ms、凭据扫描 1.8 ms）。但仍未在真实敏感资产、Windows 实机和签名发布产物上完成全部验收，因此状态保持“已修复待验收”，不把 CI 回归等同于发布验收。

## 1. 评估与使用建议

综合评估 **7.3/10**，属于工程基础较好的个人工具。统一命令定义、单包分层、嵌入式存储、双引擎扫描和黄金语料回放值得保留。影响团队推广的主要问题集中在输出保密、资产变更和检查结论。评分为本次工程判断，不代表覆盖率或安全认证。

在下表对应问题关闭前，建议采取以下措施。

- **凭据检查**。避免在真实敏感目录运行 `security secrets`。已有输出按敏感数据保管，勿直接分享或上传。即使显示 OK，也要核对扫描范围和文件数。
- **Skills 整理**。优先使用 `skills unify check`。已有操作若中断，先等待进程结束，再逐项核对原路径、链接实际指向和备份。保留原件，避免立即重跑。
- **入口恢复**。若现有入口归属不明或已修改，暂停使用 `uninstall.sh --restore`。独立保存当前入口、清单和历史副本，核对各自 SHA-256 后再决定恢复哪个版本。

设计约束见[系统设计](design.md)、[安全边界](security.md)和 [ADR-001 验收矩阵](adr-001-cli.md#cli-01-至-cli-12-验收矩阵)。[历史验收](cli-acceptance.md)只说明对应版本和场景。

## 2. 基线证据

| 项目 | 2026-12-14 本机结果 |
|---|---|
| 类型与静态检查 | `bun run typecheck` 通过，`bun run lint` 检查 113 个文件通过 |
| 回归 | 临时 HOME 下 `bun test` 通过 233 项，0 失败，28,696 次断言 |
| 黄金语料 | `GOLDEN_ALL=1 bun test test/golden.test.ts` 通过 1 项，70 次断言 |
| 二进制 | 本机安装入口与已有 dist/devctl 的 SHA-256 均为 `3a7d91297da5d4b599d63902d93da62f8a061e2961fff64610f9ec531f4f13ff`。未重新构建，不能据此证明与 HEAD 一致 |
| 未核验 | 本机未找到旧入口 ~/bin/skillsctl，无法复核版本与哈希。未跑远端 CI、真实双引擎全量扫描、Windows 实机或规模压测 |

以下复现使用临时 HOME、临时安装前缀和虚构数据。中断实验采用进程内事件注入。六项为手工实验，尚未加入自动化回归。历史测试通过不抵消这些结果。

## 3. 阶段一、二验收表

P0 优先保护凭据和已有文件，P1 紧接处理误报成功和中断语义。建议完成两阶段后再扩大分发。

| 编号 | 基线复现与观察 | 修复及验收条件 | 状态 |
|---|---|---|---|
| P0-01 [凭据预览](../src/adapters/secrets.ts#L111) | 在同一行写入虚构密码字段和模拟令牌。JSON 识别了令牌，却保留了相邻密码值 | 移除原行预览，仅保留必要定位信息与规则。用两个独立标记断言直接命令、工作台、诊断和支持的 MD、HTML、CSV 输出均无原值，仍可定位文件和行号 | 已修复待验收 |
| P0-02 [入口回滚](../scripts/uninstall.sh#L39-L63) | 临时前缀中放置已变更入口、不匹配的清单和旧备份。执行 `--restore` 先提示保留，随后覆盖当前入口 | 目标存在且无法证明归属时拒绝覆盖，返回非零，保留清单和备份。校验冲突前后三者哈希，另测正常恢复、缺失清单、无备份及 dry-run | 已修复待验收 |
| P0-03 [备份路径](../src/commands/skills.ts#L461-L469) | 空主仓库下将 `--backup-dir` 指向临时 HOME 的 .ssh 子目录。经 `--yes` 执行后实际创建了目录 | 将备份、默认候选和最终修改目标纳入 [policy](../src/core/policy.ts)。确认前、写入前均校验。直接路径与软链指向禁区时均拒绝，连空目录也不创建，合法路径仍可用 | 已修复待验收 |
| P1-01 [相对软链](../src/modules/skills/unify.ts#L324-L335) | 在同一工作目录准备 master/demo 和 extra/demo，两份 SKILL.md 一致。传相对 master 和 extra，预演 PLAN，执行 OK，随后无法从 extra/demo 读取文件 | 使用规范化绝对源路径。创建后验证真实指向和内容，换工作目录后仍可读。失败时仅撤回本次创建的链接，恢复原件。目标被占用时保留备份并报告冲突 | 已修复待验收 |
| P1-02 [执行中断](../src/cli/dispatch.ts#L238) | 在确认回调结束时注入 SIGINT，分发返回 130 时原目录尚在，约一秒后已变为链接 | [命令处理器](../src/commands/skills.ts#L191)传递取消信号，停止新操作，等待在途步骤完成或回滚再返回。分别测试确认、签名、移动后和多项之间的中断，返回后文件状态不得再变化，列明已完成与未执行项 | 已修复待验收 |
| P1-03 [空扫描](../src/modules/security/inspect.ts#L71-L82) | `security secrets --root` 指向不存在的目录，返回 0 个文件、OK、退出码 0 | [遍历层](../src/adapters/secrets.ts#L137)区分读取失败与正常空集。根目录错误返回 ERROR/3，部分失败或触及上限返回 WARN/1，正常无可检查文件返回 SKIP/0，仅完成有效检查且无发现返回 OK/0。文本、JSON 和报告一致 | 已修复待验收 |

### 阶段一验收与回退

适用 CLI-07、08、11。使用临时目录保存操作前后目录清单、文件哈希和退出码。仅记录模拟标记是否出现。若修复回归，暂停相关输出或写操作，保留现存文件与清单，单独撤回引入回归的改动。已外发的敏感输出无法靠版本回退收回。

### 阶段二验收与回退

适用 CLI-02、07、08、10、12。增加真实伪终端 Ctrl+C 和直接命令测试，覆盖基础与 Ink 工作台。使用可控暂停点验证取消后的最终状态，避免只依赖固定延时。若回归，退回只读预演，逐项核验备份和目标归属，禁止批量覆盖。扫描状态变更沿用[现有退出码](../src/core/status.ts)，同步更新[命令手册](commands.md)。

## 4. 阶段三至六实施与验收

以下为源码观察或改进建议，未计入六项复现。各阶段完成后记录实际限制和回退演练结果。

| 阶段 | 范围与依据 | 验收证据 | 回退及限制 |
|---|---|---|---|
| 三 · 写入与检查完整性 | 复核[隔离声明](../src/commands/skills.ts#L191-L238)与[实际移动](../src/modules/skills/isolation.ts#L419-L441)的原路径、隔离区、恢复路径。保留已有计划绑定与哈希复核。让 [xattr 检查](../src/modules/skills/unify.ts#L114)区分无属性与检查失败 | 注入备份失败、路径变化、同名占用、属性检查超时，验证未知时保留原件。扫描统计已读、跳过及失败原因，覆盖深度、文件大小、长行、占位符及发现数量限制 | 按命令退回预演，保留清单和数据库。隔离绕过尚未实证，不据此判定已发生越界 |
| 四 · 发布验证 | [CI](../.github/workflows/ci.yml) 对每个脚本分别执行 bash -n。现有回滚步骤只做重复安装和卸载，补正常恢复与冲突保护 | Linux、macOS 临时前缀验证编译、安装、重复安装、卸载、恢复及文件哈希。检查 JSON、管道、取消、历史隔离 | 保留上个已验证产物和独立副本，冲突时停止切换。Windows 实机单列 |
| 五 · 维护性 | 合并 [dispatch 与 executeCaptured](../src/cli/dispatch.ts) 的解析、配置、授权和失败映射。按输入与任务、领域与序列化、报告格式、扫描调度拆分 [工作台](../src/workbench/ink-workbench.tsx)、[模型](../src/modules/skills/models.ts)、[报告](../src/modules/skills/report.ts)、[审计](../src/modules/skills/audit.ts) | CLI-01 至 12、黄金语料及边界测试通过，同参数两入口结果与副作用一致。保留核心零第三方依赖和单文件发布 | 每次只拆一项，保留公开接口，按模块回退。行数仅作定位参考 |
| 六 · 能力与性能 | 对齐 README、命令手册和 AGENTS.md 中 Ink、开发依赖及阶段说明。优先评估风险变化、配置漂移和处置后复查 | 记录固定样本数量、唯一内容数、引擎版本、并发、冷暖缓存耗时、峰值内存、缓存命中和结果一致性。缺失引擎单列 | 无实测不承诺容量。新功能另行决策，可独立撤回文案或实验 |

## 5. 2026-12-14 本地实施与验收记录

以下结果来自当前工作区，使用临时 HOME、临时安装前缀和合成数据；没有提交、没有发布，也没有运行远端 CI。文中“通过”只对应下列命令和本机环境。

### 5.1 门禁与回归

| 项目 | 结果 |
|---|---|
| 依赖冻结 | `bun install --frozen-lockfile`：50 installs / 78 packages，无变更 |
| 类型 | `bun run typecheck`（`tsc --noEmit`）通过 |
| 静态检查 | `bun run lint`（Biome）检查 123 文件，0 错误 0 警告 |
| 全量回归 | `bun test`：255 通过 / 0 失败，28,829 次断言，35 文件 |
| 黄金语料 | `GOLDEN_ALL=1 bun test test/golden.test.ts`：1 通过 / 0 失败，70 次断言 |
| 编译 | `bun run build`：90,002,178 字节，SHA-256 `4a62b4ef1772882b5d1d253a268e1d705aa49dc03275185984331ea45611629c` |

### 5.2 P0 / P1 六项

| 编号 | 本地验证证据 | 状态 |
|---|---|---|
| P0-01 | `test/remediation-p0.test.ts` 断言直接适配器、检查入口、CLI 文本/JSON 与 MD/HTML/CSV 报告均不含同行原值，仍保留文件与行号 | 已修复待验收 |
| P0-02 | 同一测试覆盖清单哈希不匹配、清单缺失、无备份、dry-run 与正常恢复；冲突时退出 3 且目标、清单、备份三方哈希不变 | 已修复待验收 |
| P0-03 | 覆盖 `--backup-dir` 位于 `~/.ssh`、既有与悬空软链指向禁区、默认候选根被软链替换；确认前拒绝且不创建目录，合法路径仍可用 | 已修复待验收 |
| P1-01 | 相对 `--master`/`--extra` 生成规范化绝对软链，切换工作目录后仍可读；失败仅撤回本次链接 | 已修复待验收 |
| P1-02 | 在确认回调结束、签名、移动后和多项之间注入中断，返回 130 后状态不再变化；移动后中断按清单回滚 | 已修复待验收 |
| P1-03 | 不存在根目录返回 ERROR/3，空目录返回 SKIP/0，不可读子目录返回 WARN/1，正常干净扫描返回 OK/0；文本、JSON、报告一致 | 已修复待验收 |

### 5.3 阶段三

- `src/modules/skills/unify.ts` 的扩展属性检查改为 `present | absent | unknown` 三态；`unknown` 抛错并保留原件，不再把检查失败当作“无属性”。测试通过 `unifyHooks.xattr` 注入超时/读取失败。
- `src/modules/skills/isolation.ts` 在计划、执行和恢复三个入口都把真实路径、隔离区根目录、隔离目标与恢复目标交给 `core/policy.ts` 的 `assertSafeWritePath` 复核；计划后路径被换成软链、隔离区同名冲突、恢复目标占用均拒绝并保留原件。
- `test/remediation-p3.test.ts` 7 项覆盖上述语义与扫描统计：深度、超大文件、二进制、超长行、占位符、空文件、发现上限截断。已知限制：扫描触及发现上限时提前停止，`filesScanned` 是实际上限数量而非全部文件数，报告用截断标记说明。

### 5.4 阶段四

- `.github/workflows/ci.yml` 对 `scripts/*.sh` 逐个执行 `bash -n`；新增 `doctor --json` 的 JSON 解析、`--help | head -n 1` 管道测试；安装演练扩展为重复安装幂等、正常 `--restore` 哈希一致、无主目标或清单不匹配时冲突保护。
- 本机 macOS arm64 临时前缀演练（新产物）：帮助管道、`doctor --json`（stderr 为空、stdout 单个 JSON）、安装哈希一致、重复安装幂等、正常恢复、清单不匹配退出 3 且三方哈希不变、缺失清单退出 3、全部脚本 `bash -n`，最终 `REHEARSAL OK`。
- 未在 Linux 和 Windows 实机执行；远端 CI 未运行。Windows 仍按既有说明单列。

### 5.5 阶段五

- `src/cli/dispatch.ts` 抽取共享 `prepare()`，统一解析、配置、授权和失败映射；`dispatch` 与 `executeCaptured` 复用，修复 captured 失败时 `machine` 不跟随 `--json` 的问题。
- 按模块拆分并保留公开导出：`audit.ts` 780 行 + `audit-worker.ts` 201 行；`report.ts` 605 行 + `report-html.ts` 293 行 + `report-helpers.ts` 241 行；`models.ts` 1058 行 + `models-primitives.ts` 112 行；`ink-workbench.tsx` 1262 行 + `use-task-feed.ts` 44 行。
- 工作台仍是一个 React 组件，本次只抽出任务订阅与完成回调；更大范围拆分涉及多处共享状态，未在缺少 UI 回归的情况下强行重排。`models.ts` 只抽出无 I/O 的 Python 兼容原语，领域模型与序列化仍保持同文件，避免循环依赖。该限制已在 [5.7](#57-2026-12-14-补充整改p0p1) 的补充整改中解除。
- 全量测试、黄金语料和 `test/boundary.test.ts` 通过；核心、命令、业务模块与适配器仍未导入 Ink/React。

### 5.6 阶段六性能观测

固定语料由 `scripts/bench.ts` 生成，全部在临时目录运行，不读取用户文件、配置、数据库或缓存。并发 4，双引擎 Cisco 2.3.3 与 NVIDIA 2.13.9 均已安装，NVIDIA 使用 `--no-llm`。耗时为中位数；`max RSS` 来自 `process.resourceUsage()`，只代表本进程观测值。

| 样本 | 唯一内容 | 运行次数 | 盘点冷/暖 | 扫描冷/暖 | 缓存命中冷/暖 | 凭据扫描 | 一致性 | 峰值 RSS |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| 0 Skills / 0 文件 | 0 | 1 | 18.2 / 5.8 ms | 505.6 / 1103.2 ms | 0 / 0 | 0.4 ms | OK | 18.9 MiB |
| 85 Skills / 85 文件 | 10 | 3 | 31.7 / 26.0 ms | 27,479.2 / 23,554.0 ms | 0 / 10 | 3.1 ms | OK | 37.7 MiB |
| 1000 Skills / 1000 文件 | 10 | 1 | 445.8 / 657.9 ms | 33,313.9 / 33,676.1 ms | 0 / 0 | 99.1 ms | OK | 57.0 MiB |

- 1000 样本的暖扫描只有 1 次，属于首次写入缓存的运行，命中 0 属预期；85 样本连续 3 次暖扫描后命中 10 个唯一内容。
- 结果一致性检查盘点数量与凭据发现数，三种规模均一致；扫描为主要耗时，且受双引擎子进程影响。以上只是单机观测，不构成容量承诺；缺失引擎应单列为 `MISSING_ENGINE`，不能据此判定安全。
- 文档对齐：`README.md` 说明整改状态与 Ink 例外；`AGENTS.md` 补齐 `@types/react` 和 W1.6 现状；`docs/commands.md` 继续记录 Ink 工作台、`DEVKIT_BASIC=1` 与直接命令一致性；`docs/design.md` 与 ADR-002 修正“不采用 Ink”的旧表述。
- 风险变化、配置漂移和处置后复查本次只做了文档口径核对，未新增命令或自动追踪能力，留作后续独立评估。

### 5.7 2026-12-14 补充整改（P0/P1）

- 中断语义：新增 [`src/core/interrupt.ts`](../src/core/interrupt.ts) 提供 `InterruptedError`、`isAborted` 与 `throwIfAborted`，[dispatch](../src/cli/dispatch.ts#L238) 统一映射退出码 130；`skills isolate apply/restore`、`storage restore`、`skills unify apply`、`review record` 在入口和最后一个可中断边界检查取消信号。未开始写入即中断返回 130 且零改动；已开始的同步写入完成并报告真实结果，不在写入途中返回 130。`test/interrupt.test.ts` 覆盖未开始、复制中途、恢复拒绝和 CLI 层 130。
- 维护性拆分（保留公开导出，行为零变化）：[`models.ts`](../src/modules/skills/models.ts) 1058 → 32 行 barrel，拆为 `models-enums`、`models-coerce`、`models-finding`、`models-engine`、`models-source`、`models-audit`；[`audit.ts`](../src/modules/skills/audit.ts) 780 → 624 行并新增 `audit-record.ts`；[`cat-mascot.tsx`](../src/workbench/cat-mascot.tsx) 722 → 177 行并新增 `cat-frames.ts`；[`ink-workbench.tsx`](../src/workbench/ink-workbench.tsx) 1262 → 830 行并新增 `ui-constants.ts`、`mascot-view.ts`、`workbench-view.tsx`、`use-mascot.ts`。
- 全量 `bun test`（261 项）、黄金语料、`bun run lint`、`bun run typecheck` 与工作台 PTY 用例通过。仍未覆盖 Windows 实机、远端 CI（以推送后工作流为准）以及 `review record` 的伪终端中断用例，相关条目继续按“已修复待验收”处理。

### 5.8 2026-12-14 后续整改（验证面、发布与维护）

- **真实资产副本演练**：新增 [`scripts/rehearse-assets.ts`](../scripts/rehearse-assets.ts)，把 `~/.claude/skills` 前 N 个目录复制到临时 HOME，再跑 `skills scan --inventory-only`、`skills scan`、`skills isolate plan/apply/restore`。本机限额 5 的结果：盘点 88.5 ms、扫描 30,775.2 ms（退出 3，3 项 partial，属不完整而非崩溃，按 warn 记录）、计划 41.5 ms、执行 33.4 ms、恢复 35.3 ms，恢复后内容哈希与原目录一致、payload 已移除、隔离区备份保留。演练前后 `~/.claude/skills` 未被写入；失败时保留临时目录供检查。
- **覆盖率门槛**：新增 [`scripts/coverage-gate.ts`](../scripts/coverage-gate.ts)，跑一次全量测试并解析 lcov，对写入围栏设单文件行覆盖下限：`core/policy.ts` 89.13%（门槛 85%）、`skills/isolation.ts` 90.36%（85%）、`skills/unify.ts` 79.31%（75%），全仓 82.01%（75%）。Bun 只提供全仓 `coverageThreshold`，单文件门槛由脚本承担。
- **黄金语料维护路径**：把 `ORDER`、`ARGV_OVERRIDE`、归一化与 setup 抽到 [`scripts/golden-cases.ts`](../scripts/golden-cases.ts)，`test/golden.test.ts` 与 [`scripts/golden-accept.ts`](../scripts/golden-accept.ts) 共用。`--check` 只读比对并以非零退出报告漂移；`--accept` 才写回 `corpus.json`，保留 `parsers`、`generated_by`，维持 1 空格缩进与 key 排序。本机 `--check` 输出“no changes”。
- **工作台渲染回归**：新增 [`test/workbench-view.test.tsx`](../test/workbench-view.test.tsx)，用 Ink `renderToString`（不写 stdout）对空闲+通知、双任务运行、确认卡、候选列表、窄屏五类场景做文本快照，fixture 位于 `test/fixtures/workbench-view/`；仅在 `DEVKIT_ACCEPT_WORKBENCH=1` 时重写。`test/workbench.test.ts` 增加 `cat`/`pet` 伪终端用例，覆盖皮肤、帽子、抚摸、状态与开关。
- **性能 CI 门槛**：`scripts/bench.ts --ci` 只对引擎无关项设阈值：盘点冷/暖各 5 s、凭据扫描 3 s、盘点数量冷/暖一致且非零、发现数与语料一致、整体一致。双引擎耗时只记录不设门槛，共享 runner 未装扫描器不视为回归。本机通过。
- **发布治理**：[`scripts/build.ts`](../scripts/build.ts) 在构建后写 `dist/devctl.sha256`；新增 [`.github/workflows/release.yml`](../.github/workflows/release.yml)，tag 触发，在 Linux x64 与 macOS arm64 跑类型、静态检查、测试、黄金语料、构建、二进制校验，各自打包并生成 `.sha256`，再由 Ubuntu job 汇总发布。签名与公证仍**未提供**，release notes 明确要求先比对哈希。
- **审计继续拆分**：`audit.ts` 624 → 141 行 barrel；执行体拆到 `audit-execute.ts`（310 行），引擎收集到 `audit-engines.ts`（214 行），纯盘点组装到 `audit-inventory.ts`（77 行）。`runAudit`、`scanOptions`、`ScanOptions`、`ProgressFn` 等公开导出保持不变，`skills-*` 32 项测试通过。
- **Python 兼容层文档**：新增 [`docs/python-compat.md`](python-compat.md)，说明 `pyjson.ts`、`pyutil.ts`、`models-primitives.ts` 的职责、允许依赖、禁止事项与已知差异，明确不能为“更 TypeScript”而替换排序、转义或错误消息。
- **平台口径**：Linux 已由远端 CI `ubuntu-latest` 覆盖，macOS 由 `macos-latest` 覆盖同一套门禁；**Windows 明确不支持、未验证**，README 与本节同步。Apple 公证和 Windows Authenticode 缺少证书，仍列为未提供。
- **本轮门禁**：`bun install --frozen-lockfile`、`bun run typecheck`、`bun run lint`（145 文件）、`bun test`（263 项 / 37 文件）、`GOLDEN_ALL=1 bun test test/golden.test.ts`（70 断言）、`bun run golden:check`、`bun run test:coverage`、`bun run bench:ci`、`bun run build` 均通过。推送后远端 [CI 49241853340](https://github.com/pinpols/devkit/actions/runs/49241853340) 在 ubuntu 与 macOS 矩阵全部成功，新加的 `golden:check` 在两端运行，覆盖率与 bench 门槛按设计只在 Linux 运行。

### 5.9 2026-12-14 演练脚本复制边界整改（P1/P2）

复核发现 [`scripts/rehearse-assets.ts`](../scripts/rehearse-assets.ts) 三处问题：复制时 `dereference: true` 会把 skill 内软链目标（可能在源目录之外）的文件拉进副本；部分复制失败只写 stderr，`ok` 与退出码仍表示成功；源目录只校验存在，普通文件会走到复制阶段抛栈并遗留临时目录。用合成资产复现后按下述方式整改。

- **复制边界**：改为显式递归复制，不再使用 `cpSync(dereference: true)`。`--source` 的顶层条目仍允许是软链（cc-switch 布局），但只解析一次并以其真实目录作为该 skill 的根；skill 内部软链必须是相对路径且解析后仍在同一根内，绝对链接、越界链接和不支持的条目（FIFO、设备等）一律拒绝。拒绝时整个 skill 不进入演练，避免留下半份副本。
- **完整性状态**：`copySkills` 返回 `requested/copied/failures/complete`，`steps` 新增 `copy` 步骤；任一复制失败都会删除该 skill 的半成品副本、把 `ok` 置为 `false`，并以退出码 1 结束。JSON 升到 `schema_version: 2`，新增 `copy.failed`、`copy.failures` 与 `retained`；`copy.failures` 明细包含 skill 名、skill 内相对路径和原因。
- **源目录校验**：`checkSource` 在 `mkdtemp` 之前检查存在、是目录、可读、可解析。不存在、不可访问与非目录均返回 2 且不创建临时目录；参数错误同样返回 2，不再打印异常栈。
- **失败副本**：失败运行保留临时 HOME，JSON 与文本输出都给出保留路径和 `rm -rf` 清理命令；只有全部步骤成功才删除临时树。被拒绝或复制失败的 skill 半成品在 `copySkill` 内即时删除，不留在保留目录中。
- **回归**：[`test/rehearse-assets.test.ts`](../test/rehearse-assets.test.ts) 9 项覆盖正常嵌套复制、内部相对软链、悬空相对软链、越界相对软链、绝对软链、顶层软链、不支持的文件类型（FIFO）、`checkSource` 与参数校验。`bun test` 通过，`bun run typecheck`、`bun run lint`、`bun run golden:check` 通过。合成复现由「请求 2 / 成功 1 / 失败 1 / `ok: true` / exit 0」变为「`complete: false` / `ok: false` / exit 1」；普通文件作源目录由 exit 1 + 堆栈 + 遗留临时目录变为 exit 2 且无新增临时目录。
- **真实资产小规模演练**：`bun run rehearse:assets --limit 2 --json` 复制 2 个顶层软链 skill（agent-browser、agent-desktop），`copy.complete: true`，扫描 exit 3（引擎不完整，按 warn 记录），隔离计划/执行/恢复均 ok，整体 `ok: true`，临时目录已删除。本次未做更大规模真实资产演练。
- **已知限制**：skill 内绝对软链即使指向根内也会被拒绝，宁可漏演练也不复制根外内容；顶层软链会按设计解析到源目录之外的真实 skill 目录。脚本进入覆盖率统计后全仓 80.11%（门槛 75%），policy 89.13%、isolation 90.36%、unify 79.31% 不变。Windows 仍未验证。

### 5.10 2026-12-16 本机复核与收口记录

- 补齐 `test/interrupt.test.ts` 中 `skills review set` 的取消信号回归（返回 130 且 `skill_reviews` 零写入）。
- 执行 `bun run rehearse:assets --limit 10 --json` 真实副本演练通过（`ok: true`，隔离 plan/apply/restore 恢复哈希一致、payload 已移除、备份保留，`~/.claude/skills` 零写入）。
- 全量门禁通过：`bun test`（285 通过 / 1 跳过 / 0 失败，41 文件）、`GOLDEN_ALL=1 bun test test/golden.test.ts`、`bun run golden:check`、`bun run test:coverage`（全仓 80.42%，policy 89.13%、isolation 90.36%、unify 79.31%）、`bun run bench:ci`。
- 刷新本机 `~/.local/bin/devctl` 至最新单文件构建（SHA-256 `f78f2788b1f0835fa732b5fd5d80b3f35a9e45052d82b77077fce6710f644728`）。
- 6 项 P0/P1 在 macOS/Linux 上均已有自动化回归、CI 与本地副本演练闭环；因仍缺少 Windows 实机与签名发布产物验收，按 §6 规则文首总状态继续保持「已修复待验收（macOS/Linux 已本地+CI 闭环）」，不提前标为全平台关闭。

## 6. 关闭规则

每项先补能在基线暴露问题的测试，再记录修复提交、平台、测试命令、退出码、脱敏结果、文件变化和回退证据。状态按「待修复 → 已修复待验收 → 已关闭」更新。缺少目标环境时标明待验收，并同步文首计数与[验收记录](cli-acceptance.md)。

后续代码交付执行冻结安装、类型检查、静态检查、全量测试和完整黄金语料回放。发布前另执行构建、编译产物帮助与 doctor JSON 检查、临时前缀安装及恢复。具体命令见 [README](../README.md#开发与验证)。测试不得使用真实凭据或改动现有 skillsctl。
