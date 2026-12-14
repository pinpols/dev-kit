#!/bin/bash
# Uninstall the devctl entry installed by scripts/install.sh.
#
# Only removes files recorded in $PREFIX/.devkit-manifest whose current
# checksum still matches; anything else is left alone and reported. Restores a
# *.bak.* file when --restore is given, refusing to overwrite an existing entry
# whose ownership cannot be proven (rollback rehearsal, design §17.9).
#
# Usage: scripts/uninstall.sh [--dry-run] [--restore] [--prefix DIR]
set -eu

prefix="${DEVKIT_PREFIX:-$HOME/.local/bin}"
dry=0
restore=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --restore) restore=1 ;;
    --prefix) shift; prefix="$1" ;;
    -h|--help)
      sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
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

manifest="$prefix/.devkit-manifest"
target="$prefix/devctl"
latest=""

if [ "$restore" -eq 1 ]; then
  latest="$(ls -1t "$prefix"/devctl.bak.* 2>/dev/null | head -n 1 || true)"
  if [ -z "$latest" ]; then
    echo "没有可恢复的备份 ($prefix/devctl.bak.*)，已中止恢复。" >&2
    exit 1
  fi
fi

removed=0
preserved=0
target_owned=0
to_remove=()

if [ -f "$manifest" ]; then
  while read -r sum path; do
    [ -n "${path:-}" ] || continue
    if [ ! -e "$path" ] && [ ! -L "$path" ]; then
      echo "跳过（不存在）: $path"
      continue
    fi
    if [ ! -f "$path" ] && [ ! -L "$path" ]; then
      echo "保留（非普通文件）: $path" >&2
      preserved=1
      continue
    fi
    current="$(sha256_of "$path")"
    if [ "$current" != "$sum" ]; then
      echo "保留（校验和已变化，非本项目当前安装）: $path" >&2
      preserved=1
      continue
    fi
    if [ "$path" = "$target" ]; then
      target_owned=1
    fi
    to_remove+=("$path")
  done < "$manifest"
else
  echo "未找到 ${manifest}，跳过删除。" >&2
fi

if [ "$restore" -eq 1 ]; then
  if { [ -e "$target" ] || [ -L "$target" ]; } && [ "$target_owned" -eq 0 ]; then
    echo "拒绝恢复：目标已存在且无法证明归属: $target（保留现有入口、清单与备份）" >&2
    exit 3
  fi
fi

for path in "${to_remove[@]+"${to_remove[@]}"}"; do
  if [ "$dry" -eq 1 ]; then
    echo "将删除: $path"
  else
    rm -f "$path"
    echo "已删除: $path"
  fi
  removed=1
done

if [ -f "$manifest" ] && [ "$preserved" -eq 0 ] && [ "$dry" -eq 0 ]; then
  rm -f "$manifest"
fi

if [ "$restore" -eq 1 ]; then
  if [ "$dry" -eq 1 ]; then
    echo "将恢复: $latest -> $target"
  else
    if [ -e "$target" ] || [ -L "$target" ]; then
      echo "拒绝恢复：目标仍存在: $target（保留现有入口与备份）" >&2
      exit 3
    fi
    mv "$latest" "$target"
    echo "已恢复: $target <- $latest"
  fi
fi

if [ "$removed" -eq 0 ] && [ "$restore" -eq 0 ]; then
  echo "没有需要处理的入口。"
fi
