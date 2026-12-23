# run-cleanup.ps1 — the "Download Folders Clean-up" runnable (vault-runnables), daily at 05:30 and 17:30, just before
# vault-raggae's Taste Pages Build (05:45 / 17:45; operator, Tue 15 Dec 2026).
#
# Asks the running server for Clean up torrents with every part (finished, incomplete, stuck, folders: .downloads,
# .staging and qBittorrent's .torrent copies; src/services/torrent-cleanup.js), applied. One line per item on stdout
# (kept by the runnables log). -DryRun only lists. Exits 3 when an item failed, 2 when the server refused or is down.
param([switch]$DryRun, [string]$Server = 'http://127.0.0.1:8733')

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$body = @{ dryRun = [bool]$DryRun; parts = @('finished', 'incomplete', 'stuck', 'folders') } | ConvertTo-Json

try {
    $r = Invoke-RestMethod -Uri "$Server/api/v1/downloads/cleanup" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 3600
} catch {
    [Console]::Error.WriteLine("clean-up refused or server down: $($_.Exception.Message)")
    exit 2
}

$failed = 0
foreach ($part in 'finished', 'incomplete', 'stuck', 'folders') {
    foreach ($i in @($r.$part)) {
        if (-not $i) { continue }
        
        if ($i.error) { 
            $failed++
            "ERROR $($i.error)"
            continue 
        }
        
        $outcome = if ($null -ne $i.result) { $i.result } else { $i.action }
        Write-Output "${part}: $($i.name) - $outcome"
    }
}

$status = if ($DryRun) { 'Dry run' } else { 'Done' }
Write-Output ("{0}: {1} finished, {2} incomplete, {3} stuck, {4} folders, {5} error(s)" -f $status, $r.counts.finished, $r.counts.incomplete, $r.counts.stuck, $r.counts.folders, $failed)

if ($failed) { exit 3 }
exit 0