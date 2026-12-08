# on-torrent-added.ps1 — qBittorrent (VaultStreaming instance, 8082) runs this when a torrent is added:
#   "Run external program on torrent added" = pwsh.exe -NoProfile -File "<this file>" -Hash "%I"
# A torrent added by hand in qBittorrent's window (no category, saved in the music folder) gets category "music", so
# vault-music finishes and cleans it up like the ones it adds itself. vault-streaming's torrents carry their own
# category and are left alone (src/routes/requests.js, POST /downloads/added). Set up by service/enable-finish-hook.ps1.
param([Parameter(Mandatory)][string]$Hash)

$log = Join-Path $PSScriptRoot '..\data\torrent-added.log'
try {
    $res = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8733/api/v1/downloads/added' `
        -ContentType 'application/json' -Body (@{ hash = $Hash } | ConvertTo-Json) -TimeoutSec 60
    if ($res.adopted) {
        "$(Get-Date -Format 'ddd, dd MMM yyyy HH:mm') $Hash $($res.name): category music" | Add-Content -LiteralPath $log
    }
} catch {
    "$(Get-Date -Format 'ddd, dd MMM yyyy HH:mm') $Hash ERROR $($_.Exception.Message)" | Add-Content -LiteralPath $log
}
