# start.ps1 — start the VaultMusic runnable (vault-runnables) and wait for /health on 8733.
#   service\start.ps1 [-Id 35] [-TimeoutSeconds 60] [-SkipScriptCheck]
# Found by id, not name (see runnables.ps1); another id: -Id or $env:VAULT_MUSIC_RUNNABLE_ID.
param([int]$Id = 0, [int]$TimeoutSeconds = 60, [switch]$SkipScriptCheck)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runnables.ps1')

$r = Get-VaultMusicRunnable -Id $Id -SkipScriptCheck:$SkipScriptCheck
if ($r.status -eq 'running') { "runnable $($r.id) ($($r.name)) is already running"; exit 0 }
Invoke-RunnableAction -Runnable $r -Action start | Out-Null
"start requested: runnable $($r.id) ($($r.name))"
if (Wait-VaultMusicHealth $TimeoutSeconds) { 'started: /health answers'; exit 0 }
Stop-WithError "VaultMusic did not answer /health within $TimeoutSeconds s (runnable $($r.id); see its log in Runnables)"
