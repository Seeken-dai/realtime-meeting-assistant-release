<#
.SYNOPSIS
  G6 热词短会会后一键评分（读本机 SQLite，不上传音频）。

.EXAMPLE
  .\scripts\run-g6-hotword-check.ps1
  .\scripts\run-g6-hotword-check.ps1 -MeetingId meeting-1785999571869-kfd2ll
#>
[CmdletBinding()]
param(
    [string]$MeetingId = "",
    [string]$Terms = "",
    [double]$MinTermRecall = 1.0,
    [double]$MinSeconds = 40,
    # 把最近 N 场「热词验收」类短会转写合并后再判（适合补录漏读词）
    [int]$UnionLast = 0
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$pocRoot = Join-Path $projectRoot "poc"
$pythonPath = Join-Path $pocRoot ".venv\Scripts\python.exe"
$scriptPath = Join-Path $pocRoot "eval_hotword_from_db.py"
$defaultTerms = Join-Path $pocRoot "eval\hotword_targets.example.json"
$outDir = Join-Path $pocRoot "eval\reports"

if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw "找不到 poc\.venv\Scripts\python.exe，请先在 poc 下创建虚拟环境。"
}
if (-not (Test-Path -LiteralPath $scriptPath)) {
    throw "找不到 eval_hotword_from_db.py"
}

if (-not $Terms) {
    $Terms = $defaultTerms
}
if (-not (Test-Path -LiteralPath $Terms)) {
    throw "找不到词表文件: $Terms"
}

$env:PYTHONIOENCODING = "utf-8"
$env:PYTHONUTF8 = "1"

$argsList = @(
    $scriptPath,
    "--terms", $Terms,
    "--out-dir", $outDir,
    "--min-term-recall", "$MinTermRecall",
    "--require-hotwords-loaded"
)

if ($MeetingId) {
    $argsList += @("--meeting-id", $MeetingId)
} elseif ($UnionLast -gt 0) {
    $argsList += @("--union-last", "$UnionLast", "--min-seconds", "$MinSeconds")
} else {
    # 短会口播常在 40～70 秒
    $argsList += @("--latest", "--min-seconds", "$MinSeconds")
}

Write-Host "G6 hotword check..." -ForegroundColor Cyan
Write-Host "  terms: $Terms"
if ($MeetingId) {
    Write-Host "  meeting: $MeetingId"
} elseif ($UnionLast -gt 0) {
    Write-Host "  meeting: (union last $UnionLast, >= ${MinSeconds}s)"
} else {
    Write-Host "  meeting: (latest >= ${MinSeconds}s)"
}

& $pythonPath @argsList
$code = $LASTEXITCODE
if ($code -eq 0) {
    Write-Host "G6 HOTWORD CHECK PASSED" -ForegroundColor Green
} else {
    Write-Host "G6 HOTWORD CHECK FAILED (exit $code). See poc\eval\reports\" -ForegroundColor Red
}
exit $code
