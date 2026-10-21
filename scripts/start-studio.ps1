# Motovlog AI Studio launcher (Windows)
# Starts the backend (which also serves the built frontend) and opens the UI.
param(
    [int]$Port = 8000,
    [switch]$NoBrowser,
    [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $repoRoot "backend"
$frontend = Join-Path $repoRoot "frontend"
$venvPython = Join-Path $backend ".venv\Scripts\python.exe"

Write-Host "== Motovlog AI Studio =="

if (-not (Test-Path $venvPython)) {
    Write-Host "[setup] creating backend venv..."
    python -m venv (Join-Path $backend ".venv")
    if ($LASTEXITCODE -ne 0) { throw "python not found or venv creation failed. Install Python 3.10+ first." }
}

& $venvPython -c "import fastapi, uvicorn, sqlalchemy, alembic, keyring, numpy" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "[setup] installing backend requirements..."
    & $venvPython -m pip install --quiet -r (Join-Path $backend "requirements.txt")
    if ($LASTEXITCODE -ne 0) { throw "pip install failed." }
}

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Warning "ffmpeg not on PATH - suite tools may still find it via known install roots."
}

Write-Host "[db] applying migrations..."
& $venvPython -m alembic -c (Join-Path $backend "alembic.ini") upgrade head
if ($LASTEXITCODE -ne 0) { throw "migration failed." }

if ($Rebuild -or -not (Test-Path (Join-Path $frontend "dist\index.html"))) {
    Write-Host "[ui] building frontend..."
    Push-Location $frontend
    if (-not (Test-Path (Join-Path $frontend "node_modules"))) { npm install --silent }
    npm run build
    Pop-Location
    if ($LASTEXITCODE -ne 0) { throw "frontend build failed." }
}

$existing = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existing) {
    Write-Warning "port $Port is already in use (pid $($existing.OwningProcess)). Assuming the studio is already running."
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
