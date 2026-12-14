# ADR-002：迁移到 TypeScript + Bun

状态：已批准（2026-12-13），T0 已执行，待确认后进入 T1｜日期：2026-12-13｜详细方案：[设计 §17](design.md#17-typescript--bun-迁移专项设计v20)

## 决策

把 DevKit 实现从 Python 3.11 + uv 迁到 TypeScript（strict）+ Bun，分 T0–T6 阶段进行，行为、SQLite schema、退出码、JSON 与报告契约保持不变。参考 OpenCode 的 Bun 原生与领域分目录做法，参考 Gemini CLI 的展示层/核心层分离、声明式策略与命令冲突处理；两者的服务端、TUI、插件、遥测、AI SDK 均不采用。

## 备选

| 方案 | 结论 |
|---|---|
| 保持 Python | 无迁移成本，但不满足目标 |
| Node + npm/pnpm | 生态成熟；缺少内置 SQLite、TOML、单文件编译，依赖更多 |
| Bun 多包 workspaces（Gemini 式） | 复用边界清晰，但本项目无第二个消费者，增加发布成本。以目录边界 + 测试强制 |
| yargs / commander | 功能全；先用 `CommandSpec` + `parseArgs` 保持零依赖，解析层过重时再评估 |
| Ink / OpenTUI 全屏工作台 | 全屏框架违反轻量红线；非全屏 inline React + Ink 后经用户批准作为受限例外（2026-12-14） |
| 一次性重写 | 风险高；采用逐阶段迁移，黄金契约语料对拍 |

## 后果

- 正面：单文件分发，不依赖 Python 环境；`bun:sqlite`、TOML、测试、编译内置，核心运行时第三方依赖为 0。
- 代价：重写约 6.9k 行与 2.8k 行测试；失去 Rich 与 prompt-toolkit，需自写终端输出与增强输入层（后由非全屏 inline React + Ink 承担）；Bun 在子进程终止、stdout 刷新、编译体积上的行为需 T0 探针验证。
- 未验证：本机尚未安装 Bun；上游项目未在固定提交上重新核对。

## 已确认决策

单包 + 目录边界；不引入 zod；增强输入层在切换后实现为经用户批准的非全屏 inline React + Ink 工作台，仅在交互入口按需加载；发布为 `bun build --compile` 单文件。

## T0 结果摘要

Bun 1.4.5 已安装（校验和见设计 §17.12）；黄金语料可重复生成；S1–S6 探针通过，其中 S2 发现 `process.exit()` 会截断管道输出，已写入输出层规则；单文件体积 89 MB。上游核对已完成：两者均为多包结构，且 OpenCode 当前依赖 effect、drizzle，与本项目红线不符。

## T0 前置条件（已完成，保留作记录）

安装并固定 Bun 版本与校验和；补做 OpenCode、Gemini CLI 固定提交核对；产出黄金契约语料；完成 S1–S6 探针并把结果追加到本文。
