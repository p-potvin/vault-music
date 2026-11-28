# enable-finish-hook.ps1 — point the VaultStreaming qBittorrent (8082, never the user's 8081) at
# on-torrent-finished.ps1, so finished downloads are compressed and tagged without anyone asking.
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
$prefs = @{
    autorun_enabled = -not $Disable
    autorun_program = "pwsh.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$hook`" -Hash `"%I`""
}
Invoke-RestMethod -Method Post -Uri "$url/api/v2/app/setPreferences" -WebSession $session -Headers @{ Referer = $url } `
    -Body @{ json = ($prefs | ConvertTo-Json -Compress) } | Out-Null

$now = Invoke-RestMethod -Uri "$url/api/v2/app/preferences" -WebSession $session -Headers @{ Referer = $url }
Write-Host "autorun_enabled: $($now.autorun_enabled)"
Write-Host "autorun_program: $($now.autorun_program)"
