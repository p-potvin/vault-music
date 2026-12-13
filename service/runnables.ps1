# runnables.ps1 — dot-sourced by start / stop / restart / status: reach the VaultMusic runnable (vault-runnables,
# 127.0.0.1:8760) by its id, never by its name. Same helpers as vault-raggae's scripts\lib\Runnables.ps1.
#
# A runnable's name is a label anyone can change in the Runnables window (vault-raggae's gateway was renamed and its
# restart script stopped finding it). Its id never changes. The id is still checked against what the runnable runs
# (its script and arguments must mention the expected launcher), so a wrong id stops with a clear message instead of
# starting or stopping some other server.
#
#   . (Join-Path $PSScriptRoot "runnables.ps1")
#   $r = Get-RunnableById -Id 35 -Expect "start-service.ps1" -IdEnv "VAULT_MUSIC_RUNNABLE_ID"
#   Invoke-RunnableAction -Runnable $r -Action restart

$script:RunnablesUrl = if ($env:VW_RUNNABLES_URL) { $env:VW_RUNNABLES_URL } else { "http://127.0.0.1:8760" }

function Stop-WithError([string]$Message) {
    [Console]::Error.WriteLine($Message)
    exit 1
}

function Get-RunnablesHeaders {
    $tokenPath = Join-Path $env:ProgramData "VaultWares\runnables\token"
    if (-not (Test-Path -LiteralPath $tokenPath)) { Stop-WithError "runnables token not found at $tokenPath" }
    @{ "x-runnables-token" = (Get-Content -LiteralPath $tokenPath -Raw).Trim() }
}

# The default id for a script: its -Id argument when given, else the environment variable, else the built-in id.
function Resolve-RunnableId([int]$Given, [string]$EnvName, [int]$Default) {
    if ($Given -gt 0) { return $Given }
    $fromEnv = [Environment]::GetEnvironmentVariable($EnvName)
    if ($fromEnv) {
        $n = 0
        if (-not [int]::TryParse($fromEnv, [ref]$n) -or $n -le 0) {
            Stop-WithError "$EnvName='$fromEnv' is not a runnable id (a positive whole number)"
        }
        return $n
    }
    $Default
}

function Get-RunnableById {
    param(
        [Parameter(Mandatory)][int]$Id,
        [Parameter(Mandatory)][string]$Expect,      # the launcher it must run, e.g. "Start-Gateway.ps1"
        [string]$IdParam = "-Id",                   # how the caller's script takes another id (for the message)
        [string]$IdEnv = "",                        # the environment variable that sets it (for the message)
        [switch]$SkipScriptCheck
    )
    $headers = Get-RunnablesHeaders
    try {
        $raw = Invoke-RestMethod "$script:RunnablesUrl/api/state" -Headers $headers -TimeoutSec 15
    } catch {
        Stop-WithError "vault-runnables is not answering at $script:RunnablesUrl ($($_.Exception.Message))"
    }
    # Windows PowerShell 5.1 hands a JSON array over as one object: piping the variable enumerates it
    $state = @($raw | ForEach-Object { $_ })
    $runs = { param($x) "$($x.script) $($x.args)" -like "*$Expect*" }
    $override = "pass $IdParam <id>" + $(if ($IdEnv) { " or set `$env:$IdEnv" } else { "" })
    $r = $state | Where-Object { [int]$_.id -eq $Id } | Select-Object -First 1
    if (-not $r) {
        $hint = @($state | Where-Object { -not $_.archived -and (& $runs $_) } |
            ForEach-Object { "$($_.id) ('$($_.name)')" })
        $msg = "no runnable with id $Id in vault-runnables."
        if ($hint.Count) { $msg += " Runnables that run ${Expect}: $($hint -join ', ')." }
        Stop-WithError "$msg To use another one, $override."
    }
    if ($r.archived) {
        Stop-WithError "runnable $Id ('$($r.name)') is archived: restore it in the Runnables window, or $override."
    }
    if (-not $SkipScriptCheck -and -not (& $runs $r)) {
        Stop-WithError ("runnable $Id ('$($r.name)') runs '$($r.script) $($r.args)', not $Expect. " +
            "To use another one, $override (or add -SkipScriptCheck if the launcher was renamed on purpose).")
    }
    $r
}

# POST start / stop / restart. The runner answers 200 with { ok: false, reason } when a start is refused: an error too.
function Invoke-RunnableAction {
    param(
        [Parameter(Mandatory)]$Runnable,
        [Parameter(Mandatory)][ValidateSet("start", "stop", "restart")][string]$Action
    )
    $headers = Get-RunnablesHeaders
    try {
        $res = Invoke-RestMethod "$script:RunnablesUrl/api/runnables/$($Runnable.id)/$Action" -Method Post `
            -Headers $headers -TimeoutSec 120
    } catch {
        Stop-WithError "$Action of runnable $($Runnable.id) ('$($Runnable.name)') failed: $($_.Exception.Message)"
    }
    # stop answers { ok: false } when nothing was running, which is fine
    if ($Action -ne "stop" -and $null -ne $res -and $res.PSObject.Properties.Name -contains "ok" -and -not $res.ok) {
        Stop-WithError "$Action of runnable $($Runnable.id) ('$($Runnable.name)') refused by the runner: $($res.reason)"
    }
    $res
}

# VaultMusic is runnable 35 (the imported "VaultMusic" task, script service\start-service.ps1). Another id: the
# calling script's -Id, or $env:VAULT_MUSIC_RUNNABLE_ID.
function Get-VaultMusicRunnable([int]$Id = 0, [switch]$SkipScriptCheck) {
    $resolved = Resolve-RunnableId $Id "VAULT_MUSIC_RUNNABLE_ID" 35
    Get-RunnableById -Id $resolved -Expect "start-service.ps1" -IdEnv "VAULT_MUSIC_RUNNABLE_ID" `
        -SkipScriptCheck:$SkipScriptCheck
}

# GET /health on 8733 until it answers or the time runs out; $true when it answered.
function Wait-VaultMusicHealth([int]$TimeoutSeconds, [string]$Url = "http://127.0.0.1:8733/health") {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try { if ((Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { return $true } } catch { }
        Start-Sleep -Seconds 1
    }
    $false
}
