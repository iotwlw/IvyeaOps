param(
    [Parameter(Mandatory)][string]$CodexExe,
    [Parameter(Mandatory)][string]$BindAddress,
    [Parameter(Mandatory)][string[]]$Networks,
    [Parameter(Mandatory)][string]$Model,
    [int]$Port=18791
)
$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\IvyeaAgentLite'
if (Test-Path -LiteralPath $root) { throw 'Existing installation' }
if (-not (Test-Path -LiteralPath $CodexExe -PathType Leaf)) { throw 'Missing codex.exe' }
if (-not (Get-NetIPAddress -IPAddress $BindAddress -ErrorAction SilentlyContinue)) { throw 'Invalid address' }
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw 'Port in use' }
New-Item -ItemType Directory -Path $root | Out-Null
icacls $root /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX'
if ($LASTEXITCODE) { throw 'ACL setup failed' }
foreach ($sub in 'work','logs','keys','bin','app') {
    New-Item -ItemType Directory -Path (Join-Path $root $sub) | Out-Null
}
foreach ($sub in 'work','logs') {
    icacls (Join-Path $root $sub) /grant:r '*S-1-5-19:(OI)(CI)M'
    if ($LASTEXITCODE) { throw 'Work ACL setup failed' }
}
Copy-Item -LiteralPath $CodexExe -Destination (Join-Path $root 'bin\codex.exe')
$config = @{host=$BindAddress; networks=$Networks; port=$Port; model=$Model}
[IO.File]::WriteAllText((Join-Path $root 'server.json'), ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
Get-Content -LiteralPath (Join-Path $root 'server.json')
