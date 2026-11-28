# start.ps1 — start the VaultMusic scheduled task
. (Join-Path $PSScriptRoot 'task.ps1')
$task = Get-VaultMusicTask
if (-not $task) { exit 1 }
$task | Start-ScheduledTask
Start-Sleep -Seconds 1
Get-VaultMusicTask | Format-List TaskPath, TaskName, State
