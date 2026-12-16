# Install the compiled single-file devctl.exe on Windows (mirror of scripts/install.sh).
#
# - Builds dist\devctl.exe with Bun when missing (or when -Build is passed).
# - Idempotent: identical binary is left untouched.
# - Refuses to overwrite a same-name command that this project does not own;
#   with -Force, backs up the existing file first, never silently replacing it.
# - Records ownership in $Prefix\.devkit-manifest so uninstall.ps1 only removes
#   files this project installed.
#
# Usage: pwsh -File scripts/install.ps1 [-Build] [-Force] [-Prefix DIR]
param(
  [switch]$Build,
  [switch]$Force,
  [string]$Prefix = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $RepoRoot
try {
  if (-not $Prefix) {
    $Prefix = if ($env:DEVKIT_PREFIX) { $env:DEVKIT_PREFIX } else { Join-Path $HOME ".local\bin" }
  }

  $BunBin = Join-Path $HOME ".bun\bin"
  if (Test-Path $BunBin) { $env:PATH = "$BunBin;$env:PATH" }

  $Want = (Get-Content ".bun-version" -Raw).Trim()
  $BunCmd = Get-Command bun -ErrorAction SilentlyContinue
  $Have = if ($BunCmd) { (& bun --version).Trim() } else { "" }
  if ($Have -ne $Want) {
    Write-Error "需要 Bun $Want（当前: $(if ($Have) { $Have } else { '未安装' })）。"
    exit 1
  }

  $Binary = Join-Path $RepoRoot "dist\devctl.exe"
  if ($Build -or (-not (Test-Path $Binary))) {
    if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
      & bun install --frozen-lockfile
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    & bun run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
  if (-not (Test-Path $Binary)) {
    Write-Error "未找到编译产物: $Binary"
    exit 1
  }

  New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
  $Prefix = (Resolve-Path $Prefix).Path
  $Target = Join-Path $Prefix "devctl.exe"
  $Manifest = Join-Path $Prefix ".devkit-manifest"
  $NewSha = (Get-FileHash -Algorithm SHA256 $Binary).Hash.ToLowerInvariant()

  $Owned = $false
  if ((Test-Path $Manifest) -and (Test-Path $Target)) {
    $CurSha = (Get-FileHash -Algorithm SHA256 $Target).Hash.ToLowerInvariant()
    foreach ($Line in (Get-Content $Manifest)) {
      if ($Line -match '^([0-9a-fA-F]{64})\s+(.+)$') {
        if ($Matches[2].Trim() -eq $Target -and $Matches[1].ToLowerInvariant() -eq $CurSha) {
          $Owned = $true
          break
        }
      }
    }
  }

  if ((Test-Path $Target) -and (-not $Owned)) {
    $Backup = "$Target.bak." + (Get-Date -Format "yyyyMMdd-HHmmss")
    if (-not $Force) {
      Write-Host "检测到同名命令 $Target 并非本项目安装，未覆盖。" -ForegroundColor Red
      Write-Host "确认可替换后重试并加 -Force；届时旧文件备份到 $Backup。" -ForegroundColor Yellow
      exit 3
    }
    Copy-Item $Target $Backup -Force
    Write-Host "已备份同名命令到 $Backup" -ForegroundColor Yellow
  }

  if ($Owned -and ((Get-FileHash -Algorithm SHA256 $Target).Hash.ToLowerInvariant() -eq $NewSha)) {
    Write-Host "已是最新: $Target ($NewSha)"
    "$NewSha  $Target" | Set-Content -Encoding UTF8 $Manifest
    exit 0
  }

  $TmpTarget = Join-Path $Prefix (".devctl.tmp." + $PID + ".exe")
  Copy-Item $Binary $TmpTarget -Force
  Move-Item $TmpTarget $Target -Force
  "$NewSha  $Target" | Set-Content -Encoding UTF8 $Manifest
  Write-Host "✓ 已安装 $Target ($NewSha)" -ForegroundColor Green
} finally {
  Pop-Location
}
