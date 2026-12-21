param([Parameter(Mandatory)][string]$Python)
$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\IvyeaAgentLite'
$name = 'Ivyea Agent Lite'
foreach ($f in 'app\server.py','tls.crt','tls.key','bin\codex.exe','server.json','deps\mcp') {
    if (-not (Test-Path -LiteralPath (Join-Path $root $f))) { throw "Missing $f" }
}
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Task exists' }
$action = New-ScheduledTaskAction -Execute $Python -Argument '-I -S -B -X utf8 C:\ProgramData\IvyeaAgentLite\app\server.py' -WorkingDirectory $root
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([timespan]::Zero) -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT45S'
Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Trigger $trigger | Select-Object TaskName, State
