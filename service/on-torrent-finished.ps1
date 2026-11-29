# on-torrent-finished.ps1 — qBittorrent (VaultStreaming instance, 8082) runs this when a torrent finishes:
#   "Run external program on torrent finished" = pwsh.exe -NoProfile -File "<this file>" -Hash "%I"
# vault-music then removes the torrent (files kept), compresses its audio to AAC 128k, tags it and rescans
# (src/services/finish-service.js). Set up by service/enable-finish-hook.ps1.
param([Parameter(Mandatory)][string]$Hash)

$log = Join-Path $PSScriptRoot '..\data\torrent-finished.log'
try {
    $res = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8733/api/v1/downloads/finished' `
        -ContentType 'application/json' -Body (@{ hash = $Hash } | ConvertTo-Json) -TimeoutSec 1800
    "$(Get-Date -Format 'ddd, dd MMM yyyy HH:mm') $Hash $($res | ConvertTo-Json -Compress -Depth 4)" | Add-Content -LiteralPath $log
} catch {
    "$(Get-Date -Format 'ddd, dd MMM yyyy HH:mm') $Hash ERROR $($_.Exception.Message)" | Add-Content -LiteralPath $log
}
