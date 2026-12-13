# stop.ps1 — stop the VaultMusic runnable (vault-runnables), then free port 8733 if something outside the runnable
# still holds it (a server left from the old, disabled VaultMusic scheduled task).
#   service\stop.ps1 [-Id 35] [-SkipScriptCheck]
# Found by id, not name (see runnables.ps1); another id: -Id or $env:VAULT_MUSIC_RUNNABLE_ID.
param([int]$Id = 0, [switch]$SkipScriptCheck)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runnables.ps1')

$r = Get-VaultMusicRunnable -Id $Id -SkipScriptCheck:$SkipScriptCheck
Invoke-RunnableAction -Runnable $r -Action stop | Out-Null
"stop requested: runnable $($r.id) ($($r.name))"

$deadline = (Get-Date).AddSeconds(10)
while ((Get-NetTCPConnection -LocalPort 8733 -State Listen -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 300
}
$owners = @(Get-NetTCPConnection -LocalPort 8733 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique)
foreach ($owner in $owners) {
    "port 8733 still held by pid $owner, not the runnable's: stopping it"
    Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
}
'stopped'
