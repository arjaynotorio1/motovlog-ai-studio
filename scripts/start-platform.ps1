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

function Main {
    Write-Host "== Motovlog AI Platform =="

    # -----------------------------------------------------------------------
    # 1. Studio
    # -----------------------------------------------------------------------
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
        # WMI start with a HIDDEN console (ShowWindow=0, see Start-Detached).
        # The cmd wrapper redirects stdout+stderr to a per-start service log so
        # nothing is lost while the console is invisible. --app-dir removes the
        # working-directory dependency.
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        $studioLog = Join-Path $logs "uvicorn-$stamp.log"
        $cmdline = "C:\Windows\System32\cmd.exe /c `"`"$venvPython`" -m uvicorn --app-dir `"$backend`" app.main:app --host 127.0.0.1 --port $Port >> `"$studioLog`" 2>&1`""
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

    # -----------------------------------------------------------------------
    # 2. n8n (native npm installation)
    # -----------------------------------------------------------------------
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
                # Hidden console + captured output, same pattern as the studio.
                $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
                $n8nLog = Join-Path $logs "n8n-$stamp.log"
                $cmdline = "C:\Windows\System32\cmd.exe /c `"`"$nodeExe`" `"$n8nBin`" start --port $N8nPort >> `"$n8nLog`" 2>&1`""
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

    # -----------------------------------------------------------------------
    # 3. Housekeeping + done
    # -----------------------------------------------------------------------
    Prune-ServiceLogs -LogsDir $logs -Keep 20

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
}

# ---------------------------------------------------------------------------
# Startup mutex: two launcher runs racing each other both pass the listener
# check and the loser dies noisily on a bind conflict. The lock holds the
# launcher PID; a stale or dead holder is taken over automatically, so a
# crashed launcher can never leave the platform permanently unstartable.
# ---------------------------------------------------------------------------
$lockPath = Join-Path $backend "data\launcher.lock"
if (Test-Path $lockPath) {
    $lockPid = 0
    $lockTime = [datetime]::MinValue
    try {
        $lockContent = Get-Content $lockPath -ErrorAction Stop
        $lockPid = [int]$lockContent[0]
        $lockTime = [datetime]$lockContent[1]
    } catch {}
    $holderAlive = ($lockPid -gt 0) -and (Get-Process -Id $lockPid -ErrorAction SilentlyContinue)
    $lockFresh = (((Get-Date) - $lockTime).TotalMinutes -lt 10)
    if ($holderAlive -and $lockFresh) {
        Write-Host "Another launcher run (pid $lockPid) appears to be active - not starting a duplicate."
        Write-Host "If this is wrong (e.g. after a crash), delete $lockPath and re-run."
        exit 0
    }
}
Set-Content -Path $lockPath -Value "$PID`n$((Get-Date).ToString('o'))" -Encoding Ascii

try {
    Main
} finally {
    Remove-Item $lockPath -Force -ErrorAction SilentlyContinue
}
