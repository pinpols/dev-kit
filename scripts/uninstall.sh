#!/bin/bash
# Uninstall the devctl entry installed by scripts/install.sh.
#
# Only removes files recorded in $PREFIX/.devkit-manifest whose current
# checksum still matches; anything else is left alone and reported. Restores a
# *.bak.* file when --restore is given, refusing to overwrite an existing entry
# whose ownership cannot be proven (rollback rehearsal, design §17.9).
#
# With --purge --yes (or --purge --dry-run to preview), also removes DevKit
# config/cache/data under $HOME while preserving any non-empty quarantine/.
#
# Usage: scripts/uninstall.sh [--dry-run] [--restore] [--purge] [--yes] [--prefix DIR]
set -eu

prefix="${DEVKIT_PREFIX:-$HOME/.local/bin}"
dry=0
restore=0
purge=0
yes=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --restore) restore=1 ;;
    --purge) purge=1 ;;
    --yes) yes=1 ;;
    --prefix) shift; prefix="$1" ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done

if [ "$purge" -eq 1 ] && [ "$dry" -eq 0 ] && [ "$yes" -eq 0 ]; then
  echo "拒绝清理用户数据：--purge 需要显式传入 --yes 确认（可先执行 --purge --dry-run 预演）。" >&2
  exit 2
fi

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

dir_non_empty() {
  [ -d "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null || true)" ]
}

remove_safe_dir() {
  local d="$1"
  if [ ! -e "$d" ] && [ ! -L "$d" ]; then
    return 0
  fi
  if [ -L "$d" ]; then
    echo "跳过（符号链接，不自动清理）: $d" >&2
    return 0
  fi
  if [ "$dry" -eq 1 ]; then
    echo "将清理目录: $d"
  else
    rm -rf "$d"
    echo "已清理目录: $d"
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
  echo "未找到 ${manifest}，跳过入口删除。" >&2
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

if [ "$purge" -eq 1 ]; then
  if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ]; then
    echo "拒绝清理：HOME 无效（${HOME:-<empty>}）。" >&2
    exit 3
  fi
  cfg_dir="$HOME/.config/devkit"
  cache_dir="$HOME/.cache/devkit"
  data_dir="$HOME/.local/share/devkit"

  remove_safe_dir "$cfg_dir"
  remove_safe_dir "$cache_dir"

  if [ -L "$data_dir" ]; then
    echo "跳过（符号链接，不自动清理）: $data_dir" >&2
  elif [ -d "$data_dir" ]; then
    if dir_non_empty "$data_dir/quarantine"; then
      echo "保留隔离区与计划（含已隔离资产，请先 restore 或确认后再手动删除）: $data_dir/quarantine" >&2
      for entry in "$data_dir"/* "$data_dir"/.*; do
        base="$(basename "$entry")"
        case "$base" in
          .|..|quarantine|isolation-plans) continue ;;
        esac
        [ -e "$entry" ] || [ -L "$entry" ] || continue
        if [ -L "$entry" ]; then
          echo "跳过（符号链接）: $entry" >&2
          continue
        fi
        if [ "$dry" -eq 1 ]; then
          echo "将清理: $entry"
        else
          rm -rf "$entry"
          echo "已清理: $entry"
        fi
      done
    else
      remove_safe_dir "$data_dir"
    fi
  fi
elif [ "$removed" -eq 1 ] && [ "$restore" -eq 0 ] && [ "$dry" -eq 0 ]; then
  if [ -d "${HOME:-}/.config/devkit" ] || [ -d "${HOME:-}/.local/share/devkit" ] || [ -d "${HOME:-}/.cache/devkit" ]; then
    echo "提示：已保留用户数据（~/.config/devkit、~/.local/share/devkit、~/.cache/devkit）；如需一并清理请追加 --purge --yes。"
  fi
fi

if [ "$removed" -eq 0 ] && [ "$restore" -eq 0 ] && [ "$purge" -eq 0 ]; then
  echo "没有需要处理的入口。"
fi
