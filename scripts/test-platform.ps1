# M9 lifecycle test suite for the Motovlog AI Platform.
# Runs real start/stop scenarios against the real scripts and services.
# Usage:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-platform.ps1
# Leaves the platform RUNNING (publishing disabled) when all tests finish.

$ErrorActionPreference = "Continue"
$repoRoot = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $repoRoot "backend"
$venvPython = Join-Path $backend ".venv\Scripts\python.exe"
. (Join-Path $PSScriptRoot "common.ps1")
$trace = Join-Path $backend "data\logs\m9-trace.log"
Start-Transcript -Path $trace -Force | Out-Null
$script:failures = 0
$script:pass = 0

function Assert-True {
    param([Parameter(Mandatory)] [bool] $Condition, [Parameter(Mandatory)] [string] $Name, [string] $Detail = "")
    if ($Condition) {
        $script:pass++
        Write-Host "  PASS  $Name"
    } else {
        $script:failures++
        Write-Host "  FAIL  $Name $Detail" -ForegroundColor Red
    }
}

function Invoke-PlatformScript {
    # Runs a platform script as a child with output captured to FILES.
    # The child's working directory is the scripts folder and the script is
    # passed as .\name.ps1, so no argument ever contains a space - PS 5.1's
    # native quoting of spaced paths is unreliable and must not be relied on.
    # File redirection (not pipes) because descendant services inherit the
    # handles; a pipe would never reach EOF while a service is alive.
    param([Parameter(Mandatory)] [string] $Script, [string[]] $ExtraArgs = @())
    $stamp = [System.IO.Path]::GetRandomFileName()
    $outF = Join-Path $env:TEMP "m9-$stamp.out.log"
    $errF = Join-Path $env:TEMP "m9-$stamp.err.log"
    $childArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ".\$Script") + $ExtraArgs
    $proc = Start-Process powershell -ArgumentList $childArgs -WorkingDirectory $PSScriptRoot `
        -NoNewWindow -Wait -PassThru -RedirectStandardOutput $outF -RedirectStandardError $errF
    $text = ""
    try {
        $text = (Get-Content $outF -Raw -ErrorAction SilentlyContinue) + "`n" + (Get-Content $errF -Raw -ErrorAction SilentlyContinue)
    } catch {}
    Remove-Item $outF, $errF -Force -ErrorAction SilentlyContinue
    return @{ Text = [string]$text; Exit = $proc.ExitCode }
}

function Get-Health {
    try { return Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/health" -TimeoutSec 3 } catch { return $null }
}

# ---------------------------------------------------------------------------
Write-Host "== M9 lifecycle tests =="
$sw = [System.Diagnostics.Stopwatch]::StartNew()

# preservation snapshot BEFORE anything
$reelsBefore = (Get-ChildItem "E:\Reels" -Directory -ErrorAction SilentlyContinue).Count
$suiteFilesBefore = (Get-ChildItem "C:\Users\pcuser\Documents\Skills\motovlog-production-suite" -Recurse -File -ErrorAction SilentlyContinue).Count
$dbBefore = (Get-Item (Join-Path $backend "data\app.db") -ErrorAction SilentlyContinue).Length

# fixture clip: long enough that a render stays running during the stop test
$fixture = Join-Path $env:TEMP "m9-fixture.mp4"
ffmpeg -y -v error -f lavfi -i "testsrc2=size=640x360:rate=30:duration=120" -f lavfi -i "sine=frequency=440:duration=120" -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -shortest $fixture 2>$null
Assert-True (Test-Path $fixture) "fixture clip generated"

# ---------------------------------------------------------------------------
Write-Host "`n[T1] cold start"
$null = Invoke-PlatformScript "stop-platform.ps1" @("-Force")
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser")
$health = Get-Health
Assert-True ($r.Exit -eq 0) "start-platform exits 0" "exit=$($r.Exit)"
Assert-True ($null -ne $health -and $health.status -eq "ok") "studio healthy after cold start"
Assert-True (Test-HttpOk -Url "http://127.0.0.1:5678/healthz" -TimeoutSec 3) "n8n healthy after cold start"
$l1 = Get-ListenerPid -Port 8000
Start-Sleep -Milliseconds 300
$l2 = Get-ListenerPid -Port 8000
Assert-True ($l1 -eq $l2 -and $null -ne $l1) "exactly one studio listener"

# ---------------------------------------------------------------------------
Write-Host "`n[T2] repeated start is idempotent"
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser")
Assert-True ($r.Exit -eq 0) "second start exits 0"
Assert-True ($r.Text -match "already running") "reuses the running studio"
$health = Get-Health
Assert-True ($null -ne $health -and $health.status -eq "ok") "studio still healthy"
Assert-True (Test-HttpOk -Url "http://127.0.0.1:5678/healthz" -TimeoutSec 3) "n8n still healthy"

# ---------------------------------------------------------------------------
Write-Host "`n[T3] publishing stays off unless explicitly enabled; secret never printed"
$secret = & $venvPython -c "import sys; sys.path.insert(0, r'$backend'); from app.providers import secrets; import uuid; s = secrets.get_secret('n8n_webhook_secret') or (lambda v: (secrets.set_secret('n8n_webhook_secret', v), v)[1])(uuid.uuid4().hex); print(s)"
Assert-True ($secret.Length -ge 32) "webhook secret provisioned in credential store"
$health = Get-Health
Assert-True ($health.n8n_webhook_configured -eq $false) "publishing disabled on normal start"
$null = Invoke-PlatformScript "stop-platform.ps1" @("-Force")
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser", "-EnablePublishing")
$health = Get-Health
Assert-True ($health.n8n_webhook_configured -eq $true) "-EnablePublishing configures the webhook"
Assert-True (-not $r.Text.Contains($secret)) "secret value never appears in launcher output"
$null = Invoke-PlatformScript "stop-platform.ps1" @("-Force")
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser")
$health = Get-Health
Assert-True ($health.n8n_webhook_configured -eq $false) "publishing back off after restart without the flag"

# ---------------------------------------------------------------------------
Write-Host "`n[T4] port conflict: foreign process on 5678 is never touched"
$null = Invoke-PlatformScript "stop-platform.ps1" @("-Force")
$dummy = Start-Process -FilePath $venvPython -ArgumentList "-m", "http.server", "5678", "--bind", "127.0.0.1" -WindowStyle Hidden -PassThru
Start-Sleep -Seconds 2
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser")
$health = Get-Health
Assert-True ($null -ne $health -and $health.status -eq "ok") "studio starts despite n8n port conflict"
Assert-True ($r.Text -match "unrecognized") "conflict is reported as unrecognized, not killed"
Assert-True (-not $dummy.HasExited) "foreign process on 5678 survived"
Stop-Process -Id $dummy.Id -Force -ErrorAction SilentlyContinue
Assert-True ($null -eq (Get-ListenerPid -Port 5678)) "port 5678 free again after test"

# ---------------------------------------------------------------------------
Write-Host "`n[T5] active work blocks stop without -Force"
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser")
$runTag = Get-Date -Format "yyyyMMdd-HHmmss"
$script:testProjectName = "M9 lifecycle $runTag"
$proj = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/projects" -ContentType "application/json" -Body (@{ name = $script:testProjectName; duration_s = 10 } | ConvertTo-Json)
$script:testProjectId = $proj.id
$null = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/projects/$($proj.id)/media" -ContentType "application/json" -Body (@{ source_path = $fixture } | ConvertTo-Json)
$job = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/projects/$($proj.id)/jobs" -ContentType "application/json" -Body (@{ job_type = "fast_reel"; options = @{ duration_s = 6; pace = "fast"; music_mode = "none" } } | ConvertTo-Json)
Start-Sleep -Seconds 2
$health = Get-Health
$r = Invoke-PlatformScript "stop-platform.ps1"
$refused = ($r.Exit -eq 2) -and ($r.Text -match "refusing|cancelled|ATTENTION")
$jobNow = Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/jobs/$($job.id)"
$studioStillUp = ($null -ne (Get-Health))
Assert-True ($refused -or $jobNow.status -ne "running") "stop refuses while a render is active (or job already finished)" "exit=$($r.Exit) text=$($r.Text.Substring(0, [Math]::Min(300, $r.Text.Length)))"
Assert-True $studioStillUp "studio kept running after refusal"
if ($refused) { Assert-True ($jobNow.status -in @("running", "succeeded")) "active job was not interrupted" }

# let the job finish, then verify it succeeded
$deadline = (Get-Date).AddSeconds(420)
do {
    Start-Sleep -Seconds 5
    $jobNow = Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/jobs/$($job.id)"
} while ($jobNow.status -in @("queued", "running") -and (Get-Date) -lt $deadline)
Assert-True ($jobNow.status -eq "succeeded") "render completed while platform stayed up (browser-independent)"

# ---------------------------------------------------------------------------
Write-Host "`n[T6] graceful stop, repeated stop"
$r = Invoke-PlatformScript "stop-platform.ps1" @("-Force")
Assert-True ($r.Exit -eq 0) "graceful stop exits 0"
Assert-True ($null -eq (Get-Health)) "studio down after stop"
Assert-True ($null -eq (Get-ListenerPid -Port 5678)) "n8n down after stop"
$r = Invoke-PlatformScript "stop-platform.ps1" @("-Force")
Assert-True ($r.Exit -eq 0) "repeated stop exits 0"
Assert-True ($r.Text -match "not running") "repeated stop reports nothing running"

# ---------------------------------------------------------------------------
Write-Host "`n[T7] restart recovery and data preservation"
$r = Invoke-PlatformScript "start-platform.ps1" @("-NoBrowser")
Assert-True ($r.Exit -eq 0) "platform restarts cleanly"
$health = Get-Health
Assert-True ($null -ne $health -and $health.status -eq "ok") "studio healthy after restart"
$projects = (Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/projects").projects
Assert-True (@($projects | Where-Object id -eq $script:testProjectId).Count -eq 1) "this run's project survived restart"
$reelsAfter = (Get-ChildItem "E:\Reels" -Directory -ErrorAction SilentlyContinue).Count
$suiteFilesAfter = (Get-ChildItem "C:\Users\pcuser\Documents\Skills\motovlog-production-suite" -Recurse -File -ErrorAction SilentlyContinue).Count
Assert-True ($reelsAfter -le ($reelsBefore + 1)) "E:\Reels preserved apart from this run's own project ($reelsBefore -> $reelsAfter dirs)"
Assert-True ($suiteFilesAfter -eq $suiteFilesBefore) "production suite untouched ($suiteFilesBefore files)"
Assert-True ((Get-Item (Join-Path $backend "data\app.db")).Length -ge $dbBefore) "SQLite database preserved"
$integrity = & $venvPython -c "import sqlite3; c = sqlite3.connect(r'$backend\data\app.db'); print(c.execute('PRAGMA integrity_check').fetchone()[0])"
Assert-True ($integrity -eq "ok") "SQLite integrity check ok"
$keyOk = & $venvPython -c "import sys; sys.path.insert(0, r'$backend'); from app.providers import secrets; print('yes' if secrets.has_secret('zai_glm') else 'no')"
Assert-True ($keyOk -eq "yes") "provider key still stored in Windows Credential Manager"

# ---------------------------------------------------------------------------
$sw.Stop()
Write-Host ""
Write-Host "== results: $($script:pass) passed, $script:failures failed ($([int]$sw.Elapsed.TotalSeconds)s) ==" -ForegroundColor $(if ($script:failures -eq 0) { "Green" } else { "Red" })
Stop-Transcript | Out-Null
exit $(if ($script:failures -eq 0) { 0 } else { 1 })
