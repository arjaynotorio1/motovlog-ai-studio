# Safely stops the Motovlog AI Studio backend (studio-only launcher).
# Ownership verified (pidfile/signature/ancestry) - never kills by port or Python alone.
param(
    [int]$Port = 8000,
    [switch]$Force
)

$ErrorActionPreference = "Continue"
$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "common.ps1")

Write-Host "== Motovlog AI Studio - stop =="
$incomplete = $false
$studioPid = Get-ListenerPid -Port $Port
$activeInfo = $null
if ($studioPid -and (Test-HttpOk -Url "http://127.0.0.1:$Port/api/health" -TimeoutSec 3)) {
    try { $activeInfo = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 } catch {}
}

if ($activeInfo -and [int]$activeInfo.active_jobs -gt 0 -and -not $Force) {
    Write-Host ""
    Write-Host "ATTENTION: $($activeInfo.active_jobs) render job(s) are queued or running." -ForegroundColor Yellow
    Write-Host "Stopping now interrupts them; they will be marked failed on next start."
    $confirmed = Get-Confirmation -Question "Interrupt active work and stop the studio?" -TimeoutSec 30
    if (-not $confirmed) {
        Write-Host "Stop cancelled. The studio keeps running." -ForegroundColor Yellow
        exit 2
    }
}

if ($studioPid) {
    if (Test-PlatformOwned -ProcessId $studioPid -Kind "studio" -RepoRoot $repoRoot) {
        Write-Host "[studio] stopping (pid $studioPid, including any render child processes)..."
        & taskkill /T /F /PID $studioPid | Out-Null
        if ($LASTEXITCODE -eq 0) {
            if (Wait-ListenerGone -Port $Port -TimeoutSec 10) {
                Write-Host "[studio] stopped."
            } else {
                Write-Warning "[studio] process killed but port $Port still held."
                $incomplete = $true
            }
        } else {
            Write-Warning "[studio] taskkill exited $LASTEXITCODE - check for leftovers."
            $incomplete = $true
        }
    } else {
        Write-Warning "[studio] port $Port is used by an unrecognized process (pid $studioPid) - not touching it."
        $incomplete = $true
    }
} else {
    Write-Host "[studio] not running."
}

if ($incomplete) {
    Write-Host "Shutdown INCOMPLETE - review the warnings above." -ForegroundColor Red
    exit 1
}
Write-Host "Studio stopped. All data preserved (projects, database, logs, credentials)."
exit 0
