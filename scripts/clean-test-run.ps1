# Safely review or delete disposable backend/data/test-run session folders.
param(
    [switch]$Delete,
    [int]$KeepLatest = 0,
    [string]$Manifest = ""
)
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$python = Join-Path $repoRoot "backend\.venv\Scripts\python.exe"
$script = Join-Path $repoRoot "backend\scripts\clean_test_run.py"
if (-not (Test-Path $python)) { Write-Error "backend venv python not found: $python"; exit 1 }
$argsList = @($script)
if ($Delete) { $argsList += "--delete" }
if ($KeepLatest -gt 0) { $argsList += @("--keep-latest", "$KeepLatest") }
if ($Manifest) { $argsList += @("--manifest", $Manifest) }
& $python @argsList
exit $LASTEXITCODE
