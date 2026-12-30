# DevKit CLI 验证方法派工单

2026-12-30 · 3/3，已完成本地试点交付。工作区 `236c897`（`236c897477693dafe6c41df274974edaf34653cd`），本地 origin/main 快照 `bd66ed3`（`bd66ed3a5fb85e88aff36e73b40c689865bac6af`）。本页独立排期，任务对象是开发流程，DevKit 管理的用户 Skills 不在改动范围内。

选用 [pstack 固定版本](https://github.com/cursor/plugins/tree/af458a9b16b38f5777f6961c27cd628910380dfa/pstack) 的 bug-fix、principle-attack-the-premise 与 benchmark-checklist 方法。沿用[编码边界](coding-standards.md)、[CLI 验收](cli-acceptance.md)和[安全边界](security.md)。保持 Bun 单包和现有依赖，不接入常驻代理或全局插件。

## 工作顺序

- [x] **DK-01 · 只读基线。**（执行：CLI 维护代理 · 复核：独立重放校验 · 2026-12-30）记录 Bun 版本、系统、临时 HOME 与测试夹具来源。执行下方边界、工作台和黄金语料测试。以独立临时目录中的合成资产做实验。交付命令、退出码、输出摘要和改前快照。禁止操作真实用户目录。
- [x] **DK-02 · 复现与反例。**（执行：CLI 维护代理 · 复核：独立重放校验 · 2026-12-30）DK-01 后选用 `test/workbench.test.ts` 与 `test/helpers/pty.ts` 的现有设施，分别验证编辑中断、确认取消、执行中断后终端恢复。对照正常确认、空行、非交互调用及 DEVKIT_BASIC=1。检查取消无意外写入、不重放上条命令、不留下敏感历史，直接命令不追加问答。另用大输出重定向验证 JSON 完整、诊断走 stderr，并独立验证下游提前关闭管道。相同假设两次失败时先验证共同前提。
- [x] **DK-03 · 复核与性能取舍。**（执行：CLI 维护代理 · 复核：独立重放校验 · 2026-12-30）交叉复跑原流程、候选流程及正常样本，保留最小可复现用例。固定数据量、运行时、机器和缓存条件，分别重复冷暖实验，记录耗时分布、错误数和实际扫描数。单次门禁数字只用于回归判定。提交差异表和保留或撤回建议。

## 可复用入口

在仓库根目录用指定 Bun 版本执行。手工交互实验应在隔离 HOME 内进行，复用测试替身。

```sh
bun test test/boundary.test.ts test/workbench.test.ts test/workbench-view.test.tsx
bun run golden:check
GOLDEN_ALL=1 bun test test/golden.test.ts
bun run bench:ci
bun run bench:cache
bun run gate
```

黄金语料和工作台快照保持只读，禁止自动接受差异。区分伪终端、真实终端和不同平台。回退时移除本轮试验配置，恢复原验证入口，检查仓库黄金文件及真实用户资产未被改写。

## 认领与交付

认领时在任务行补负责人、复核人和日期。先记录分支、HEAD、工作区差异及所用客户端，在独立工作区保留原流程基线。用同一输入、模型和预算比较原流程与候选方法。记录实际加载的方法与缺失能力，未能运行的项目保持开放。

交付记录按任务追加「SHA / 环境 / 命令及退出码 / 预期与实测 / 脱敏证据路径 / 耗时 / 未验证项 / 复核结论」。复核人用同一输入重放。只有新增可重复的缺陷检出或减少验证成本，且正常对照、业务约束和授权边界无回退，才建议保留。否则撤回本批试验改动，保存对照记录。

本单不授权修改全局客户端配置、上传项目数据、发布、推送或合并。插件不可用时可按固定版本的方法手工对照，单列为方法验证。

---

## 交付记录（2026-12-30）

> 方法验证说明：本轮未安装全局插件或常驻代理，按固定提交 `af458a9` 的 `bug-fix`、`principle-attack-the-premise` 与 `benchmark-checklist` 方法在隔离临时 HOME 中手工对照并固化最小回归测试。

### 公共环境与基线快照

- **Git SHA**：HEAD `236c897477693dafe6c41df274974edaf34653cd` · `origin/main` `bd66ed3a5fb85e88aff36e73b40c689865bac6af`
- **改前工作区脏文件（保留未动）**：`M README.md`、`?? docs/pstack-pilot.md`、`?? docs/toolchain-upgrade-plan.md`
- **系统与运行时**：`Darwin 24.6.0 arm64`（macOS Apple Silicon）· `Bun 1.4.5`
- **隔离临时 HOME 与合成夹具**：实验均使用 `/tmp/devkit-pstack-pilot-*` 与 `test/helpers/pty.ts` 临时目录，结束即清理（`ls -d /tmp/devkit-pstack-pilot-*` 无残留）；合成夹具为内存/临时目录生成的纯文本 `SKILL.md`、合成 secret 文本文件、最小 SQLite 快照与假 `skill-scanner` stub。全程零读写 `~/.claude/skills` 与 `test/fixtures/golden/corpus.json`。

### DK-01 · 只读基线交付

| 命令 | 退出码 | 耗时 | 预期与实测摘要 |
|---|---:|---:|---|
| `bun test test/boundary.test.ts test/workbench.test.ts test/workbench-view.test.tsx` | 0 | 17.03 s | 42 pass / 0 fail，178 断言（边界 17 + 工作台 24 + 视图快照 1） |
| `bun run golden:check` | 0 | 1.39 s | `golden corpus is current (no changes)` |
| `GOLDEN_ALL=1 bun test test/golden.test.ts` | 0 | 0.96 s | 1 pass / 0 fail，70 断言（黄金语料逐项一致） |
| `bun run bench:ci` | 0 | 0.23 s | 85 skills (10 unique) / 85 secret files (9 matches)；inventory cold/warm 46.5 / 28.7 ms，secrets 3.3 ms，RSS 27.5 MiB，全部 gate OK |
| `bun run bench:cache` | 0 | 2.54 s | cold/warm/partial 777.7 / 799.1 / 721.3 ms；cold 10 runs / 0 hits，warm 0 runs / 10 hits，partial 1 run / 9 hits，RSS 404.7 MiB，全部 gate OK |
| `bun run gate` | 0 | 48.23 s | `tsc --noEmit` OK；Biome 197 文件 0 错；`golden:check` OK；`test:coverage` 369 pass / 1 skip（Windows 权限项） / 0 fail（29,496 断言，总行覆盖 80.02% ≥ 75%）；`bench:ci`（40.3/26.3/3.0 ms）与 `bench:cache`（571.5/554.3/566.5 ms）OK |

- **复核结论**：只读基线全部通过，可进入 DK-02。

### DK-02 · 复现与反例交付

按 `principle-attack-the-premise` 逐项核对 `test/workbench.test.ts`、`test/helpers/pty.ts` 与 `src/cli/output.ts` 后，识别出 **4 项既有测试未覆盖的真实验证缺口**：
1. `DEVKIT_BASIC=1` 在彩色 TTY（`NO_COLOR=""`, `TERM=xterm-256color`）下的强制回退，以及基于真实合法快照的「取消零写入 vs `yes` 实际恢复 + 历史隔离」对照（原测试均默认 `NO_COLOR=1` 且使用缺失快照）。
2. 执行期中断（`Ctrl-C` 命中真正运行中的子进程，而非已快速结束的盘点任务）与终端恢复（先验排查发现 600 个空文件 `--inventory-only` 40ms 内即返回 0，不能证明执行中断；改用写入就绪标记并 `sleep 10` 的假 `skill-scanner` 实测，basic 与 Ink 均在 6–7 ms 内中止子进程并恢复提示符执行 `/status`）。
3. 真实 PTY 下直接变更命令（含/不含 `--yes`）绝不弹出交互确认问答。
4. 超过 64 KiB OS 管道缓冲的大 JSON 输出（>100 KiB，100–150 合成 skills）重定向完整性、stderr 诊断隔离，以及下游提前关闭管道（`EPIPE`，实测 5/5 次 `head -c 64` 均 `producer_exit=0, stderr=""`）。

**实测对照矩阵（隔离临时 HOME + 自动化固化至 `test/workbench.test.ts`）**：

| 验证维度 | 预期 | 实测结果 | 证据路径 |
|---|---|---|---|
| 编辑中断（basic `Ctrl-C` / Ink `Ctrl-C`） | 清空当前输入、保留会话、空行不重放 | 通过（basic 与 Ink 均清空输入，后续空行无输出） | `test/workbench.test.ts` |
| 确认取消（Enter / `Ctrl-C` / `Esc` / 非 `yes` / EOF） | 默认取消、退出码 2、目标文件零写入 | 通过（basic 与 Ink ConfirmCard 均取消且目标文件不存在） | `test/workbench.test.ts` |
| 正常确认（合法快照输入精确 `yes`） | 通过确认并实际恢复目标文件，确认与参数不入历史 | 通过（basic 与 Ink 均恢复成功；`↑` 不回召 `storage` 或 `yes`） | `test/workbench.test.ts` |
| 执行期中断（`Ctrl-C` 命中运行中 fake `skill-scanner`）+ 终端恢复 | 立即中止子进程（basic `[退出码 130]` / Ink `取消`，<4s 而非等 10s），恢复后 `/status` 正常 | 通过（独立探针 basic 7 ms / Ink 6 ms；集成 PTY 测试 <4 s 通过并 `/exit` 退出码 0） | `test/workbench.test.ts` |
| 非交互调用 & `CI=1` | 拒绝进入工作台，退出码 2，stderr 含 `usage:` | 通过 | `test/workbench.test.ts` |
| `DEVKIT_BASIC=1` 彩色 TTY 回退 | 进入 `DevKit · 本地工作台` 基础层，不加载 Ink（不含 `直接输入命令`） | 通过 | `test/workbench.test.ts` |
| 直接变更命令（PTY 上有/无 `--yes`） | 绝不弹出 `输入 yes 确认`；无 `--yes` 返回 2 且零写入，有 `--yes` 返回 0 并直接执行 | 通过 | `test/workbench.test.ts` |
| 大 JSON 重定向 & stderr 诊断隔离 | stdout 仅单个完整可解析 JSON（实测 318 KiB / 150 skills 与 491 KiB 缺引擎场景，自动化测试 >100 KiB / 100 skills）；失败时 `ERROR:` 仅走 stderr | 通过（0 截断、0 污染） | `test/workbench.test.ts`、`src/cli/output.ts` |
| 下游提前关闭管道（`EPIPE`） | 无未捕获 `EPIPE` 堆栈、无挂起、干净退出 | 通过（独立探针 `head -c 64` 5/5 次 `exit=0, stderr=""`；自动化测试 `reader.cancel()` `exit=0, stderr=""`） | `test/workbench.test.ts`、`src/cli/output.ts` |

- **复核结论**：未发现生产代码缺陷，但通过反例验证补齐了 4 项关键 CLI/PTY/EPIPE 自动化回归用例（`test/workbench.test.ts` 由 24 项增至 28 项），无黄金文件改动，无新增依赖。

### DK-03 · 独立复核与冷暖性能取舍

#### 1. 改前基线 vs 候选流程对照表

| 检查项 | 原基线（DK-01） | 候选复跑（DK-03，含 4 项新回归） | 差异与判定 |
|---|---|---|---|
| `boundary + workbench + view` | 42 pass / 0 fail / 178 断言（17.03 s） | 46 pass / 0 fail / 207 断言（27.59 s） | +4 确定性 PTY/EPIPE 回归，+29 断言，0 退化 |
| `golden:check` | exit 0（no changes） | exit 0（no changes） | `git diff test/fixtures/golden/corpus.json` 为空 |
| `GOLDEN_ALL=1 bun test test/golden.test.ts` | 1 pass / 0 fail / 70 断言（0.96 s） | 1 pass / 0 fail / 70 断言（2.01 s） | 零漂移 |
| `bun run gate`（完整门禁） | 369 pass / 1 skip / 0 fail / 29,496 断言（48.23 s，覆盖 80.02%） | 373 pass / 1 skip / 0 fail / 29,525 断言（65.78 s，覆盖 80.02%） | 100% 绿灯，零新依赖，覆盖率无回退 |
| 真实用户资产（`~/.claude/skills`） | 未触碰 | 未触碰 | 全程隔离临时 HOME，无残留目录 |

#### 2. 可重复冷暖实验分布（`benchmark-checklist`）

固定条件：Darwin 24.6.0 arm64 · Bun 1.4.5 · 并发 `jobs=4` · 合成语料 `85 skills (10 unique bodies)` + `85 secret files (9 matches)` · 每次运行独立临时目录，结束即销毁。

| 实验组 | 样本数 | 错误数 | 实际扫描数 | 原始耗时（ms） | Min / Median / Max（ms） | Max RSS 中位数 |
|---|---:|---:|---|---|---|---:|
| `bench:ci` inventory cold（`--runs 3` × 5 进程） | 5 | 0 | 10 unique / 85 aliases | `[24.99, 49.25, 44.29, 51.35, 29.07]` | `24.99 / 44.29 / 51.35` | 25.78 MiB |
| `bench:ci` inventory warm（`--runs 3` × 5 进程） | 5 | 0 | 10 unique / 85 aliases | `[25.32, 38.74, 34.94, 40.50, 27.08]` | `25.32 / 34.94 / 40.50` | 25.78 MiB |
| `bench:ci` secrets scan（`--runs 3` × 5 进程） | 5 | 0 | 85 files / 9 findings | `[1.56, 3.38, 2.02, 1.99, 2.60]` | `1.56 / 2.02 / 3.38` | 25.78 MiB |
| `bench:cache` cold（fake engine × 5 进程） | 5 | 0 | 10 runs / 0 hits | `[616.88, 1132.23, 954.91, 1321.44, 1359.36]` | `616.88 / 1132.23 / 1359.36` | 379.78 MiB |
| `bench:cache` warm（fake engine × 5 进程） | 5 | 0 | 0 runs / 10 hits | `[575.37, 1349.15, 951.10, 1973.74, 864.36]` | `575.37 / 951.10 / 1973.74` | 379.78 MiB |
| `bench:cache` partial invalidation（× 5 进程） | 5 | 0 | 1 run / 9 hits | `[587.89, 1289.30, 1274.64, 726.46, 928.48]` | `587.89 / 928.48 / 1289.30` | 379.78 MiB |
| 端到端 CLI `skills scan --inventory-only --json` cold（新库） | 3 | 0 | 10 unique / 85 aliases | `[148.10, 192.99, 133.32]` | `133.32 / 148.10 / 192.99` | — |
| 端到端 CLI `skills scan --inventory-only --json` warm（复用库） | 3 | 0 | 10 unique / 85 aliases | `[124.07, 100.45, 141.61]` | `100.45 / 124.07 / 141.61` | — |

**性能取舍与前提拆解结论**：
- **单次门禁数字 ≠ A/B 分布**：`bench:ci` 单次门禁（本轮各次为 46.5 / 40.3 / 189.6 ms）远低于 5,000 ms 回归红线，但单次进程抖动可达 2×–4×，只适合作为 CI 回归底线；性能评估必须以多轮分布（min/median/max）与固定语料为准。
- **`bench:cache` 语义澄清**：`bench:cache` 使用 1 ms 内存假引擎，耗时主要来自 `runAudit` 审计/SQLite/证据管线开销（冷中位数 1132.2 ms vs 暖中位数 951.1 ms，RSS 280–621 MiB），因此它是**缓存生命周期正确性门禁**（5/5 次严格验证 `10→0→1` 引擎调用与 `0→10→9` 缓存命中），不代表真实双引擎扫描的加速比（真实双引擎缓存收益见 `docs/cli-acceptance.md` W1 记录）。
- **端到端 CLI 冷暖对比**：在 85 合成 Skill / 10 唯一内容下，复用已有 SQLite 库的暖盘点中位数比冷建库低约 16%（124.07 ms vs 148.10 ms），0 错误，扫描数 6/6 一致。

### 未验证项（明确边界）

- **Windows 平台**：未在 Windows（ConPTY / PowerShell / cmd）上运行 PTY 与 `EPIPE` 实测（`test/workbench.test.ts` 的 `pseudo-terminal` 与 `EPIPE` 分支在 Windows 上跳过；`test:coverage` 中 1 项 Windows POSIX 权限测试在 macOS 上跳过）。
- **Linux 真实终端与多终端模拟**：未在 Linux PTY 及真实交互终端模拟器（Terminal.app / iTerm2 / Ghostty / 中文输入法 IME / 极窄终端列宽）中人工走查按键与渲染。
- **真实双引擎冷暖压测**：未调用真实外部 Cisco / NVIDIA 引擎对用户资产做冷暖基准（本单禁止触碰用户 Skills 目录）。

### 保留或撤回建议

- **建议：保留精简验证成果，不引入项目级 Skills 或常驻插件。**
  1. **保留 0 个项目级 Skills**：`dev-kit` 继续保持单包、零新增依赖、零全局客户端修改，不把外部插件或流程技能固化进仓库。
  2. **保留 `test/workbench.test.ts` 新增的 4 项确定性回归测试**：它们填补了 `DEVKIT_BASIC=1` 彩色 TTY 回退、真实子进程 `Ctrl-C` 执行中断与终端恢复、PTY 直接变更命令禁问答、以及 >100 KiB 大 JSON 重定向与 `EPIPE` 提前关管道的自动化空白；仅增加 ~10 s 伪终端测试耗时，所有既有断言与黄金语料零回退。
  3. **回退方式（如需撤回）**：仅执行 `git checkout -- test/workbench.test.ts` 即可恢复原测试集，无需回滚任何源码、依赖、锁文件或黄金语料。
