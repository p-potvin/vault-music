# Start Dedicated VaultStreaming qBittorrent Instance

$ErrorActionPreference = 'Stop'
# The instance that holds the music torrents is the %LOCALAPPDATA% profile (the one runnable 37 starts). A second,
# stale profile under %APPDATA% was started from here until Wed 02 Dec 2026: started first at login, it took port 8082
# and the real instance's WebUI failed to bind, so requests could not be added.
$ProfileDir = Join-Path $env:LOCALAPPDATA 'qBittorrent_VaultStreaming'
$ExePath = 'C:\Program Files\qBittorrent\qbittorrent.exe'
$envFile = Join-Path (Split-Path $PSScriptRoot -Parent) '.env'
$baseUrl = 'http://127.0.0.1:8082'
if (Test-Path -LiteralPath $envFile) {
    $line = Select-String -LiteralPath $envFile -Pattern '^QBITTORRENT_URL=(.+)$' | Select-Object -First 1
    if ($line) { $baseUrl = $line.Matches[0].Groups[1].Value.Trim().Trim('"').TrimEnd('/') }
}
$WebUiUrl = "$baseUrl/api/v2/app/version"

if (-not (Test-Path -LiteralPath $ExePath)) {
    throw "qBittorrent executable not found: $ExePath"
}
if (-not (Test-Path -LiteralPath (Join-Path $ProfileDir 'qBittorrent\config\qBittorrent.ini'))) {
    throw "VaultStreaming qBittorrent profile is not configured: $ProfileDir"
}

$existing = Get-Process qbittorrent -ErrorAction SilentlyContinue | Where-Object {
    try {
        $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $($_.Id)").CommandLine
        $cmd -like "*$ProfileDir*"
    }
    catch { $false }
}

if ($existing) {
    Write-Host "VaultStreaming qBittorrent process already exists (PID $($existing.Id))."
}
else {
    Write-Host 'Starting isolated VaultStreaming qBittorrent...'
    Start-Process -FilePath $ExePath -ArgumentList @("--profile=`"$ProfileDir`"", '--webui-port=8082')
}

$version = $null
for ($i = 0; $i -lt 20; $i++) {
    try {
        $version = (Invoke-RestMethod -Uri $WebUiUrl -TimeoutSec 2).Trim()
        if ($version) { break }
    }
    catch { }
    Start-Sleep -Seconds 1
}

if (-not $version) {
    throw "VaultStreaming qBittorrent did not become ready on $baseUrl."
}
# the port must belong to this profile's process: another instance holding it (the stale %APPDATA% profile) answers
# the same API, and requests would go to the wrong torrents. It is reported, not stopped: it may be someone's.
$port = ([Uri]$baseUrl).Port
$owners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
$foreign = @($owners | Where-Object {
    $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId = $_" -ErrorAction SilentlyContinue).CommandLine
    $cmd -notlike "*$ProfileDir*"
})
if ($foreign.Count) {
    throw "Port $port is held by another process (PID $($foreign -join ', ')), not the $ProfileDir qBittorrent: close it, then start again."
}
Write-Host "VaultStreaming qBittorrent ready on $baseUrl (version $version)."
