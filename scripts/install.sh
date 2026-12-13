#!/bin/bash
# Install the compiled single-file devctl (design §17.5, §17.9).
#
# - Builds dist/devctl with Bun when missing (or when --build is passed).
# - Idempotent: identical binary is left untouched.
# - Refuses to overwrite a same-name command that this project does not own;
#   the existing file is backed up first, never silently replaced.
# - Records ownership in $PREFIX/.devkit-manifest so uninstall.sh only removes
#   files this project installed.
#
# Usage: scripts/install.sh [--build] [--force] [--prefix DIR]
# Default prefix: ${DEVKIT_PREFIX:-$HOME/.local/bin}
set -eu

cd "$(dirname "$0")/.."

build=0
force=0
prefix="${DEVKIT_PREFIX:-$HOME/.local/bin}"

while [ $# -gt 0 ]; do
  case "$1" in
    --build) build=1 ;;
    --force) force=1 ;;
    --prefix) shift; prefix="$1" ;;
    -h|--help)
      sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done

want="$(tr -d '[:space:]' < .bun-version)"
export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
have="$(bun --version 2>/dev/null || true)"
if [ "$have" != "$want" ]; then
  echo "✖ 需要 Bun ${want}（当前: ${have:-未安装}）。" >&2
  echo "建议运行以下命令安装匹配版本后重试：" >&2
  echo "  curl -fsSL https://bun.sh/install | bash -s \"bun-v${want}\"" >&2
  exit 1
fi

binary="dist/devctl"
if [ "$build" -eq 1 ] || [ ! -x "$binary" ]; then
  if [ ! -d node_modules ]; then
    bun install --frozen-lockfile
  fi
  bun run build
fi

mkdir -p "$prefix"
target="$prefix/devctl"
manifest="$prefix/.devkit-manifest"
new_sha="$(shasum -a 256 "$binary" | awk '{print $1}')"

owned=0
if [ -f "$manifest" ] && [ -f "$target" ]; then
  recorded="$(awk -v f="$target" '$2 == f {print $1}' "$manifest" || true)"
  if [ -n "$recorded" ] && [ "$(shasum -a 256 "$target" | awk '{print $1}')" = "$recorded" ]; then
    owned=1
  fi
fi

if [ -e "$target" ] && [ "$owned" -eq 0 ]; then
  backup="$target.bak.$(date +%Y%m%d-%H%M%S)"
  if [ "$force" -eq 0 ]; then
    echo "检测到同名命令 $target 并非本项目安装，未覆盖。" >&2
    echo "确认可替换后重试并加 --force；届时旧文件备份到 ${backup}。" >&2
    exit 3
  fi
  cp -p "$target" "$backup"
  echo "已备份同名命令到 $backup" >&2
fi

if [ "$owned" -eq 1 ] && [ "$(shasum -a 256 "$target" | awk '{print $1}')" = "$new_sha" ]; then
  echo "已是最新: $target ($new_sha)"
  printf '%s  %s\n' "$new_sha" "$target" > "$manifest"
  exit 0
fi

tmp_target="$prefix/.devctl.tmp.$$"
cp "$binary" "$tmp_target"
chmod 0755 "$tmp_target"
mv -f "$tmp_target" "$target"
printf '%s  %s\n' "$new_sha" "$target" > "$manifest"
echo "✓ 已安装 $target ($new_sha)"
case ":${PATH}:" in
  *":${prefix}:"*)
    echo "直接运行 devctl 即可开始使用（卸载：scripts/uninstall.sh --prefix '${prefix}'）。" ;;
  *)
    shell_rc="$HOME/.zshrc"
    if [ "${SHELL:-}" = "/bin/bash" ] || [ "${SHELL:-}" = "/usr/bin/bash" ]; then
      shell_rc="$HOME/.bashrc"
    fi
    echo "检测到 ${prefix} 尚未加入 PATH，建议执行："
    echo "  echo 'export PATH=\"${prefix}:\$PATH\"' >> ${shell_rc} && source ${shell_rc}" ;;
esac
