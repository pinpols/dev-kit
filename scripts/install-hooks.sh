#!/bin/bash
# Install or uninstall a lightweight, zero-dependency local git pre-commit hook
# that runs Biome lint and DevKit's offline staged-secret check before commit.
#
# Usage: scripts/install-hooks.sh [--uninstall]
set -eu

cd "$(dirname "$0")/.."

hook_dir="$(git rev-parse --git-path hooks)"
hook_file="${hook_dir}/pre-commit"
marker="# devkit-managed-pre-commit"

if [ "${1:-}" = "--uninstall" ]; then
  if [ -f "$hook_file" ] && grep -q "$marker" "$hook_file"; then
    rm -f "$hook_file"
    echo "✓ 已移除 DevKit pre-commit hook: $hook_file"
  else
    echo "跳过：未发现由 DevKit 管理的 pre-commit hook。"
  fi
  exit 0
fi

if [ -n "${1:-}" ]; then
  echo "未知参数: $1（仅支持 --uninstall）" >&2
  exit 2
fi

if [ -e "$hook_file" ] && ! grep -q "$marker" "$hook_file"; then
  echo "检测到已有第三方 pre-commit hook ($hook_file)，已拒绝覆盖。" >&2
  exit 3
fi

mkdir -p "$hook_dir"
cat > "$hook_file" <<'EOF'
#!/bin/bash
# devkit-managed-pre-commit
set -eu

if command -v bun >/dev/null 2>&1; then
  bun run lint
fi

if command -v devctl >/dev/null 2>&1; then
  devctl security staged --root .
elif command -v bun >/dev/null 2>&1 && [ -f src/main.ts ]; then
  bun run src/main.ts security staged --root .
fi
EOF

chmod 0755 "$hook_file"
echo "✓ 已安装本地 pre-commit hook: $hook_file"
