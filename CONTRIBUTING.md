# 参与贡献（Contributing）

感谢你关注 **DevKit (`devctl`)**！提交变更前请先阅读 [AGENTS.md](AGENTS.md) 与 [编码与分层边界规范](docs/coding-standards.md)。

## 开发环境

- **Bun 1.4.5**（固定于 `.bun-version` 与 `packageManager`）
- 零第三方核心运行时依赖（交互 TTY 工作台仅按需加载 `react` + `ink`）

## 分支与提交规范

1. 从 `main` 切出短期语义分支（如 `feat/...`、`fix/...`、`docs/...`、`ci/...`），不要直接向 `main` 推送；
2. 可选安装零依赖本地 pre-commit hook（lint + 暂存区防泄露）：

```sh
scripts/install-hooks.sh
```

3. 提交信息遵循 Conventional Commits（`feat:` / `fix:` / `refactor:` / `docs:` / `ci:` / `chore:`）。

## 提交前本地全量门禁

```sh
bun install --frozen-lockfile
bun run typecheck && bun run lint && bun test
GOLDEN_ALL=1 bun test test/golden.test.ts
bun run golden:check
bun run test:coverage
bun run bench:ci
```

## 安全与开源协议

- 安全漏洞请遵循 [.github/SECURITY.md](.github/SECURITY.md) 私下报告；
- 本项目基于 [Apache-2.0](LICENSE) 发布（第三方组件归属见 [NOTICE](NOTICE)）。新增任何运行时依赖须先经讨论并确认与 Apache-2.0 兼容。
