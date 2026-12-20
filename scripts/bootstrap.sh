#!/usr/bin/env bash
# DevKit 一键安装脚本（macOS / Linux）：
#   curl -fsSL https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/bootstrap.sh | bash
# 优先从 GitHub Release 下载预编译单文件并校验 SHA-256（免装 Bun/Git）；
# 若尚无对应 Release 产物或指定 --from-source，自动回退为源码编译安装。
#
# 传参示例：
#   curl -fsSL ... | bash -s -- --prefix "$HOME/.local/bin" --force
#   curl -fsSL ... | bash -s -- --version v0.1.0
#   curl -fsSL ... | bash -s -- --from-source
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

repo="${DEVKIT_REPO:-https://github.com/pinpols/dev-kit.git}"
slug="${DEVKIT_REPO_SLUG:-pinpols/dev-kit}"
ref="${DEVKIT_REF:-main}"
prefix="${DEVKIT_PREFIX:-$HOME/.local/bin}"
force=0
from_source=0
version="${DEVKIT_VERSION:-}"
passthrough=()

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix)
      shift
      prefix="$1"
      passthrough+=(--prefix "$1")
      ;;
    --force)
      force=1
      passthrough+=(--force)
      ;;
    --version)
      shift
      version="$1"
      ;;
    --from-source)
      from_source=1
      ;;
    -h|--help)
      sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      passthrough+=("$1")
      ;;
  esac
  shift
done

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

install_verified_binary() {
  local binary="$1"
  mkdir -p "$prefix"
  local target="$prefix/devctl"
  local manifest="$prefix/.devkit-manifest"
  local new_sha
  new_sha="$(sha256_of "$binary")"

  local owned=0
  if [ -f "$manifest" ] && [ -f "$target" ]; then
    local recorded
    recorded="$(awk -v f="$target" '$2 == f {print $1}' "$manifest" || true)"
    if [ -n "$recorded" ] && [ "$(sha256_of "$target")" = "$recorded" ]; then
      owned=1
    fi
  fi

  if [ -e "$target" ] && [ "$owned" -eq 0 ]; then
    local backup
    backup="$target.bak.$(date +%Y%m%d-%H%M%S)"
    if [ "$force" -eq 0 ]; then
      echo "检测到同名命令 $target 并非本项目安装，未覆盖。" >&2
      echo "确认可替换后重试并加 --force；届时旧文件备份到 ${backup}。" >&2
      exit 3
    fi
    cp -p "$target" "$backup"
    echo "已备份同名命令到 $backup" >&2
  fi

  local tmp_target="$prefix/.devctl.tmp.$$"
  cp "$binary" "$tmp_target"
  chmod 0755 "$tmp_target"
  mv -f "$tmp_target" "$target"
  printf '%s  %s\n' "$new_sha" "$target" > "$manifest"
  echo "✓ 已安装 $target ($new_sha)"
}

workdir="$(mktemp -d "${TMPDIR:-/tmp}/devkit-install.XXXXXX")"
trap 'rm -rf "$workdir"' EXIT

artifact=""
case "$(uname -s):$(uname -m)" in
  Darwin:arm64) artifact="devctl-macos-arm64" ;;
  Linux:x86_64) artifact="devctl-linux-x64" ;;
esac

if [ "$from_source" -eq 0 ] && [ -n "$artifact" ] && command -v curl >/dev/null 2>&1; then
  if [ -n "$version" ]; then
    base_url="https://github.com/${slug}/releases/download/${version}"
  else
    base_url="https://github.com/${slug}/releases/latest/download"
  fi
  echo "正在尝试下载预编译产物 (${artifact})..."
  if curl -fsSL "${base_url}/${artifact}" -o "$workdir/${artifact}" \
    && curl -fsSL "${base_url}/${artifact}.sha256" -o "$workdir/${artifact}.sha256"; then
    expected_sha="$(awk '{print $1}' "$workdir/${artifact}.sha256" | tr -d '[:space:]')"
    actual_sha="$(sha256_of "$workdir/${artifact}")"
    if [ -z "$expected_sha" ] || [ "$actual_sha" != "$expected_sha" ]; then
      echo "✖ 预编译产物 SHA-256 校验失败（期望: ${expected_sha:-空}，实际: ${actual_sha}），已中止安装。" >&2
      exit 1
    fi
    install_verified_binary "$workdir/${artifact}"
    exit 0
  fi
  echo "未获取到预编译 Release 产物，自动回退为源码编译安装..." >&2
fi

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

echo "正在获取 DevKit (${ref})..."
git clone --depth 1 --branch "$ref" "$repo" "$workdir/devkit" >/dev/null

cd "$workdir/devkit"
bash scripts/install.sh --build "${passthrough[@]+"${passthrough[@]}"}"
