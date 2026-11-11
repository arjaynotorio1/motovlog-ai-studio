# Stops the Motovlog AI Platform (studio first, then n8n) safely.
#
# Safety rules:
#   - Only processes demonstrably owned by this platform are touched
#     (verified by executable/command-line ownership, never by port alone).
#   - Active work (running render jobs) is detected; stopping is refused
#     unless the user confirms (-Force skips the prompt).
#   - Logs and all data locations are never touched.
param(
    [int]$Port = 8000,
    [int]$N8nPort = 5678,
    [switch]$Force
)

$ErrorActionPreference = "Continue"
$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "common.ps1")

Write-Host "== Motovlog AI Platform - stop =="

$incomplete = $false

# ---------------------------------------------------------------------------
# 1. Studio (consumes n8n, so it stops first)
# ---------------------------------------------------------------------------
$studioPid = Get-ListenerPid -Port $Port
$activeInfo = $null
if ($studioPid -and (Test-HttpOk -Url "http://127.0.0.1:$Port/api/health" -TimeoutSec 3)) {
    try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3
        $activeInfo = $h
    } catch {}
}

if ($activeInfo -and [int]$activeInfo.active_jobs -gt 0) {
    Write-Host ""
    Write-Host "ATTENTION: $($activeInfo.active_jobs) render job(s) are queued or running." -ForegroundColor Yellow
    Write-Host "Stopping now interrupts them; they will be marked failed on next start."
    $confirmed = Get-Confirmation -Question "Interrupt active work and stop the platform?" -TimeoutSec 30
    if (-not $confirmed) {
        Write-Host "Stop cancelled. The studio keeps running." -ForegroundColor Yellow
        exit 2
    }
} elseif ($activeInfo) {
    $sched = [int]$activeInfo.publish_scheduled
    $overdue = [int]$activeInfo.publish_overdue
    if ($sched -gt 0 -or $overdue -gt 0) {
        Write-Host "[note] $sched scheduled / $overdue overdue publish job(s) remain stored and will resume on next start."
    }
}

if ($studioPid) {
    if (Test-PlatformOwned -ProcessId $studioPid -Kind "studio" -RepoRoot $repoRoot) {
        Write-Host "[studio] stopping (pid $studioPid, including any render child processes)..."
        & taskkill /T /F /PID $studioPid | Out-Null
        if ($LASTEXITCODE -eq 0) {
            if (Wait-ListenerGone -Port $Port -TimeoutSec 10) { Write-Host "[studio] stopped." }
            else { Write-Warning "[studio] process killed but port $Port still held."; $incomplete = $true }
        }
        else { Write-Warning "[studio] taskkill exited $LASTEXITCODE - check for leftovers."; $incomplete = $true }
    } else {
        Write-Warning "[studio] port $Port is used by an unrecognized process (pid $studioPid) - not touching it."
        $incomplete = $true
    }
} else {
    Write-Host "[studio] not running."
}

# ---------------------------------------------------------------------------
# 2. n8n
# ---------------------------------------------------------------------------
$n8nPid = Get-ListenerPid -Port $N8nPort
if ($n8nPid) {
    if (Test-PlatformOwned -ProcessId $n8nPid -Kind "n8n" -RepoRoot $repoRoot) {
        Write-Host "[n8n]    stopping (pid $n8nPid, including the task-runner child)..."
        & taskkill /T /F /PID $n8nPid | Out-Null
        if ($LASTEXITCODE -eq 0) {
            if (Wait-ListenerGone -Port $N8nPort -TimeoutSec 10) {
                Write-Host "[n8n]    stopped. (workflows and credentials persist in ~\.n8n)"
            } else {
                Write-Warning "[n8n]    process killed but port $N8nPort still held."
                $incomplete = $true
            }
        } else {
            Write-Warning "[n8n]    taskkill exited $LASTEXITCODE - check for leftovers."
            $incomplete = $true
        }
    } else {
        Write-Warning "[n8n]    port $N8nPort is used by an unrecognized process (pid $n8nPid) - not touching it."
        $incomplete = $true
    }
} else {
    Write-Host "[n8n]    not running."
}

Write-Host ""
if ($incomplete) {
    Write-Host "Shutdown INCOMPLETE - review the warnings above." -ForegroundColor Red
    exit 1
}
Write-Host "Platform stopped. All data preserved (projects, database, logs, credentials, ~/.n8n)."
exit 0
