# Stop the hidden/background VAmz Windows backend.

Set-StrictMode -Version Latest
$ErrorActionPreference = "SilentlyContinue"

$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$PidFile = Join-Path $RepoRoot "data\ivyeaops.pid"
$Stopped = $false

# 源码版先取候选 PID，再核实虚拟环境和启动命令。端口或旧 PID 单独都不够。
$ServerExe = Join-Path $RepoRoot "VAmzServer.exe"
$VenvPy = Join-Path $RepoRoot "server\.venv\Scripts\python.exe"
$Candidates = @(Get-NetTCPConnection -LocalPort 8001 -State Listen | Select-Object -ExpandProperty OwningProcess)
if (Test-Path -LiteralPath $PidFile) {
    $pidText = (Get-Content -LiteralPath $PidFile -Raw).Trim()
    if ($pidText -match '^\d+$') { $Candidates += [int]$pidText }
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
}

foreach ($candidate in ($Candidates | Sort-Object -Unique)) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$candidate"
    if (-not $proc -or $proc.CommandLine -notmatch '\s-m\s+uvicorn\s+app\.main:app\s') { continue }
    # venv 的启动器会再派生系统 Python，子进程命令行中保留原始解释器完整路径。
    if ($proc.ExecutablePath -eq $VenvPy -or $proc.CommandLine -match ('^"?' + [regex]::Escape($VenvPy) + '"?\s')) {
        Stop-Process -Id $proc.ProcessId -Force
        $Stopped = $true
    }
}

# 打包版的主进程和内置 agent 共用一个 exe，只停止本目录下的实例。
foreach ($proc in (Get-Process -Name VAmzServer -ErrorAction SilentlyContinue)) {
    if ($proc.Path -eq $ServerExe) {
        Stop-Process -InputObject $proc -Force
        $Stopped = $true
    }
}

if ($Stopped) {
    Write-Host "[VAmz] Background service stopped." -ForegroundColor Green
} else {
    Write-Host "[VAmz] No running background service found." -ForegroundColor Yellow
}
