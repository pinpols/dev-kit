#!/usr/bin/env bash
# DevKit 一键安装脚本（macOS / Linux）：
#   curl -fsSL https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.sh | bash
# 传参示例（自定义前缀或强制备份覆盖）：
#   curl -fsSL ... | bash -s -- --prefix "$HOME/.local/bin" --force
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

repo="${DEVKIT_REPO:-https://github.com/pinpols/devkit.git}"
ref="${DEVKIT_REF:-main}"

if ! command -v git >/dev/null 2>&1; then
  echo "✖ 未检测到 git。" >&2
  if [ "$(uname -s)" = "Darwin" ]; then
    echo "建议先运行以下命令安装后重试：" >&2
    echo "  xcode-select --install" >&2
  else
    echo "建议先安装 git（例如 sudo apt-get install -y git）后重试。" >&2
  fi
  exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "✖ 未检测到 bun。" >&2
  echo "建议先运行以下命令安装 Bun 后重试：" >&2
  echo '  curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.5"' >&2
  exit 1
fi

workdir="$(mktemp -d "${TMPDIR:-/tmp}/devkit-install.XXXXXX")"
trap 'rm -rf "$workdir"' EXIT

echo "正在获取 DevKit (${ref})..."
git clone --depth 1 --branch "$ref" "$repo" "$workdir/devkit" >/dev/null

cd "$workdir/devkit"
bash scripts/install.sh --build "$@"
