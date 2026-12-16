# Uninstall the devctl.exe entry installed by scripts/install.ps1 (mirror of scripts/uninstall.sh).
#
# Only removes files recorded in $Prefix\.devkit-manifest whose current
# SHA-256 still matches; anything else is left alone. With -Restore, restores
# the newest devctl.exe.bak.* file, refusing to overwrite an existing entry
# whose ownership cannot be proven (P0-02 conflict protection).
#
# Usage: pwsh -File scripts/uninstall.ps1 [-DryRun] [-Restore] [-Prefix DIR]
param(
  [switch]$DryRun,
  [switch]$Restore,
  [string]$Prefix = ""
)

$ErrorActionPreference = "Stop"

if (-not $Prefix) {
  $Prefix = if ($env:DEVKIT_PREFIX) { $env:DEVKIT_PREFIX } else { Join-Path $HOME ".local\bin" }
}
if (Test-Path $Prefix) {
  $Prefix = (Resolve-Path $Prefix).Path
}

$Manifest = Join-Path $Prefix ".devkit-manifest"
$Target = Join-Path $Prefix "devctl.exe"
$Latest = $null

if ($Restore) {
  $Backups = Get-ChildItem -Path $Prefix -Filter "devctl.exe.bak.*" -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTimeUtc -Descending
  if (-not $Backups -or $Backups.Count -eq 0) {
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
  Write-Host "未找到 $Manifest，跳过删除。" -ForegroundColor Yellow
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

if ((-not $Removed) -and (-not $Restore)) {
  Write-Host "没有需要处理的入口。"
}
