# Windows 状态：三平台 CI 门禁与已知边界

**结论：macOS arm64、Linux x64、Windows x64 三平台均已纳入阻塞 CI 门禁与单文件发布矩阵。** 2026-12-16 远端 CI [run 49808105046](https://github.com/pinpols/devkit/actions/runs/49808105046)（提交 `58b9299`）在 `ubuntu-latest` 与 `windows-latest` 全部通过（`macos-latest` 同期在 `d8632da` 通过）。本文持续记录 Windows 已补齐能力与仍保留的平台边界（ConPTY 伪终端交互测试、POSIX-only 权限位/信号/FIFO 跳过项及 Authenticode 代码签名）。

## CI 现状

`.github/workflows/ci.yml` 的 `windows` job 在 `windows-latest` 上执行（全部为阻塞门禁）：

1. `bun install --frozen-lockfile`
2. `bun run typecheck`、`bun run lint`
3. 全量单元测试（显式跳过 20 项 POSIX-only 契约，含 11 项 POSIX pty、4 项 `uninstall.sh`、2 项 POSIX mode、1 项 `chmod 000`、1 项 `mkfifo`、1 项 POSIX 信号）
4. 跨平台黄金语料回放（`test/golden.test.ts`：25 项精确/结构比对 + 4 项退出码校验）
5. `bun run build` 并冒烟：`devctl.exe --help`、`--version`、`doctor --json`、管道截断
6. PowerShell `scripts/install.ps1` / `scripts/uninstall.ps1` 完整安装 / 幂等重装 / 卸载 / 恢复 / P0-02 冲突保护演练

最近一次实跑快照（2026-12-16，[run 49808105046](https://github.com/pinpols/devkit/actions/runs/49808105046)，提交 `58b9299`）：`windows` job 与 `ts (ubuntu-latest)` 均 `success`。

## 本轮已修复

### 第一批（Windows job 首次跑通）

| 问题 | 位置 | 影响 |
|---|---|---|
| `git` 只读调用硬编码 `PATH: ":/bin:/usr/bin"` 与 `GIT_CONFIG_GLOBAL: "/dev/null"` | `src/modules/git/inspect.ts` | Windows 上找不到 git、配置隔离失效；改为复用 `safeGitEnv()` |
| 越界判断只认 `../` 前缀 | `src/core/fs.ts` `assertWithinRoot` | `relative()` 在 Windows 返回 `..\escape`，越界路径未抛错；抽出 `escapesRoot(rel, sep)` 并补测试 |
| 隔离根目录包含判断用 `/` 拼前缀 | `src/modules/skills/isolation.ts` `inside` | `C:\root\asset` 不匹配 `C:\root/`，所有资产被判为“不在配置的 skill root 内”，`createPlan` 全量拒绝；改用 `relative()` + `escapesRoot()`，恢复 18 项测试 |
| 检出 CRLF | `.gitattributes` | Windows runner 拿到 CRLF，格式化门禁在跑测试前就失败；已固定 `eol=lf` |
| 引擎探测拼出 `C:\...\lib/...` 混合路径，规则指纹随 OS 变化 | `src/modules/skills/engines.ts` | glob 结果统一按 `/` 作为相对键，落盘与读取改用 `join()`；POSIX 指纹不变 |
| 编译产物在 Windows 上退出 0 但 stdout 为空 | `src/entry.ts` + `scripts/build.ts` | 二进制入口不再依赖 `import.meta.main` 求值为真；`main.ts` 保持可导入 |

### 第二批（把 POSIX 语义从 Windows 判定路径上摘掉）

| 问题 | 位置 | 影响 |
|---|---|---|
| Python 兼容层按 `/` 切分、`startsWith("/")` 判绝对路径 | `src/modules/skills/pyutil.ts` | 换成平台感知路径层，规范串固定 `/`；Windows 的 `C:\x` 归一为 `C:/x`，fs 调用照常可用 |
| `PATH` 用 `:` 切分、只找裸工具名 | `src/modules/package/inspect.ts` | Windows 上每个 PATH 项都被跳过，`codex.exe` 等永远找不到；改用 `path.delimiter`、去引号、`defaultSafePath` 与 PATHEXT |
| 用 libuv 伪造的 `0o666`/`0o777` 判“所有人可写 / 属主不符” | `src/modules/skills/source.ts` | 每个 Windows skill 都被判 SUSPICIOUS；改为 POSIX 才做判定，Windows 记一条“ACL 未校验”的 advisory（既不算通过也不算失败） |
| 备份与安全模块从同一批伪 mode 得出 WARN/OK | `src/modules/backup/inspect.ts`、`src/modules/security/inspect.ts` | 改为 `INFO` 并写明 ACL，不再给出假阳性或假阴性结论 |
| 配置校验只认 `/` 开头 | `src/core/config.ts`、`src/core/platform.ts` | `db_path` / `output_dir` 写 `C:\...` 或 `C:/...` 被当成“不是绝对路径”拒绝；新增词法级 `isAbsolutePath()`（POSIX / 盘符 / UNC） |
| 配置解析失败只说“请检查 config.toml” | `src/cli/dispatch.ts` | Windows 路径放进 TOML 基本字符串会触发非法 `\U` 转义，提示里补上“用正斜杠或单引号” |
| 符号链接失败原因随 OS 变 | `scripts/rehearse-assets.ts` | 目标里的 `\` 归一成 `/`，证据字符串不再依赖平台 |

### 第三批（2026-12-16：安装回滚脚本、引擎探测与语料归一化）

| 问题 | 位置 | 影响 |
|---|---|---|
| Windows 缺少与 `install.sh` / `uninstall.sh` 对称的本地安装与冲突恢复脚本 | `scripts/install.ps1`、`scripts/uninstall.ps1`、`.github/workflows/ci.yml` | 补齐 `-Build`/`-Force`/`-Prefix`/`-DryRun`/`-Restore` 与 P0-02 冲突保护，并纳入 `windows-latest` CI 演练 |
| 3 项引擎 `probe` 用例因 `#!/bin/sh` 假脚本在 Windows 跳过 | `test/skills-engines.test.ts` | 改为 POSIX 用 `#!/bin/sh`、Windows 用 `.cmd` 假引擎，3 项用例跨平台运行（Windows 跳过项由 23 降至 20） |
| 黄金语料归一化未处理 Windows 反斜杠与 CRLF | `scripts/golden-cases.ts`、`test/core-platform.test.ts` | 兼容原生路径、JSON 双反斜杠与 `\r\n` 归一化；POSIX 语料仍待后续拆出跨平台子集再进 Windows 门禁 |
| 无开发者模式创建符号链接失败缺少指引 | `scripts/rehearse-assets.ts` | 捕获 Windows `EPERM` 并提示开启开发者模式或提升权限 |

### 第四批（2026-12-16：三平台能力对齐与发布流水线）

| 问题 | 位置 | 影响 |
|---|---|---|
| Windows ACL 私有性未真实校验 | `src/core/acl.ts`、`src/modules/security/inspect.ts`、`src/modules/backup/inspect.ts` | 通过 `icacls` 只读解析 ACE，识别 `Everyone`/`BUILTIN\Users`/`Authenticated Users` 过宽权限（`WARN`）与私有目录（`OK`），失败降级 `INFO` |
| 监听端口检查仅支持 `lsof`，Linux 最小镜像与 Windows 不可用 | `src/adapters/ports.ts` | Linux 无 `lsof` 时自动回退 `ss -ltnp`；Windows 自动使用 `netstat -ano -p tcp` |
| 离线 DNS 检查仅支持 POSIX `/etc/resolv.conf` | `src/modules/network/inspect.ts` | Windows 通过只读 `ipconfig /all` 离线解析 DNS 服务器 |
| 黄金语料未纳入 Windows CI；发布流程无 Windows 产物 | `test/golden.test.ts`、`.github/workflows/ci.yml`、`.github/workflows/release.yml` | Windows 运行全部黄金语料（25 项精确/结构比对 + 4 项跨平台退出码校验）；`release.yml` 产出 `devctl-windows-x64.exe` 与 `.sha256` |

### 第五批（2026-12-17：非管理员软链降级指引与文档收口）

| 问题 | 位置 | 影响 |
|---|---|---|
| 普通用户（未开开发者模式、非管理员）运行 `skills unify apply` 创建目录软链报 `EPERM` 缺少操作指引 | `src/modules/skills/unify.ts`、`test/skills-unify.test.ts` | 捕获 Windows `EPERM` 后自动回滚原目录，并输出明确提示（开启「开发者模式」或以管理员身份运行后重试） |

## 当前保留的平台边界

### 1. 已知行为与验证边界

- **交互层（ConPTY）**：Windows 无 POSIX pty，`Bun.spawn` 的 `terminal` 选项不可用，11 项 `pseudo-terminal` 用例在 Windows 跳过；Ink 工作台在 Windows Terminal 下的行宽、ANSI 与键位尚未做 ConPTY 实机自动化验证（直接命令与 `DEVKIT_BASIC=1` 均正常可用）。
- **符号链接权限**：`windows-latest` 允许创建目录软链；普通用户未开启开发者模式或非管理员运行时，`skills unify apply` 与 `rehearse-assets.ts` 会自动回滚/中止并提示开启开发者模式或提升权限。
- **代码签名**：单文件发布产物 `devctl-windows-x64.exe` 提供 `.sha256` 校验，未附加 Windows Authenticode 商业代码签名证书。

### 2. 测试夹具按平台跳过清单（20 项，均属 POSIX-only 契约）

| 项 | 数量 | 原因与替代覆盖 |
|---|---|---|
| `pseudo-terminal` | 11 | Windows 无 POSIX pty；核心工作台逻辑由非 PTY 单测与 Ink 快照覆盖 |
| `P0-02: scripts/uninstall.sh --restore` | 4 | POSIX Bash 脚本；Windows 等价契约由 `scripts/uninstall.ps1` 在 `windows-latest` CI 中实跑覆盖 |
| `mode change changes content fingerprint`、`world writable skill is suspicious` | 2 | Windows 无 POSIX mode 位；权限审计在 Windows 走 `src/core/acl.ts`（`icacls`） |
| `unreadable subdirectory causes partial scan WARN` | 1 | `chmod 000` 在 Windows 不产生拒绝访问 |
| `treats unsupported entries as copy failures` | 1 | 依赖 POSIX `mkfifo` |
| `runProcess maps a fatal signal to a negative exit code` | 1 | Windows 无 POSIX 信号与负退出码语义；进程树终止已由 `taskkill /T /F` 真实子进程单测覆盖 |

夹具侧已统一跨平台：`PATH` 拼接使用平台分隔符、`/bin/sh` 子进程改为 bun 脚本、隔离 HOME 同时设置 `USERPROFILE`、TOML 夹具使用字面量字符串、`file:///` 断言使用 `pathToFileURL`、符号链接目标与黄金语料均完成路径/CRLF 归一化。

## 后续可选增强

- 在 Windows 侧引入 ConPTY 自动化验证 Ink 工作台交互与键位；
- 如未来提供商业发布，可补充 Windows Authenticode 签名流程。
