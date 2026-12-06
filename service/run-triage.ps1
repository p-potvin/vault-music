# run-triage.ps1 — the "Music Triage" runnable (vault-runnables), daily at 07:45, before Music Drop (08:15).
#
# Runs scripts/triage.js (docs/PLAN-20261203-PIPELINE-TRIAGE.md): one line per finding on stdout (kept by the runnables
# log), the summary in data/triage/<date>.json. Dry run unless -Apply; the runnable is switched to -Apply only once the
# operator has read the dry runs (plan step 5).
param([switch]$Apply)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

$nodeArgs = @('scripts/triage.js')
if ($Apply) { $nodeArgs += '--apply' }
& node @nodeArgs
exit $LASTEXITCODE
