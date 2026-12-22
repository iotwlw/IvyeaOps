param([Parameter(Mandatory)][string]$Python)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath 'C:\ProgramData\SamzAgentLite\server.json' -Raw | ConvertFrom-Json
$listener = Get-NetTCPConnection -LocalPort $config.port -LocalAddress $config.host -State Listen
$service = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
if ($service.ExecutablePath -ne $Python -or $service.CommandLine -notlike '*\SamzAgentLite\app\server.py*') {throw 'Unexpected process'}
New-NetFirewallRule -Name 'Samz-Agent-Lite-HTTPS' -DisplayName 'Samz Agent Lite HTTPS' -Action Allow -Direction Inbound -Enabled True -Protocol TCP -LocalAddress $config.host -LocalPort $config.port -RemoteAddress $config.networks -Program $Python -InterfaceType Wired -EdgeTraversalPolicy Block | Select-Object Name,Enabled
