param([Parameter(Mandatory)][string]$Python)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath 'C:\ProgramData\IvyeaAgentLite\server.json' -Raw | ConvertFrom-Json
$listener = Get-NetTCPConnection -LocalPort $config.port -LocalAddress $config.host -State Listen
$service = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
if ($service.ExecutablePath -ne $Python -or $service.CommandLine -notlike '*\IvyeaAgentLite\app\server.py*') {throw 'Unexpected process'}
New-NetFirewallRule -Name 'Ivyea-Agent-Lite-HTTPS' -DisplayName 'Ivyea Agent Lite HTTPS' -Action Allow -Direction Inbound -Enabled True -Protocol TCP -LocalAddress $config.host -LocalPort $config.port -RemoteAddress $config.networks -Program $Python -InterfaceType Wired -EdgeTraversalPolicy Block | Select-Object Name,Enabled
