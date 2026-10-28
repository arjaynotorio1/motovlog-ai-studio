# Motovlog AI Studio launcher (Windows)
# Starts the backend (which also serves the built frontend) in the foreground and opens the UI.
# For the full platform (studio + n8n), use start-platform.ps1 instead.
param(
    [int]$Port = 8000,
    [switch]$NoBrowser,
    [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "common.ps1")

Write-Host "== Motovlog AI Studio =="

$venvPython = Initialize-StudioBackend -RepoRoot $repoRoot -Rebuild:$Rebuild
$backend = Join-Path $repoRoot "backend"

$existing = Get-ListenerPid -Port $Port
if ($existing) {
    if (Test-PlatformOwned -ProcessId $existing -Kind "studio" -RepoRoot $repoRoot) {
        Write-Host "[run] studio already running on http://127.0.0.1:$Port (pid $existing) - reusing it."
    } else {
        Write-Warning "port $Port is in use by an unrecognized process (pid $existing) - not touching it."
    }
    if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port" }
    exit 0
}

Write-Host "[run] starting backend on http://127.0.0.1:$Port (Ctrl+C to stop)"
if (-not $NoBrowser) {
    Start-Job -ScriptBlock {
        param($p)
        $deadline = (Get-Date).AddSeconds(30)
        while ((Get-Date) -lt $deadline) {
            try {
                $h = Invoke-RestMethod -Uri "http://127.0.0.1:$p/api/health" -TimeoutSec 2
                if ($h.status -eq "ok") { Start-Process "http://127.0.0.1:$p"; break }
            } catch {}
            Start-Sleep -Milliseconds 800
        }
    } -ArgumentList $Port | Out-Null
}

Push-Location $backend
try {
    & $venvPython -m uvicorn app.main:app --host 127.0.0.1 --port $Port
} finally {
    Pop-Location
}
