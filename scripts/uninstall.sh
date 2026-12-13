#!/bin/bash
# Uninstall the devctl entry installed by scripts/install.sh.
#
# Only removes files recorded in $PREFIX/.devkit-manifest whose current
# checksum still matches; anything else is left alone and reported. Restores a
# *.bak.* file when --restore is given (rollback rehearsal, design §17.9).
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

manifest="$prefix/.devkit-manifest"
removed=0

if [ -f "$manifest" ]; then
  while read -r sum path; do
    [ -n "${path:-}" ] || continue
    if [ ! -e "$path" ]; then
      echo "跳过（不存在）: $path"
      continue
    fi
    current="$(shasum -a 256 "$path" | awk '{print $1}')"
    if [ "$current" != "$sum" ]; then
      echo "保留（校验和已变化，非本项目当前安装）: $path" >&2
      continue
    fi
    if [ "$dry" -eq 1 ]; then
      echo "将删除: $path"
    else
      rm -f "$path"
      echo "已删除: $path"
    fi
    removed=1
  done < "$manifest"
  if [ "$dry" -eq 0 ]; then rm -f "$manifest"; fi
else
  echo "未找到 ${manifest}，跳过删除。" >&2
fi

if [ "$restore" -eq 1 ]; then
  latest="$(ls -1t "$prefix"/devctl.bak.* 2>/dev/null | head -n 1 || true)"
  if [ -n "$latest" ]; then
    if [ "$dry" -eq 1 ]; then
      echo "将恢复: $latest -> $prefix/devctl"
    else
      mv "$latest" "$prefix/devctl"
      echo "已恢复: $prefix/devctl <- $latest"
    fi
  else
    echo "没有可恢复的备份 ($prefix/devctl.bak.*)。" >&2
  fi
fi

if [ "$removed" -eq 0 ] && [ "$restore" -eq 0 ]; then
  echo "没有需要处理的入口。"
fi
