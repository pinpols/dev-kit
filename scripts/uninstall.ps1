# Uninstall the devctl.exe entry installed by scripts/install.ps1 (mirror of scripts/uninstall.sh).
#
# Only removes files recorded in $Prefix\.devkit-manifest whose current
# SHA-256 still matches; anything else is left alone. With -Restore, restores
# the newest devctl.exe.bak.* file, refusing to overwrite an existing entry
# whose ownership cannot be proven (P0-02 conflict protection).
#
# With -Purge -Yes (or -Purge -DryRun to preview), also removes DevKit
# config/cache/data under $HOME while preserving any non-empty quarantine\.
#
# Usage: pwsh -File scripts/uninstall.ps1 [-DryRun] [-Restore] [-Purge] [-Yes] [-Prefix DIR]
param(
  [switch]$DryRun,
  [switch]$Restore,
  [switch]$Purge,
  [switch]$Yes,
  [string]$Prefix = ""
)

$ErrorActionPreference = "Stop"

if ($Purge -and (-not $DryRun) -and (-not $Yes)) {
  Write-Host "拒绝清理用户数据：-Purge 需要显式传入 -Yes 确认（可先执行 -Purge -DryRun 预演）。" -ForegroundColor Red
  exit 2
}

if (-not $Prefix) {
  $Prefix = if ($env:DEVKIT_PREFIX) { $env:DEVKIT_PREFIX } else { Join-Path $HOME ".local\bin" }
}
if (Test-Path $Prefix) {
  $Prefix = (Resolve-Path $Prefix).Path
}

function Test-ReparsePoint($p) {
  if (-not (Test-Path -LiteralPath $p)) { return $false }
  $item = Get-Item -LiteralPath $p -Force
  return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Remove-SafeDir($d) {
  if (-not (Test-Path -LiteralPath $d)) { return }
  if (Test-ReparsePoint $d) {
    Write-Host "跳过（符号链接，不自动清理）: $d" -ForegroundColor Yellow
    return
  }
  if ($DryRun) {
    Write-Host "将清理目录: $d"
  } else {
    Remove-Item -LiteralPath $d -Recurse -Force
    Write-Host "已清理目录: $d"
  }
}

$Manifest = Join-Path $Prefix ".devkit-manifest"
$Target = Join-Path $Prefix "devctl.exe"
$Latest = $null

if ($Restore) {
  $Backups = @(
    Get-ChildItem -Path $Prefix -Filter "devctl.exe.bak.*" -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTimeUtc -Descending
  )
  if ($Backups.Count -eq 0) {
    Write-Host "没有可恢复的备份 ($Prefix\devctl.exe.bak.*)，已中止恢复。" -ForegroundColor Red
    exit 1
  }
  $Latest = $Backups[0].FullName
}

$Removed = $false
$Preserved = $false
$TargetOwned = $false
$ToRemove = @()

if (Test-Path $Manifest) {
  foreach ($Line in (Get-Content $Manifest)) {
    if ($Line -notmatch '^([0-9a-fA-F]{64})\s+(.+)$') { continue }
    $Sum = $Matches[1].ToLowerInvariant()
    $EntryPath = $Matches[2].Trim()
    if (-not (Test-Path $EntryPath)) {
      Write-Host "跳过（不存在）: $EntryPath"
      continue
    }
    $Item = Get-Item -LiteralPath $EntryPath -Force
    if ($Item.PSIsContainer) {
      Write-Host "保留（非普通文件）: $EntryPath" -ForegroundColor Yellow
      $Preserved = $true
      continue
    }
    $Current = (Get-FileHash -Algorithm SHA256 $EntryPath).Hash.ToLowerInvariant()
    if ($Current -ne $Sum) {
      Write-Host "保留（校验和已变化，非本项目当前安装）: $EntryPath" -ForegroundColor Yellow
      $Preserved = $true
      continue
    }
    if ($EntryPath -eq $Target) {
      $TargetOwned = $true
    }
    $ToRemove += $EntryPath
  }
} else {
  Write-Host "未找到 $Manifest，跳过入口删除。" -ForegroundColor Yellow
}

if ($Restore -and (Test-Path $Target) -and (-not $TargetOwned)) {
  Write-Host "拒绝恢复：目标已存在且无法证明归属: $Target（保留现有入口、清单与备份）" -ForegroundColor Red
  exit 3
}

foreach ($EntryPath in $ToRemove) {
  if ($DryRun) {
    Write-Host "将删除: $EntryPath"
  } else {
    Remove-Item -LiteralPath $EntryPath -Force
    Write-Host "已删除: $EntryPath"
  }
  $Removed = $true
}

if ((Test-Path $Manifest) -and (-not $Preserved) -and (-not $DryRun)) {
  Remove-Item -LiteralPath $Manifest -Force
}

if ($Restore) {
  if ($DryRun) {
    Write-Host "将恢复: $Latest -> $Target"
  } else {
    if (Test-Path $Target) {
      Write-Host "拒绝恢复：目标仍存在: $Target（保留现有入口与备份）" -ForegroundColor Red
      exit 3
    }
    Move-Item -LiteralPath $Latest -Destination $Target
    Write-Host "已恢复: $Target <- $Latest"
  }
}

function Get-AppliedIsolationCount([string]$DbPath) {
  if (Get-Command sqlite3 -ErrorAction SilentlyContinue) {
    $out = & sqlite3 -readonly $DbPath "SELECT CASE WHEN EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='isolation_records') THEN (SELECT count(*) FROM isolation_records WHERE status='APPLIED') ELSE 0 END;" 2>$null
    if ($LASTEXITCODE -eq 0 -and ($out -match '^\d+$')) { return [int]$out }
    return -1
  }
  if (Get-Command bun -ErrorAction SilentlyContinue) {
    $script = @'
import { Database } from "bun:sqlite";
const db = new Database(process.argv[1], { readonly: true });
try {
  const has = db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='isolation_records'").get();
  if (!has) { console.log(0); }
  else {
    const row = db.query("SELECT count(*) AS c FROM isolation_records WHERE status='APPLIED'").get();
    console.log(row ? row.c : 0);
  }
} finally { db.close(); }
'@
    $out = & bun -e $script $DbPath 2>$null
    if ($LASTEXITCODE -eq 0 -and ($out -match '^\d+$')) { return [int]$out }
    return -1
  }
  $pyCmd = if (Get-Command python3 -ErrorAction SilentlyContinue) { "python3" } elseif (Get-Command python -ErrorAction SilentlyContinue) { "python" } else { $null }
  if ($pyCmd) {
    $pyCode = 'import sqlite3, sys; con = sqlite3.connect(sys.argv[1]); cur = con.execute("SELECT 1 FROM sqlite_master WHERE type=''table'' AND name=''isolation_records''"); print(0 if not cur.fetchone() else con.execute("SELECT count(*) FROM isolation_records WHERE status=''APPLIED''").fetchone()[0]); con.close()'
    $out = & $pyCmd -c $pyCode $DbPath 2>$null
    if ($LASTEXITCODE -eq 0 -and ($out -match '^\d+$')) { return [int]$out }
    return -1
  }
  return -1
}

function Test-PurgeIsolationSafe([string]$DataDirPath) {
  if (-not (Test-Path -LiteralPath $DataDirPath)) { return $true }
  if (Test-ReparsePoint $DataDirPath) { return $true }
  try {
    $null = Get-ChildItem -LiteralPath $DataDirPath -Force -ErrorAction Stop
  } catch {
    Write-Host "拒绝清理用户数据：无法读取数据目录（${DataDirPath}），无法确认是否存在已隔离资产。" -ForegroundColor Red
    return $false
  }

  $QuarantineDir = Join-Path $DataDirPath "quarantine"
  if (Test-Path -LiteralPath $QuarantineDir) {
    try {
      $qItems = @(Get-ChildItem -LiteralPath $QuarantineDir -Force -ErrorAction Stop)
    } catch {
      Write-Host "拒绝清理用户数据：无法读取隔离目录（${QuarantineDir}），请修复权限或先恢复后再清理。" -ForegroundColor Red
      return $false
    }
    if ($qItems.Count -gt 0) {
      Write-Host "拒绝清理用户数据：检测到非空隔离区（${QuarantineDir}），为保证可恢复性已保留数据目录与 devkit.db；请先执行 devctl skills isolate restore。" -ForegroundColor Red
      return $false
    }
  }

  $DbPath = Join-Path $DataDirPath "devkit.db"
  $DbVerified = $false
  if (Test-Path -LiteralPath $DbPath) {
    $appliedCount = Get-AppliedIsolationCount $DbPath
    if ($appliedCount -lt 0) {
      Write-Host "拒绝清理用户数据：无法校验隔离数据库（${DbPath}），无法确认是否存在已隔离资产（已保留数据目录与数据库）。" -ForegroundColor Red
      return $false
    }
    if ($appliedCount -gt 0) {
      Write-Host "拒绝清理用户数据：数据库存在 ${appliedCount} 条 APPLIED 隔离记录（可能位于默认或自定义隔离目录），已保留数据目录与 devkit.db；请先执行 devctl skills isolate restore。" -ForegroundColor Red
      return $false
    }
    $DbVerified = $true
  }

  $PlansDir = Join-Path $DataDirPath "isolation-plans"
  if ((-not $DbVerified) -and (Test-Path -LiteralPath $PlansDir)) {
    try {
      $planFiles = @(Get-ChildItem -LiteralPath $PlansDir -Filter "*.json" -Force -ErrorAction Stop)
    } catch {
      Write-Host "拒绝清理用户数据：无法读取隔离计划目录（${PlansDir}），无法确认是否存在已隔离资产。" -ForegroundColor Red
      return $false
    }
    foreach ($pf in $planFiles) {
      try {
        $raw = Get-Content -LiteralPath $pf.FullName -Raw -ErrorAction Stop
      } catch {
        Write-Host "拒绝清理用户数据：无法读取隔离计划（$($pf.FullName)），无法确认隔离状态。" -ForegroundColor Red
        return $false
      }
      if ($raw -match '"status"\s*:\s*"APPLIED"') {
        Write-Host "拒绝清理用户数据：检测到 APPLIED 状态的隔离计划（$($pf.FullName)，可能含自定义隔离目录），已保留数据目录；请先恢复或手动确认。" -ForegroundColor Red
        return $false
      }
    }
  }

  return $true
}

if ($Purge) {
  $UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
  if (-not $UserHome -or $UserHome.Length -le 3) {
    Write-Host "拒绝清理：HOME 无效（$UserHome）。" -ForegroundColor Red
    exit 3
  }
  $CfgDir = Join-Path $UserHome ".config\devkit"
  $CacheDir = Join-Path $UserHome ".cache\devkit"
  $DataDir = Join-Path $UserHome ".local\share\devkit"

  if (-not (Test-PurgeIsolationSafe $DataDir)) {
    exit 3
  }

  Remove-SafeDir $CfgDir
  Remove-SafeDir $CacheDir
  Remove-SafeDir $DataDir
} elseif ($Removed -and (-not $Restore) -and (-not $DryRun)) {
  $UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
  $AnyData = (Test-Path (Join-Path $UserHome ".config\devkit")) -or
    (Test-Path (Join-Path $UserHome ".local\share\devkit")) -or
    (Test-Path (Join-Path $UserHome ".cache\devkit"))
  if ($AnyData) {
    Write-Host "提示：已保留用户数据（.config\devkit、.local\share\devkit、.cache\devkit）；如需一并清理请追加 -Purge -Yes。"
  }
}

if ((-not $Removed) -and (-not $Restore) -and (-not $Purge)) {
  Write-Host "没有需要处理的入口。"
}
