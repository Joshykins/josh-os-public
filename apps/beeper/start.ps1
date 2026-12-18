# Start the local sync and reaction worker when this Windows user signs in.
$ErrorActionPreference = "Stop"
$folder = Join-Path $env:LOCALAPPDATA "JoshOS\Beeper"
$node = (Get-Command node.exe -CommandType Application).Source
$script = Join-Path $folder "sync.mjs"
if (!(Test-Path $script) -or !(Test-Path (Join-Path $folder "sync.dpapi"))) { throw "Pair the worker first." }
# Reuse an existing registration so upgrades never start a second worker.
$name = if (Get-ScheduledTask -TaskName "Josh OS Messages sync" -ErrorAction SilentlyContinue) { "Josh OS Messages sync" } else { "Kaizen Messages sync" }
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $script + '"') -WorkingDirectory $folder
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$options = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $options -Principal $principal -Description "Sync Google Messages reactions and receipts, and relay user-selected reactions from the local Beeper Desktop API to Kaizen." -Force | Out-Null
Start-ScheduledTask -TaskName $name
(Get-ScheduledTask -TaskName $name).State
