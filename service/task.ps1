# task.ps1 — dot-sourced by start/stop/status: finds the VaultMusic scheduled task.
# install-task.ps1 registers it under \VaultWares\; an older copy registered at the root (\) is still found, so the
# scripts work on a PC that has not been re-registered yet.

$VaultMusicTaskName = 'VaultMusic'

function Get-VaultMusicTask {
    foreach ($taskPath in '\VaultWares\', '\') {
        $task = Get-ScheduledTask -TaskName $VaultMusicTaskName -TaskPath $taskPath -ErrorAction SilentlyContinue
        if ($task) { return $task }
    }
    Write-Warning "Scheduled task '$VaultMusicTaskName' not found; run service\install-task.ps1."
    return $null
}
