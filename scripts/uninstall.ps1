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

# Thin wrapper: delegate all isolation safety verification to TypeScript (`devctl storage purge-check`)
# BEFORE any binary/manifest/data deletion happens (zero side effects on refusal).
function Invoke-TsPurgeCheck([string]$DataDirPath) {
  if (-not (Test-Path -LiteralPath $DataDirPath)) { return $true }
  if (Test-ReparsePoint $DataDirPath) { return $true }
  if ((-not $Preserved) -and ($ToRemove.Count -gt 0) -and (Test-Path -LiteralPath $Target)) {
    & $Target storage purge-check --data-dir $DataDirPath | Out-Host
    return ($LASTEXITCODE -eq 0)
  }
  $RepoRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { "" }
  $MainTs = if ($RepoRoot) { Join-Path $RepoRoot "src\main.ts" } else { "" }
  if ($MainTs -and (Test-Path -LiteralPath $MainTs) -and (Get-Command bun -ErrorAction SilentlyContinue)) {
    & bun run $MainTs storage purge-check --data-dir $DataDirPath | Out-Host
    return ($LASTEXITCODE -eq 0)
  }
  if (Get-Command devctl -ErrorAction SilentlyContinue) {
    & devctl storage purge-check --data-dir $DataDirPath | Out-Host
    return ($LASTEXITCODE -eq 0)
  }
  Write-Host "拒绝清理用户数据：未找到可信的 devctl 核验入口，无法确认 ${DataDirPath} 是否存在未恢复的隔离资产（已保留全部文件）。" -ForegroundColor Red
  return $false
}

# Pre-flight -Purge validation BEFORE deleting devctl.exe or .devkit-manifest (R5-02: zero side effects).
if ($Purge) {
  $UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
  if (-not $UserHome -or $UserHome.Length -le 3) {
    Write-Host "拒绝清理：HOME 无效（${UserHome}）。" -ForegroundColor Red
    exit 3
  }
  $CfgDir = Join-Path $UserHome ".config\devkit"
  $CacheDir = Join-Path $UserHome ".cache\devkit"
  $DataDir = Join-Path $UserHome ".local\share\devkit"
  if (-not (Invoke-TsPurgeCheck $DataDir)) {
    exit 3
  }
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

if ($Purge) {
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
