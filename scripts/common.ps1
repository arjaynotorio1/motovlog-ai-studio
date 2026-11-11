# Shared library for Motovlog AI Studio platform scripts.
# Dot-source this file; do not run it directly.

function Initialize-StudioBackend {
    param(
        [Parameter(Mandatory)] [string] $RepoRoot,
        [switch] $Rebuild
    )
    # Native tools (pip, alembic, npm) write progress to stderr. Under the
    # caller's ErrorActionPreference=Stop, PS 5.1 turns redirected stderr
    # lines into terminating errors - so run the pre-flight with Continue.
    # Real failures still surface via explicit throw + exit codes below.
    $ErrorActionPreference = "Continue"
    $backend = Join-Path $RepoRoot "backend"
    $frontend = Join-Path $RepoRoot "frontend"
    $venvPython = Join-Path $backend ".venv\Scripts\python.exe"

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
    Push-Location $backend
    try {
        $migrated = $false
        for ($attempt = 1; $attempt -le 3 -and -not $migrated; $attempt++) {
            & $venvPython -m alembic -c "alembic.ini" upgrade head 2>&1 | Out-Null
            if ($LASTEXITCODE -eq 0) {
                $migrated = $true
            } else {
                if ($attempt -lt 3) {
                    Write-Host "[db] migration attempt $attempt failed (database may still be releasing after a stop) - retrying in 3s..."
                    Start-Sleep -Seconds 3
                }
            }
        }
        if (-not $migrated) {
            & $venvPython -m alembic -c "alembic.ini" upgrade head
            throw "migration failed after retries."
        }
    } finally {
        Pop-Location
    }

    if ($Rebuild -or -not (Test-Path (Join-Path $frontend "dist\index.html"))) {
        Write-Host "[ui] building frontend..."
        Push-Location $frontend
        if (-not (Test-Path (Join-Path $frontend "node_modules"))) { npm install --silent }
        npm run build
        Pop-Location
        if ($LASTEXITCODE -ne 0) { throw "frontend build failed." }
    }

    return $venvPython
}

function Test-HttpOk {
    param(
        [Parameter(Mandatory)] [string] $Url,
        [int] $TimeoutSec = 3
    )
    try {
        $response = Invoke-WebRequest -Uri $Url -TimeoutSec $TimeoutSec -UseBasicParsing
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300)
    } catch {
        return $false
    }
}

function Wait-ForHttpOk {
    param(
        [Parameter(Mandatory)] [string] $Url,
        [Parameter(Mandatory)] [string] $ServiceName,
        [int] $TimeoutSec = 90,
        [string] $LogHint = ""
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-HttpOk -Url $Url -TimeoutSec 2) { return $true }
        Start-Sleep -Milliseconds 800
    }
    Write-Host ""
    Write-Host "ERROR: $ServiceName did not become healthy within ${TimeoutSec}s at $Url" -ForegroundColor Red
    if ($LogHint) { Write-Host "       check its log: $LogHint" -ForegroundColor Red }
    return $false
}

function Get-ListenerPid {
    param([Parameter(Mandatory)] [int] $Port)
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
    return $null
}

function Wait-ListenerGone {
    param(
        [Parameter(Mandatory)] [int] $Port,
        [int] $TimeoutSec = 10
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-ListenerPid -Port $Port)) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return -not (Get-ListenerPid -Port $Port)
}

function Get-ProcessIdentity {
    param([Parameter(Mandatory)] [int] $ProcessId)
    return Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
}

function Test-PlatformOwned {
    # Returns $true only when the process is demonstrably part of this platform.
    #
    # The studio's venv python.exe is a redirector: the real process image is the
    # BASE interpreter with no repo path in exe or command line. Ownership is
    # therefore established by, in order:
    #   1. the studio pidfile (backend\data\studio.pid, written by the launcher
    #      for the exact listening PID) plus a uvicorn signature, or
    #   2. ancestry: a parent process whose command line lives under this repo
    #      (covers foreground launches via start-studio.ps1).
    # A process matching the uvicorn signature without either is NOT ours and is
    # never touched.
    param(
        [Parameter(Mandatory)] [int] $ProcessId,
        [Parameter(Mandatory)] [ValidateSet("studio", "n8n")] [string] $Kind,
        [Parameter(Mandatory)] [string] $RepoRoot
    )
    $proc = Get-ProcessIdentity -ProcessId $ProcessId
    if (-not $proc) { return $false }
    $cmd = [string]$proc.CommandLine
    $exe = [string]$proc.ExecutablePath

    if ($Kind -eq "studio") {
        if (($cmd -notmatch "uvicorn") -or ($cmd -notmatch "app\.main:app")) { return $false }

        $pidFile = Join-Path $RepoRoot "backend\data\studio.pid"
        if (Test-Path $pidFile) {
            try {
                if ([int](Get-Content $pidFile -ErrorAction Stop) -eq $ProcessId) { return $true }
            } catch {}
        }

        $cursor = $proc
        $cursorCmd = $cmd
        $cursorExe = $exe
        for ($i = 0; $i -lt 3 -and $cursor; $i++) {
            if (($cursorCmd -like "*$RepoRoot*") -or ($cursorExe -like "*$RepoRoot*")) { return $true }
            if (-not $cursor.ParentProcessId) { break }
            $cursor = Get-ProcessIdentity -ProcessId $cursor.ParentProcessId
            if ($cursor) {
                $cursorCmd = [string]$cursor.CommandLine
                $cursorExe = [string]$cursor.ExecutablePath
            }
        }
        return $false
    }
    if ($Kind -eq "n8n") {
        $npmTree = Join-Path $env:APPDATA "npm"
        $ours = ($cmd -like "*$npmTree*") -or ($exe -like "*$npmTree*")
        return ($cmd -match "n8n") -and $ours
    }
    return $false
}

function Start-Detached {
    # Starts a fully detached process via WMI: it gets a fresh console and
    # inherits NO pipe handles from the caller. This matters because services
    # that keep the caller's stdout alive (e.g. a cmd wrapper around n8n)
    # otherwise block anyone reading that pipe until they exit.
    # ShowWindow=0 keeps that console HIDDEN - console apps would otherwise
    # appear on the desktop, and closing such a window kills the service.
    # Callers must redirect stdout/stderr to a log file themselves
    # (cmd /c "... >> log 2>&1") so nothing is lost while hidden.
    # NOTE: the startup object MUST go through the [wmiclass] COM path -
    # Invoke-CimMethod rejects client-only Win32_ProcessStartup instances
    # with "Type mismatch" (verified on PS 5.1).
    param([Parameter(Mandatory)] [string] $CommandLine)
    $created = $false
    try {
        $startup = ([wmiclass]"Win32_ProcessStartup").CreateInstance()
        $startup.ShowWindow = 0
        $result = ([wmiclass]"Win32_Process").Create($CommandLine, $null, $startup)
        if ($result.ReturnValue -eq 0) {
            $created = $true
            $pidResult = [int]$result.ProcessId
        }
    } catch {}
    if (-not $created) {
        # Fallback: start WITHOUT the hidden flag rather than not starting at
        # all. A visible console is recoverable; a dead platform is not.
        Write-Warning "hidden start failed - starting with a visible console instead."
        $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $CommandLine }
        if ($result.ReturnValue -ne 0) {
            throw "detached start failed (Win32_Process.Create returned $($result.ReturnValue))"
        }
        $pidResult = [int]$result.ProcessId
    }
    return $pidResult
}

function Prune-ServiceLogs {
    # Keeps only the newest $Keep files per SERVICE log pattern so per-start
    # logs cannot grow unbounded. Patterns are deliberately narrow: per-job
    # audit logs (32-hex names) and test logs never match and are never
    # deleted by this function.
    param(
        [Parameter(Mandatory)] [string] $LogsDir,
        [int] $Keep = 20
    )
    foreach ($pattern in @("uvicorn-*.log", "n8n-*.log")) {
        try {
            $files = @(Get-ChildItem $LogsDir -Filter $pattern -File -ErrorAction Stop |
                Sort-Object LastWriteTime -Descending)
            if ($files.Count -gt $Keep) {
                $files | Select-Object -Skip $Keep | Remove-Item -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }
}

function Get-Confirmation {
    # Ask the user y/N with a hard timeout. Never blocks indefinitely:
    # timeout, no console, or redirected input all mean "No" (safe default:
    # active work is never interrupted without an explicit yes).
    param(
        [Parameter(Mandatory)] [string] $Question,
        [int] $TimeoutSec = 30
    )
    if ([Console]::IsInputRedirected) {
        Write-Host "(input is redirected - cannot ask: $Question defaulting to No)"
        return $false
    }
    Write-Host "$Question (y/N) - answering No automatically in $TimeoutSec s"
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    try {
        while ((Get-Date) -lt $deadline) {
            if ([Console]::KeyAvailable) {
                $key = [Console]::ReadKey($true)
                if ($key.KeyChar -eq "y" -or $key.KeyChar -eq "Y") { return $true }
                if ($key.KeyChar -eq "n" -or $key.KeyChar -eq "N" -or $key.Key -eq "Enter") { return $false }
            }
            Start-Sleep -Milliseconds 100
        }
    } catch {
        return $false
    }
    Write-Host "(timeout - No)"
    return $false
}

function Write-StudioPidFile {
    param(
        [Parameter(Mandatory)] [string] $RepoRoot,
        [Parameter(Mandatory)] [int] $ProcessId
    )
    $dataDir = Join-Path $RepoRoot "backend\data"
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
    Set-Content -Path (Join-Path $dataDir "studio.pid") -Value $ProcessId -Encoding Ascii
}
