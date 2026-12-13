# restart.ps1 — restart the VaultMusic runnable (vault-runnables) after a pull, and wait for /health on 8733.
#   service\restart.ps1 [-Id 35] [-TimeoutSeconds 60] [-SkipScriptCheck]
# Found by id, not name (see runnables.ps1); another id: -Id or $env:VAULT_MUSIC_RUNNABLE_ID.
param([int]$Id = 0, [int]$TimeoutSeconds = 60, [switch]$SkipScriptCheck)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runnables.ps1')

$r = Get-VaultMusicRunnable -Id $Id -SkipScriptCheck:$SkipScriptCheck
$before = Get-Date
# the runner stops the old run before it answers, so whatever answers /health afterwards is the new server
Invoke-RunnableAction -Runnable $r -Action restart | Out-Null
"restart requested: runnable $($r.id) ($($r.name))"
if (Wait-VaultMusicHealth $TimeoutSeconds) {
    "restarted: /health answers after $([int]((Get-Date) - $before).TotalSeconds) s"; exit 0
}
Stop-WithError "VaultMusic did not answer /health within $TimeoutSeconds s (runnable $($r.id); see its log in Runnables)"
