# Windows 状态：报告型 CI，不是支持声明

**结论：DevKit 目前不支持 Windows，也不提供任何 Windows 平台的安全保证。** 本文记录 `windows-latest` 上已经跑出的证据、已经修掉的问题，以及仍然阻塞支持声明的差距。它回答的是“Windows 上到底哪里不行”，不是“Windows 可以用”。

## CI 现状

`.github/workflows/ci.yml` 的 `windows` job 在 `windows-latest` 上执行：

1. `bun install --frozen-lockfile`
2. `bun run typecheck`、`bun run lint`（**必须通过**）
3. 单元测试（排除 POSIX 冻结的黄金语料）
4. `bun run build` 并冒烟：`devctl.exe --help`、`--version`、`doctor --json`、管道截断
5. 不做安装 / 卸载演练，不产出发布产物

该 job 不产出发布产物，也不代表支持：`typecheck`、`lint`、`build` 与冒烟运行是硬门禁，**单元测试步骤为 `continue-on-error`**，因为下列差距尚未关闭。最近一次快照（2026-12-15，[run 49541708158](https://github.com/pinpols/devkit/actions/runs/49541708158)）：

| 指标 | 结果 |
|---|---|
| 通过 | 240 |
| 失败 | 30 |
| 跳过 | 1 |
| 类型检查 / 静态检查 / 构建 / 冒烟 | 全部通过 |

## 本轮已修复

| 问题 | 位置 | 影响 |
|---|---|---|
| `git` 只读调用硬编码 `PATH: ":/bin:/usr/bin"` 与 `GIT_CONFIG_GLOBAL: "/dev/null"` | `src/modules/git/inspect.ts` | Windows 上找不到 git、配置隔离失效；改为复用 `safeGitEnv()` |
| 越界判断只认 `../` 前缀 | `src/core/fs.ts` `assertWithinRoot` | `relative()` 在 Windows 返回 `..\escape`，越界路径未抛错；抽出 `escapesRoot(rel, sep)` 并补测试 |
| 隔离根目录包含判断用 `/` 拼前缀 | `src/modules/skills/isolation.ts` `inside` | `C:\root\asset` 不匹配 `C:\root/`，所有资产被判为“不在配置的 skill root 内”，`createPlan` 全量拒绝；改用 `relative()` + `escapesRoot()`，恢复 18 项测试 |
| 检出 CRLF | `.gitattributes` | Windows runner 拿到 CRLF，格式化门禁在跑测试前就失败；已固定 `eol=lf` |
| 引擎探测拼出 `C:\...\lib/...` 混合路径，规则指纹随 OS 变化 | `src/modules/skills/engines.ts` | glob 结果统一按 `/` 作为相对键，落盘与读取改用 `join()`；POSIX 指纹不变 |
| 编译产物在 Windows 上退出 0 但 stdout 为空 | `src/entry.ts` + `scripts/build.ts` | 二进制入口不再依赖 `import.meta.main` 求值为真；`main.ts` 保持可导入 |

## 仍然存在的差距

### 1. 产品行为差异（需要修，或明确降级）

- **权限位语义不同**：`0o600` / `0o700` 在 Windows 走 ACL，`stat().mode` 返回 `0o666` 一类值。受影响的是“计划文件 / 证据文件 / 数据库私有”这类声明，Windows 上目前不成立。
- **路径拼接**：引擎探测与规则指纹已统一；`src/modules/skills/pyutil.ts` 仍按 `/` 切分路径、用 `startsWith("/")` 判断绝对路径，需要整体审计。
- **符号链接与 junction**：`isolate` / `unify` / 隔离恢复依赖链接语义；Windows 创建符号链接需要开发者模式或管理员权限，当前测试未通过。
- **进程树终止**：POSIX 走 `process.kill(-pid)`，Windows 走 `taskkill /T /F`，只有纯函数单测覆盖，没有真实超时 / 取消演练。
- **交互层**：`pseudo-terminal` 用例失败，Windows 没有 POSIX pty；Ink 工作台在 Windows Terminal 下的行宽、ANSI 与键位未验证。
- **Python 兼容层假设 POSIX**：`src/modules/skills/pyutil.ts` 按 `/` 切分路径、用 `startsWith("/")` 判断绝对路径。这是 Python `os.path` 行为的移植，Windows 上需要整体审计。

### 2. 测试夹具假设 POSIX（需要改测试，不是产品缺陷）

- 用 `:` 拼接 `PATH`、写死 `/usr/bin:/bin`
- 用 `/bin/sh`、`sh` 脚本、`printf`、`kill -TERM` 作为子进程目标
- 断言 `0o600` / `0o700`、`file:///tmp/...` 字面量
- 用 `mkfifo`、PTY 驱动

### 3. 黄金语料

`test/fixtures/golden/corpus.json` 是 Python V1.4 冻结的 POSIX 契约，包含路径与分隔符。Windows job 明确排除它；在补齐分隔符归一化之前，Windows 没有行为契约对拍。

## 升级为阻塞门禁的条件

1. 修完上节“产品行为差异”，或把对应能力在 Windows 上显式标记为不可用并让代码拒绝执行
2. 测试夹具去掉 POSIX 假设，不再靠 `skipIf(win32)` 大面积跳过
3. 黄金语料做分隔符归一化后纳入 Windows 门禁
4. `bootstrap.ps1` 在 `windows-latest` 上完成安装 / 重复安装 / 卸载 / 恢复演练，并产出 `devctl-windows-x64.exe` 与校验和

四项都完成前，README 的平台口径保持“Windows 明确不支持”。
