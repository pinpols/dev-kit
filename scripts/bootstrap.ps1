# DevKit Windows PowerShell 一键安装脚本：
#   irm https://raw.githubusercontent.com/pinpols/dev-kit/main/scripts/bootstrap.ps1 | iex
# 优先从 GitHub Release 下载预编译 devctl-windows-x64.exe 并校验 SHA-256（免装 Bun/Git）；
# 若尚无对应 Release 产物或设置 DEVKIT_FROM_SOURCE=1，自动回退为源码编译安装。
$ErrorActionPreference = "Stop"

$Repo = if ($env:DEVKIT_REPO) { $env:DEVKIT_REPO } else { "https://github.com/pinpols/dev-kit.git" }
$Slug = if ($env:DEVKIT_REPO_SLUG) { $env:DEVKIT_REPO_SLUG } else { "pinpols/dev-kit" }
$Ref = if ($env:DEVKIT_REF) { $env:DEVKIT_REF } else { "main" }
$Version = if ($env:DEVKIT_VERSION) { $env:DEVKIT_VERSION } else { "" }
$Prefix = if ($env:DEVKIT_PREFIX) { $env:DEVKIT_PREFIX } else { Join-Path $HOME ".local\bin" }
$FromSource = ($env:DEVKIT_FROM_SOURCE -eq "1")
$Force = ($env:DEVKIT_FORCE -eq "1")

function Get-Sha256($Path) {
  (Get-FileHash -Algorithm SHA256 $Path).Hash.ToLowerInvariant()
}

function Install-VerifiedBinary($BinaryPath) {
  New-Item -ItemType Directory -Path $Prefix -Force | Out-Null
  $Target = Join-Path $Prefix "devctl.exe"
  $Manifest = Join-Path $Prefix ".devkit-manifest"
  $NewHash = Get-Sha256 $BinaryPath

  $Owned = $false
  if ((Test-Path $Manifest) -and (Test-Path $Target)) {
    $CurHash = Get-Sha256 $Target
    $Recorded = (Get-Content $Manifest | Where-Object { $_ -like "*$Target" } | Select-Object -First 1)
    if ($Recorded -and $Recorded.StartsWith($CurHash)) { $Owned = $true }
  }

  if ((Test-Path $Target) -and (-not $Owned)) {
    $Backup = "$Target.bak." + (Get-Date -Format "yyyyMMdd-HHmmss")
    if (-not $Force) {
      Write-Host "检测到同名命令 $Target 并非本项目安装，未覆盖。" -ForegroundColor Yellow
      Write-Host "确认可替换后请设置 `$env:DEVKIT_FORCE='1' 重试；届时旧文件备份到 $Backup。"
      exit 3
    }
    Copy-Item $Target $Backup -Force
    Write-Host "已备份已有同名命令到 $Backup" -ForegroundColor Yellow
  }

  $TmpTarget = Join-Path $Prefix (".devctl.tmp." + $PID + ".exe")
  Copy-Item $BinaryPath $TmpTarget -Force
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
}

$WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("devkit-install-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

try {
  if (-not $FromSource) {
    $Artifact = "devctl-windows-x64.exe"
    $BaseUrl = if ($Version) {
      "https://github.com/$Slug/releases/download/$Version"
    } else {
      "https://github.com/$Slug/releases/latest/download"
    }
    $BinOut = Join-Path $WorkDir $Artifact
    $ShaOut = Join-Path $WorkDir "$Artifact.sha256"
    Write-Host "正在尝试下载预编译产物 ($Artifact)..."
    try {
      Invoke-WebRequest -Uri "$BaseUrl/$Artifact" -OutFile $BinOut -UseBasicParsing
      Invoke-WebRequest -Uri "$BaseUrl/$Artifact.sha256" -OutFile $ShaOut -UseBasicParsing
      $Expected = ((Get-Content $ShaOut -Raw).Trim() -split "\s+")[0].ToLowerInvariant()
      $Actual = Get-Sha256 $BinOut
      if (-not $Expected -or $Actual -ne $Expected) {
        throw "SHA-256 校验失败（期望: $Expected，实际: $Actual）"
      }
      Install-VerifiedBinary $BinOut
      exit 0
    } catch {
      Write-Host "未获取到预编译 Release 产物（$($_.Exception.Message)），自动回退为源码编译安装..." -ForegroundColor Yellow
    }
  }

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

  Write-Host "正在获取 DevKit ($Ref)..."
  $RepoDir = Join-Path $WorkDir "devkit"
  git clone --depth 1 --branch $Ref $Repo $RepoDir | Out-Null

  Push-Location $RepoDir
  try {
    $InstallArgs = @("-File", "scripts/install.ps1", "-Build", "-Prefix", $Prefix)
    if ($Force) { $InstallArgs += "-Force" }
    & pwsh @InstallArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    Pop-Location
  }
} finally {
  Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
}
