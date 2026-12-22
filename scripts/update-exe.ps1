# VAmz Windows x64 one-click updater.
#
# Safe update for GitHub Release ZIP installs:
#   1. download and verify VAmz-Windows-x64.zip
#   2. stop the background server
#   3. copy new program files over the current folder
#   4. keep user data/config: data\, logs\, server\.env
#   5. restart VAmzServer.exe

param(
    [string]$DownloadUrl = "https://github.com/iotwlw/IvyeaOps/releases/latest/download/VAmz-Windows-x64.zip",
    # Pre-downloaded bundle (the in-app updater downloads with live progress and
    # hands the file here) -- skips the Invoke-WebRequest step entirely.
    [string]$ZipPath = "",
    [switch]$NonInteractive
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Capture the param before the script reuses $ZipPath as its temp-file variable
# further down (otherwise the param value would be clobbered).
$ZipPathParam = ""
if ($ZipPath -and (Test-Path $ZipPath)) { $ZipPathParam = (Resolve-Path $ZipPath).Path }

$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $RepoRoot

# Always record the run to logs\update.log. The updater often runs hidden (from
# the .bat / in-app button), so without this a failure leaves no trace and is
# impossible to diagnose. Best-effort: never let logging break the update.
try {
    $LogDir = Join-Path $RepoRoot "logs"
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
    Start-Transcript -Path (Join-Path $LogDir "update.log") -Append -Force | Out-Null
} catch {}

function Write-Info($msg) { Write-Host "[VAmz] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "[VAmz] WARN: $msg" -ForegroundColor Yellow }
function Write-Fail($msg) {
    Write-Host "[VAmz] ERROR: $msg" -ForegroundColor Red
    if (-not $NonInteractive -and $env:IVYEAOPS_NONINTERACTIVE -ne "1") {
        Read-Host "Press Enter to exit"
    }
    exit 1
}

function Find-PackageRoot($ExtractDir) {
    $directExe = Join-Path $ExtractDir "VAmzServer.exe"
    if (Test-Path -LiteralPath $directExe -PathType Leaf) { return $ExtractDir }

    $dirs = Get-ChildItem $ExtractDir -Directory
    foreach ($d in $dirs) {
        if (Test-Path -LiteralPath (Join-Path $d.FullName "VAmzServer.exe") -PathType Leaf) { return $d.FullName }
    }
    return $null
}

Write-Host ""
Write-Host "=======================================================" -ForegroundColor Green
Write-Host "  VAmz Windows x64 updater" -ForegroundColor Green
Write-Host "=======================================================" -ForegroundColor Green
Write-Host ""
Write-Host "  Keeps:   data\, logs\, server\.env"
Write-Host "  Updates: program files, frontend, scripts, docs"
Write-Host ""

$EnvFile = Join-Path $RepoRoot "server\.env"
$DataDir = Join-Path $RepoRoot "data"
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Force -Path $DataDir | Out-Null }

$TempRoot = Join-Path $env:TEMP ("VAmzUpdate-" + [Guid]::NewGuid().ToString("N"))
$ZipPath = Join-Path $TempRoot "VAmz-Windows-x64.zip"
$ExtractDir = Join-Path $TempRoot "extract"
$EnvBackup = Join-Path $TempRoot "server.env.backup"

try {
    New-Item -ItemType Directory -Force -Path $TempRoot, $ExtractDir | Out-Null
    if (Test-Path $EnvFile) { Copy-Item $EnvFile $EnvBackup -Force }

    # 确认本分支已有可用的 VAmz 安装包后才停止服务。
    $ServerExePath = Join-Path $RepoRoot "VAmzServer.exe"
    if (-not (Test-Path -LiteralPath $ServerExePath -PathType Leaf)) {
        Write-Fail "The updater requires a VAmz Windows x64 installation."
    }
    if ($ZipPathParam) {
        Write-Info "Using pre-downloaded package: $ZipPathParam"
        Copy-Item $ZipPathParam $ZipPath -Force
    } else {
        Write-Info "Downloading latest Windows x64 package..."
        Invoke-WebRequest -Uri $DownloadUrl -OutFile $ZipPath -UseBasicParsing
    }

    Write-Info "Extracting update package..."
    Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
    # Strip the Mark-of-the-Web (Zone.Identifier) the download carries, so Windows
    # SmartScreen / antivirus do not block the freshly-copied exe or the _internal\
    # DLLs at launch. Best-effort -- never let it abort the update.
    try { Get-ChildItem $ExtractDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue } catch {}
    $PackageRoot = Find-PackageRoot $ExtractDir
    if (-not $PackageRoot) { Write-Fail "Invalid update package: VAmzServer.exe not found." }
    if (-not (Test-Path -LiteralPath (Join-Path $PackageRoot "client\dist\index.html") -PathType Leaf)) {
        Write-Fail "Invalid VAmz update package: frontend missing."
    }

    Write-Info "Stopping background service..."
    # 主进程和 agent-serve 都会占用安装目录。按完整路径核实，避免误停同名程序或占用 8001 的其他服务。
    for ($i = 0; $i -lt 30; $i++) {
        $procLeft = Get-Process -Name VAmzServer -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $ServerExePath }
        if ($procLeft) {
            $procLeft | Stop-Process -Force -ErrorAction SilentlyContinue
        }
        $locked = $false
        if (Test-Path $ServerExePath) {
            try { $fs = [System.IO.File]::Open($ServerExePath, 'Open', 'ReadWrite', 'None'); $fs.Close() }
            catch { $locked = $true }
        }
        if (-not $procLeft -and -not $locked) { break }
        Start-Sleep -Milliseconds 500
    }

    Write-Info "Copying program files while keeping data and config..."
    $robocopyArgs = @(
        $PackageRoot,
        $RepoRoot,
        "/E",
        "/XD", "data", "logs", ".git",
        "/XF", ".env",
        "/R:2",
        "/W:1",
        "/NFL",
        "/NDL",
        "/NP"
    )
    & robocopy @robocopyArgs | Out-Host
    $rc = $LASTEXITCODE
    if ($rc -gt 7) { Write-Fail "File copy failed, robocopy exit code: $rc" }

    if ((Test-Path $EnvBackup) -and -not (Test-Path $EnvFile)) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $EnvFile) | Out-Null
        Copy-Item $EnvBackup $EnvFile -Force
    }

    $ServerExe = Join-Path $RepoRoot "VAmzServer.exe"
    if (-not (Test-Path $ServerExe)) { Write-Fail "VAmzServer.exe not found after update." }

    Write-Info "Starting VAmz..."
    Start-Process -FilePath $ServerExe -WorkingDirectory $RepoRoot | Out-Null
    Write-Host ""
    Write-Info "Update complete. Data and config were preserved."
} catch {
    Write-Fail $_
} finally {
    try { Remove-Item -Recurse -Force $TempRoot -ErrorAction SilentlyContinue } catch {}
    if ($ZipPathParam) { try { Remove-Item -Force $ZipPathParam -ErrorAction SilentlyContinue } catch {} }
    try { Stop-Transcript | Out-Null } catch {}
}
