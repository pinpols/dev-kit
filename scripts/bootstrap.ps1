# DevKit Windows PowerShell 一键安装脚本：
#   irm https://raw.githubusercontent.com/pinpols/devkit/main/scripts/bootstrap.ps1 | iex
$ErrorActionPreference = "Stop"

$Repo = if ($env:DEVKIT_REPO) { $env:DEVKIT_REPO } else { "https://github.com/pinpols/devkit.git" }
$Ref = if ($env:DEVKIT_REF) { $env:DEVKIT_REF } else { "main" }
$Prefix = if ($env:DEVKIT_PREFIX) { $env:DEVKIT_PREFIX } else { Join-Path $HOME ".local\bin" }

# Ensure common user bin locations are visible to this session
$BunBin = Join-Path $HOME ".bun\bin"
if (Test-Path $BunBin) { $env:PATH = "$BunBin;$env:PATH" }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "✖ 未检测到 git。" -ForegroundColor Red
  Write-Host "建议先运行以下命令安装后重试："
  Write-Host "  winget install --id Git.Git -e"
  exit 1
}

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  Write-Host "✖ 未检测到 bun。" -ForegroundColor Red
  Write-Host "建议先运行以下命令安装 Bun 后重试："
  Write-Host '  powershell -c "irm bun.sh/install.ps1 | iex"'
  exit 1
}

$WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("devkit-install-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

try {
  Write-Host "正在获取 DevKit ($Ref)..."
  $RepoDir = Join-Path $WorkDir "devkit"
  git clone --depth 1 --branch $Ref $Repo $RepoDir | Out-Null

  Push-Location $RepoDir
  try {
    $Want = (Get-Content ".bun-version" -Raw).Trim()
    $Have = (& bun --version).Trim()
    if ($Have -ne $Want) {
      Write-Host "✖ 需要 Bun $Want（当前: $Have）。" -ForegroundColor Red
      Write-Host "建议安装匹配版本后重试："
      Write-Host "  powershell -c `"& { `$env:BUN_VERSION='v$Want'; irm bun.sh/install.ps1 | iex }`""
      exit 1
    }

    & bun install --frozen-lockfile
    & bun run build

    $Binary = Join-Path $RepoDir "dist\devctl.exe"
    if (-not (Test-Path $Binary)) { throw "未找到编译产物: $Binary" }

    New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
    $Target = Join-Path $Prefix "devctl.exe"
    $Manifest = Join-Path $Prefix ".devkit-manifest"
    $NewHash = (Get-FileHash -Algorithm SHA256 $Binary).Hash.ToLowerInvariant()

    $Owned = $false
    if ((Test-Path $Manifest) -and (Test-Path $Target)) {
      $CurHash = (Get-FileHash -Algorithm SHA256 $Target).Hash.ToLowerInvariant()
      $Recorded = (Get-Content $Manifest | Where-Object { $_ -like "*$Target" } | Select-Object -First 1)
      if ($Recorded -and $Recorded.StartsWith($CurHash)) { $Owned = $true }
    }

    if ((Test-Path $Target) -and (-not $Owned)) {
      $Backup = "$Target.bak." + (Get-Date -Format "yyyyMMdd-HHmmss")
      Copy-Item $Target $Backup -Force
      Write-Host "已备份已有同名命令到 $Backup" -ForegroundColor Yellow
    }

    $TmpTarget = Join-Path $Prefix (".devctl.tmp." + $PID + ".exe")
    Copy-Item $Binary $TmpTarget -Force
    Move-Item $TmpTarget $Target -Force
    "$NewHash  $Target" | Set-Content -Encoding UTF8 $Manifest

    Write-Host "✓ 已安装 $Target ($NewHash)" -ForegroundColor Green
    $PathParts = ($env:PATH -split ";") | ForEach-Object { $_.TrimEnd("\") }
    if ($PathParts -contains $Prefix.TrimEnd("\")) {
      Write-Host "直接运行 devctl 即可开始使用。"
    } else {
      Write-Host "检测到 $Prefix 尚未加入用户 PATH，建议执行：" -ForegroundColor Yellow
      Write-Host "  [Environment]::SetEnvironmentVariable('PATH', `"$Prefix;`" + [Environment]::GetEnvironmentVariable('PATH', 'User'), 'User')"
      Write-Host "然后重开 PowerShell 运行 devctl。"
    }
  } finally {
    Pop-Location
  }
} finally {
  Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
}
