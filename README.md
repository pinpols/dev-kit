# DevKit

V1.3 工程骨架上的 V1.4 Skills 安全审计实现。运行时已迁移到 TypeScript + Bun（macOS 优先），Python V1.4 保留为只读参照。

> 迁移方案见[设计 §17](docs/design.md#17-typescript--bun-迁移专项设计v20)。T0–T6 已落地，本机入口 `~/.local/bin/devctl` 已于 2026-12-13 切换到编译后的 TS 版本（见[验收记录](docs/cli-acceptance.md#typescript--bun-迁移t3t6)）。`py-v1.4-final` 与 `src/devkit` 保留用于回滚；归档到 `legacy-py/` 仍需另行批准。

## 安装（编译单文件）

```sh
bun install --frozen-lockfile
scripts/install.sh --build                 # 默认安装到 ~/.local/bin/devctl
scripts/uninstall.sh --dry-run             # 看将删除哪些本项目文件
scripts/uninstall.sh --restore             # 回滚到最近备份的旧入口
```

脚本幂等，遇到同名第三方命令默认拒绝覆盖；`--force` 会先备份为 `devctl.bak.<时间>`。只删除清单 `.devkit-manifest` 中哈希一致的文件。

## TypeScript + Bun 开发

```sh
bun install --frozen-lockfile
bun run typecheck && bun run lint && bun test
GOLDEN_ALL=1 bun test test/golden.test.ts
bun run build            # dist/devctl（单文件）
```

运行时零第三方依赖，`bun:sqlite`、`node:readline`、`Bun.spawn` 均为内置能力。迁移期间 Python 只接受正确性与安全修复，黄金语料由 `GOLDEN_ALL=1 bun test test/golden.test.ts` 对拍。Python 归档须用户另行确认。

开发前请阅读 [AGENTS.md](AGENTS.md) 和 [Shell 与 Python 编码边界](docs/design.md#1411-shell-与-python-编码边界)。

## 统一命令入口

终端运行 `uv run devctl` 进入逐行工作台，输入 `/skills` 切换模块，`/help` 查看命令，`/exit` 退出。脚本与 CI 使用完整命令，如 `uv run devctl skills scan --inventory-only --json`。无参数的非交互调用返回 2。

参阅[命令与配置](docs/commands.md)、[架构决策](docs/adr-001-cli.md)和[验收与回滚记录](docs/cli-acceptance.md)。其他十个业务模块已接入首批只读检查，完整路线图仍见设计第 4 章。

## 增强工作台（可选）

```sh
uv run --locked --extra workbench devctl
```

输入 `/sk` 试用实时菜单，Tab 或 ↑↓ 选择，回车填入后再提交。支持 Alt+Enter 换行和 Ctrl+R 搜索本次会话允许的历史。基础安装和直接命令无需安装增强依赖。临时切回基础输入可用 `DEVKIT_BASIC=1 uv run --no-sync devctl`。

## 快速开始

```sh
uv sync --locked
uv run devctl modules
uv run devctl --help
uv run devctl doctor
uv run devctl doctor --report
uv run pytest -q
uv run ruff check src tests
```

## Skills 安全审计

```sh
# 只盘点，不调用扫描器
uv run devctl skills scan --inventory-only --plain

# 双引擎扫描（Cisco Skill Scanner + NVIDIA SkillSpector），报告默认写到 ~/Downloads
uv run devctl skills scan --no-open

# 只扫前 10 个内容唯一 Skill
uv run devctl skills scan --limit 10 --plain --no-open

# 人工复核：fingerprint 来自 findings.csv / 终端
uv run devctl skills review set --fingerprint <fp> --status FALSE_POSITIVE \
  --note "确认是示例代码" --reviewer <name>
uv run devctl skills review list

# 可恢复隔离：先计划，再显式 --yes 执行；不提供删除入口
uv run devctl skills isolate plan --asset-id <asset_id> --reason "人工复核"
uv run devctl skills isolate apply --plan <plan_id> --yes
uv run devctl skills isolate restore --id <isolation_id> --yes
```

默认只读、离线。扫描器未安装时对应引擎记为 `MISSING_ENGINE`，不会把缺失当作安全。Cisco 与 NVIDIA 的退出码、JSON 契约、规则指纹和真实样本回归位于 `tests/fixtures/scans/` 与 `docs/design.md` 第 16 章。

## 当前状态

- W1-D1 设计与真实样本取证：`docs/design.md` 第 16 章、脱敏 fixture、manifest 与来源说明。
- W1-D2 引擎与解析：Cisco/NVIDIA 适配器、专用解析器、四轴模型、证据 SHA-256、缓存键与失效矩阵。
- W1-D3 审计编排：库存/指纹、来源校验、跨 Agent 影响、SQLite 复核与缓存、可恢复隔离、MD/HTML/CSV、终端摘要。
- 回归测试覆盖真实样本解析、退出码语义、INFO 非风险、双引擎分歧、超时/解析失败不缓存、缓存失效、误报失效、隔离/恢复（含哈希不匹配回滚）、报告转义、终端摘要与 CLI。
- 本机真实扫描器已对临时样本验证 1/4/8 并发、刷新和热缓存。未扫描用户的全量 Skills，未在真实用户资产上测试隔离。

## 已知限制

- 扫描器升级可能改变 JSON 字段、退出码或规则；未知契约降级为 `SCHEMA_MISMATCH`，不猜测。
- 来源校验只检查本地文件系统与清单事实，不验证签名、发布者或网络信誉。
- NVIDIA 默认 `--no-llm`，属于静态/YARA/行为规则分析，不是完整语义审计。
- 隔离只保证可恢复移动；执行前仍需确认 Agent 未在使用目标 Skill。
- 报告只含 MD/HTML/CSV，原始 JSON 仅作证据附件；原生 HTML/CSS/JS，无 CDN。
- `legacy/` 与 `~/bin` 不被修改；本机 `skillsctl` 哈希与历史快照存在漂移，切换前必须重新比对。

## 回滚

代码用 Git 回退；数据库迁移失败保留旧库；隔离通过 manifest 恢复；报告目录不自动删除。
