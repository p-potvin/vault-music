# enable-finish-hook.ps1 — point the VaultStreaming qBittorrent (8082, never the user's 8081) at
# on-torrent-finished.ps1, so finished downloads are compressed and tagged without anyone asking, and at
# on-torrent-added.ps1, so a torrent added by hand in its window (to the music folder) gets category "music" and is
# finished and cleaned up like the others (qBittorrent 4.6 or later).
# Reads QBITTORRENT_URL / _USER / _PASS from vault-music's .env.
[CmdletBinding()]
param([switch]$Disable)

$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot '..\.env'
$cfg = @{}
Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^\s*([A-Z_]+)\s*=\s*(.*)$' } | ForEach-Object { $cfg[$Matches[1]] = $Matches[2].Trim('"') }
$url = if ($cfg.QBITTORRENT_URL) { $cfg.QBITTORRENT_URL } else { 'http://127.0.0.1:8082' }
if ($url -match ':8081') { throw 'Refusing 8081: that is the personal qBittorrent.' }

$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Invoke-RestMethod -Method Post -Uri "$url/api/v2/auth/login" -WebSession $session -Headers @{ Referer = $url } `
    -Body @{ username = $cfg.QBITTORRENT_USER; password = $cfg.QBITTORRENT_PASS } | Out-Null

$hook = Join-Path $PSScriptRoot 'on-torrent-finished.ps1'
$added = Join-Path $PSScriptRoot 'on-torrent-added.ps1'
$prefs = @{
    autorun_enabled = -not $Disable
    autorun_program = "pwsh.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$hook`" -Hash `"%I`""
    autorun_on_torrent_added_enabled = -not $Disable
    autorun_on_torrent_added_program = "pwsh.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$added`" -Hash `"%I`""
}
Invoke-RestMethod -Method Post -Uri "$url/api/v2/app/setPreferences" -WebSession $session -Headers @{ Referer = $url } `
    -Body @{ json = ($prefs | ConvertTo-Json -Compress) } | Out-Null

$now = Invoke-RestMethod -Uri "$url/api/v2/app/preferences" -WebSession $session -Headers @{ Referer = $url }
Write-Host "autorun_enabled: $($now.autorun_enabled)"
Write-Host "autorun_program: $($now.autorun_program)"
Write-Host "autorun_on_torrent_added_enabled: $($now.autorun_on_torrent_added_enabled)"
Write-Host "autorun_on_torrent_added_program: $($now.autorun_on_torrent_added_program)"
