# DevKit 工具链维护与升级方案

2026-12-30 · 基线 `236c897`（fix/skills-review-round8）。D0 环境隔离验证与 D1 候选评估已完成，按评估结论保留 Bun 1.4.5、TypeScript 7.0.2 与 Biome 2.6.11，不新增 Node 版本文件或 Node 运行时依赖。遵循 [ADR-002](adr-002-typescript-bun.md) 与[设计第 17 章](design.md)。

**结论**：保留 Bun 1.4.5。其他三个项目切换 Node 26 时，本仓无需新增 npm 构建、Node 版本文件或 Node 运行时依赖。Node 兼容模块由 Bun 执行。其他仓库的 typescript-eslint 版本限制也不适用于本仓的 Biome 检查。

## 升级顺序和范围

| 顺序 | 当前锁定值 | 建议与触发条件 |
|---|---|---|
| D0 · 环境隔离 | `.bun-version` 与 packageManager 均为 1.4.5 | 在外部 Node 24 与 26 环境各执行一次相同的 Bun 门禁，核对实际 bun 路径、版本、构建输出和退出码。独立单文件另在没有 Node 的干净环境验证 |
| D1 · 低风险工具 | TypeScript 7.0.2、Biome 2.6.11 | 先独立评估 TypeScript 7.1.2，再单独评估 Biome 补丁。核实 Bun 类型声明兼容性，保留 strict 和边界测试。若无明确收益可继续固定当前版本 |
| D2 · 运行时 | Bun 与 @types/bun 1.4.5 | 有目标系统兼容修复、安全公告或可复现的性能收益时才选候选版。先审阅[上游发布记录](https://github.com/oven-sh/bun/releases)，同步版本文件、packageManager、engines、类型、bun.lock、设计及安装说明，核对三平台工作流读取同一版本 |
| D3 · 增强输入 | Ink 8.0.0、React 19.3.1 | 只有明确的终端兼容或可用性收益才安排独立改动。核对 peer 范围，保持按需加载和非全屏。新增依赖或更换输入框架走单独决策 |

## 每批验收

在基线与候选的独立副本使用同一套合成数据、临时 HOME 和预置依赖缓存。记录平台、架构、提交、运行时、二进制体积、冷启动和缓存命中数据。

```sh
bun install --frozen-lockfile
bun run gate
GOLDEN_ALL=1 bun test test/golden.test.ts
bun run build
```

- [ ] **CLI-01 至 06、09**。Linux、macOS、Windows 分别验证打包产物的帮助、无 TTY 降级、直接命令和基础输入。直接命令与 DEVKIT_BASIC=1 不加载 Ink，补全不探测、不写入。
- [ ] **CLI-07 至 08**。核对 dist/devctl.sha256 与实际产物，断网运行单文件。doctor --json 只输出一个可解析文档，业务状态与退出码一致。复测大输出管道、EPIPE 和中断，未检查或引擎缺失不得显示安全。
- [ ] **CLI-10 至 12**。PTY 验证 48/70/90 列、宽窄切换、中文输入、取消和历史白名单。只在审阅差异后接受快照，不自动更新 golden。
- [ ] **存储与资产**。使用临时数据库测试独立 checkpoint 副本、有效 WAL、无法读取的 WAL、损坏库和缺库。确认前不得创建目录或改库。合成 Skill 验证软链接变更拒绝、含空格路径跨目录恢复、原件内容与记录状态。涉及真实资产时只在授权副本演练，禁止对真实目录执行隔离。
- [ ] **发布**。在临时安装前缀验证安装、回退与原 skillsctl 的路径及 SHA-256 保持不变。对照 [Windows 验收边界](windows-status.md)，区分原生终端与替身测试。

## 停止与恢复

任何数据不一致、终端未恢复、边界门禁失败或既有性能预算超限即停止该批。恢复该批前的版本文件和锁文件，使用原 Bun 重建，核验上一版已校验单文件并切回临时入口。出现数据库兼容问题时保留现场，在副本上验证旧版读取，禁止直接覆盖用户库。每批记录验收命令、失败样本、未测平台与回滚结果。


## 2026-12-30 本地实施与验证记录

- **D0 环境隔离**：在 macOS Darwin 24.6.0 arm64、提交 `b33c31e6e6a9`，分别以外部 Node `v24.21.0`（npm 11.19.0）与 `v26.15.1`（npm 11.21.3）执行同一套 Bun 门禁。两次实际运行的 `bun_path` 均为 `/Users/dengchao/.local/bin/bun`、`bun_version=1.4.5`；`bun install --frozen-lockfile` 均返回 0，`bun run gate`（含 typecheck、Biome、golden check、369 pass、bench:ci、bench:cache）、`GOLDEN_ALL=1 bun test test/golden.test.ts` 与 `bun run build` 均返回 0。两次构建产物均为 90,101,250 字节，SHA-256 均为 `5dced091943d4d946aa7c30a0437f0b466d07e3278e511b69827d55f4179b977`，与 `dist/devctl.sha256` 一致。本地安装为避开慢代理使用了 `BUN_CONFIG_REGISTRY=https://registry.npmmirror.com`，未改动锁文件。
- **D0 无 Node 独立单文件**：在 `env -i PATH=/usr/bin:/bin` 的临时 HOME 中确认 `command -v node` 不存在，执行 `./devctl --help`、`./devctl doctor --json`、`DEVKIT_BASIC=1 ./devctl status --json` 均退出 0，JSON 可由系统 Python 解析；`shasum -a 256 -c devctl.sha256` 显示 `devctl: OK`。
- **D1 类型工具评估**：独立安装 TypeScript 7.1.2 与 Biome 2.6.12 后，对当前 `tsconfig.json`（含 `@types/bun` 与严格模式）执行 `tsc --noEmit -p tsconfig.json` 通过，`biome check src test scripts --config-path biome.json` 通过（仅提示配置 `$schema` 版本未同步到 2.6.12）。未观察到需要立即切换的兼容或性能收益，按方案保留 TypeScript 7.0.2 与 Biome 2.6.11，保留 strict、边界与覆盖率门禁；不修改 `bun.lock`。
- **未测边界**：本轮为 macOS arm64 本机验证；Linux/Windows 单文件与终端 PTY 行为沿用既有三平台 CI/发布门禁，待远端 CI 与真机复核。