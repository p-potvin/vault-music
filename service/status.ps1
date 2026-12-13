# status.ps1 — the VaultMusic runnable's state (vault-runnables) and the server's HTTP health on 8733.
#   service\status.ps1 [-Id 35] [-SkipScriptCheck]
# Found by id, not name (see runnables.ps1); another id: -Id or $env:VAULT_MUSIC_RUNNABLE_ID.
param([int]$Id = 0, [switch]$SkipScriptCheck)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runnables.ps1')

$r = Get-VaultMusicRunnable -Id $Id -SkipScriptCheck:$SkipScriptCheck
[pscustomobject]@{
    Id = $r.id; Name = $r.name; Status = $r.status; Enabled = $r.enabled
    RunId = $r.live.runId; Script = "$($r.script) $($r.args)".Trim()
} | Format-List

try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8733/health' -TimeoutSec 3
    Write-Host "Health Check: $($health.status) (Tracks: $($health.library.tracks), Albums: $($health.library.albums), Artists: $($health.library.artists))" -ForegroundColor Cyan
} catch {
    Write-Host "HTTP health check on 8733 failed: $($_.Exception.Message)" -ForegroundColor Yellow
}
