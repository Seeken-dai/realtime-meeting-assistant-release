[CmdletBinding()]
param(
    [string]$OutDir = "",
    [switch]$RequireTripleTrack
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$pocRoot = Join-Path $projectRoot "poc"
$pythonPath = Join-Path $pocRoot ".venv\Scripts\python.exe"
$evalScript = Join-Path $pocRoot "eval_real_meetings.py"
$testModule = "tests.test_eval_real_meetings"
$trackScript = Join-Path $pocRoot "verify_online_tracks.py"

if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw "poc\.venv\Scripts\python.exe was not found."
}

if (-not $OutDir) {
    $OutDir = Join-Path $pocRoot "eval\real_meeting_runs"
}
$resolvedOutDir = [System.IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $resolvedOutDir | Out-Null

$env:PYTHONIOENCODING = "utf-8"
$env:PYTHONUTF8 = "1"

Write-Host "Running privacy-safe real meeting smoke test..." -ForegroundColor Cyan
Push-Location -LiteralPath $pocRoot
try {
    & $pythonPath -m $testModule
}
finally {
    Pop-Location
}
if ($LASTEXITCODE -ne 0) {
    throw "The anonymous evaluator unit test failed."
}

Write-Host "Building local anonymous report (no ASR/LLM/model calls)..." -ForegroundColor Cyan
& $pythonPath $evalScript --out-dir $resolvedOutDir
if ($LASTEXITCODE -ne 0) {
    throw "The real meeting evaluation gate failed; inspect report.json/report.md."
}

Write-Host "Checking online three-track lifecycle (aggregate PCM stats only)..." -ForegroundColor Cyan
$trackArgs = @(
    $trackScript,
    "--out-json", (Join-Path $resolvedOutDir "online_tracks.json"),
    "--out-md", (Join-Path $resolvedOutDir "online_tracks.md")
)
if ($RequireTripleTrack) {
    $trackArgs += "--require-triple-track"
}
& $pythonPath @trackArgs
if ($LASTEXITCODE -ne 0) {
    if ($RequireTripleTrack) {
        throw "The required online three-track acceptance failed; inspect online_tracks.json/online_tracks.md."
    }
    throw "The online track verifier failed unexpectedly."
}

Write-Host "Quantifying timeline axis on meetings >= 10 minutes..." -ForegroundColor Cyan
& $pythonPath (Join-Path $pocRoot "eval_timeline_axis.py") `
    --min-seconds 600 `
    --anchors 15 `
    --out (Join-Path $resolvedOutDir "timeline_axis.json") `
    --out-md (Join-Path $resolvedOutDir "timeline_axis.md")
# Timeline soft gate is observational for historical archives; do not fail the suite.
if ($LASTEXITCODE -ne 0) {
    Write-Host "Timeline soft gate did not pass on all meetings; see timeline_axis.md (non-blocking)." -ForegroundColor Yellow
}

Write-Host "Evaluating long-meeting engineering stability (>=40m x2, total>=90m)..." -ForegroundColor Cyan
& $pythonPath (Join-Path $pocRoot "eval_long_meeting.py") `
    --min-seconds 2400 `
    --require-count 2 `
    --out-dir $resolvedOutDir
if ($LASTEXITCODE -ne 0) {
    throw "Long-meeting engineering gate failed; inspect long_meeting.md."
}

Write-Host "Scoring hotword presence on existing meetings (observational)..." -ForegroundColor Cyan
& $pythonPath (Join-Path $pocRoot "eval_hotword_from_db.py") `
    --min-seconds 300 `
    --out-dir (Join-Path $pocRoot "eval\reports")
if ($LASTEXITCODE -ne 0) {
    throw "Hotword DB scorer failed unexpectedly."
}

Write-Host "REAL REGRESSION PASSED" -ForegroundColor Green
Write-Host "Local report: $resolvedOutDir"
