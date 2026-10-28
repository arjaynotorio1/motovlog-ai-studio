# Motovlog AI Platform launcher (Windows)
# Starts the complete local platform with one command:
#   1. Motovlog AI Studio (native, detached, logs under backend\data\logs)
#   2. n8n (native npm installation, detached)
# Waits for both to be healthy, then opens the studio in the browser.
#
# Publishing stays DISABLED unless -EnablePublishing is passed. See README.
# Docker is not used. n8n data lives in %USERPROFILE%\.n8n and is never touched
# beyond letting n8n itself manage it.
param(
    [int]$Port = 8000,
    [int]$N8nPort = 5678,
    [switch]$NoBrowser,
    [switch]$Rebuild,
    [switch]$EnablePublishing
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $repoRoot "backend"
$logs = Join-Path $backend "data\logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
. (Join-Path $PSScriptRoot "common.ps1")

Write-Host "== Motovlog AI Platform =="

# ---------------------------------------------------------------------------
# 1. Studio
# ---------------------------------------------------------------------------
$studioPid = Get-ListenerPid -Port $Port
if ($studioPid) {
    if (Test-PlatformOwned -ProcessId $studioPid -Kind "studio" -RepoRoot $repoRoot) {
        Write-Host "[studio] already running (pid $studioPid) - reusing it."
    } else {
        Write-Host "ERROR: port $Port is used by an unrecognized process (pid $studioPid)." -ForegroundColor Red
        Write-Host "       This launcher only starts or reuses processes it owns." -ForegroundColor Red
        Write-Host "       Stop that process yourself, or re-run with -Port <other>." -ForegroundColor Red
        exit 1
    }
} else {
    $venvPython = Initialize-StudioBackend -RepoRoot $repoRoot -Rebuild:$Rebuild

    if ($EnablePublishing) {
        # The studio is started via WMI (Start-Detached), which does NOT
        # inherit this session's environment. Publishing intent therefore
        # travels via a non-secret marker file; the SECRET itself is read by
        # the backend straight from the OS credential store - never a file.
        $webhookSecret = & $venvPython -c "import sys; sys.path.insert(0, r'$backend'); from app.providers import secrets; import uuid; s = secrets.get_secret('n8n_webhook_secret'); s = s or (lambda v: (secrets.set_secret('n8n_webhook_secret', v), v)[1])(uuid.uuid4().hex); print('ok' if s else '')"
        if ($LASTEXITCODE -ne 0 -or -not $webhookSecret) {
            Write-Warning "[publish] could not provision the webhook secret from the OS credential store; publishing stays disabled."
        } else {
            $marker = Join-Path $backend "data\publish_config.json"
            @{ webhook_url = "http://127.0.0.1:$N8nPort/webhook/motovlog-publish" } | ConvertTo-Json | Set-Content -Path $marker -Encoding Ascii
            Write-Host "[publish] enabled: webhook URL http://127.0.0.1:$N8nPort/webhook/motovlog-publish (secret read from credential store by the backend)"
        }
    } else {
        $marker = Join-Path $backend "data\publish_config.json"
        if (Test-Path $marker) {
            Remove-Item $marker -Force
            Write-Host "[publish] disabled for this session (publishing marker removed)."
        }
    }

    Write-Host "[studio] starting detached on http://127.0.0.1:$Port ..."
    # WMI start: fully detached, no inherited handles, no cmd quoting traps.
    # --app-dir removes the working-directory dependency. Console output is
    # not captured; job-level logs live under data\logs and errors surface
    # through the health gate (run start-studio.ps1 for interactive output).
    $cmdline = "`"$venvPython`" -m uvicorn --app-dir `"$backend`" app.main:app --host 127.0.0.1 --port $Port"
    $null = Start-Detached -CommandLine $cmdline
}

if (-not (Wait-ForHttpOk -Url "http://127.0.0.1:$Port/api/health" -ServiceName "Studio" -TimeoutSec 120 `
        -LogHint "$logs\uvicorn-*.log")) {
    Write-Host "Platform start incomplete: studio is not healthy." -ForegroundColor Red
    exit 1
}
$studioPid = Get-ListenerPid -Port $Port
Write-StudioPidFile -RepoRoot $repoRoot -ProcessId $studioPid
Write-Host "[studio] healthy (pid $studioPid)."

# ---------------------------------------------------------------------------
# 2. n8n (native npm installation)
# ---------------------------------------------------------------------------
$n8nPid = Get-ListenerPid -Port $N8nPort
if ($n8nPid) {
    if (Test-PlatformOwned -ProcessId $n8nPid -Kind "n8n" -RepoRoot $repoRoot) {
        Write-Host "[n8n]    already running on http://127.0.0.1:$N8nPort (pid $n8nPid) - reusing it."
    } else {
        Write-Warning "[n8n]    port $N8nPort is used by an unrecognized process (pid $n8nPid) - leaving it alone."
        Write-Warning "         n8n not started. The studio remains fully usable except real publishing."
    }
} else {
    $n8nBin = Join-Path $env:APPDATA "npm\node_modules\n8n\bin\n8n"
    if (-not (Test-Path $n8nBin)) {
        Write-Warning "[n8n]    n8n is not installed (npm install -g n8n). Continuing without it."
        Write-Warning "         The studio works fully except real publishing."
    } else {
        $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
        if (-not $nodeExe) {
            Write-Warning "[n8n]    node.exe not found on PATH - cannot start n8n."
        } else {
            Write-Host "[n8n]    starting detached on http://127.0.0.1:$N8nPort ..."
            $cmdline = "`"$nodeExe`" `"$n8nBin`" start --port $N8nPort"
            $null = Start-Detached -CommandLine $cmdline
        }
    }
}

if (Test-Path (Join-Path $env:APPDATA "npm\node_modules\n8n\bin\n8n")) {
    if (-not (Wait-ForHttpOk -Url "http://127.0.0.1:$N8nPort/healthz" -ServiceName "n8n" -TimeoutSec 180)) {
        Write-Warning "[n8n]    not healthy - the studio remains fully usable except real publishing."
        Write-Warning "         First n8n start can take a while; re-run this script to retry."
    } else {
        Write-Host "[n8n]    healthy (n8n editor: http://127.0.0.1:$N8nPort)."
        if ($EnablePublishing) {
            # healthz can be green before n8n registers the active workflow's
            # production webhook - publishing would 404. Poll until the
            # endpoint exists (any non-404 response proves registration).
            Write-Host "[publish] waiting for the n8n webhook endpoint to register..."
            $deadline = (Get-Date).AddSeconds(60)
            $registered = $false
            while ((Get-Date) -lt $deadline -and -not $registered) {
                try {
                    $null = Invoke-WebRequest -Uri "http://127.0.0.1:$N8nPort/webhook/motovlog-publish" -Method Post -Body "{}" -ContentType "application/json" -TimeoutSec 5 -UseBasicParsing
                    $registered = $true
                } catch {
                    $code = 0
                    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
                    if ($code -ne 404 -and $code -ne 0) { $registered = $true }
                    else { Start-Sleep -Milliseconds 800 }
                }
            }
            if ($registered) { Write-Host "[publish] webhook endpoint ready." }
            else { Write-Warning "[publish] /webhook/motovlog-publish did not register within 60s - is the n8n workflow active?" }
        }
    }
}

# ---------------------------------------------------------------------------
# 3. Done
# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "Platform ready:" -ForegroundColor Green
Write-Host "  Studio:  http://127.0.0.1:$Port"
if (Test-HttpOk -Url "http://127.0.0.1:$N8nPort/healthz" -TimeoutSec 2) {
    Write-Host "  n8n:     http://127.0.0.1:$N8nPort"
}
if (-not $EnablePublishing) {
    Write-Host "  Publishing: disabled (start with -EnablePublishing after the dry-run test succeeds)."
}
Write-Host "  Logs:    $logs"

if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port" }
exit 0
