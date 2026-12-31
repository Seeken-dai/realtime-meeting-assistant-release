[CmdletBinding()]
param(
    [switch]$DirOnly,
    [switch]$KeepUnpacked
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$appRoot = Join-Path $projectRoot "app"
$pocRoot = Join-Path $projectRoot "poc"
$stagingRoot = Join-Path $projectRoot "release\staging"
$runtimeRoot = Join-Path $stagingRoot "runtime"
$runtimePocRoot = Join-Path $runtimeRoot "poc"

function Require-Path {
    param([string]$Path, [string]$Message)
    if (-not (Test-Path -LiteralPath $Path)) {
        throw $Message
    }
}

function Copy-RuntimeFile {
    param([string]$Name)
    $source = Join-Path $pocRoot $Name
    Require-Path $source "Missing runtime file: $source"
    Copy-Item -LiteralPath $source -Destination (Join-Path $runtimePocRoot $Name) -Force
}

function Remove-StagedPath {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $resolvedTarget = (Resolve-Path -LiteralPath $Path).Path
    $allowedRoot = [System.IO.Path]::GetFullPath($stagingRoot).TrimEnd('\') + '\'
    if (-not $resolvedTarget.StartsWith($allowedRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to clean path outside staging: $resolvedTarget"
    }
    Remove-Item -LiteralPath $resolvedTarget -Recurse -Force
}

Set-Location -LiteralPath $projectRoot

Require-Path (Join-Path $appRoot "package.json") "app\package.json is missing."
Require-Path (Join-Path $appRoot "node_modules\electron-builder\package.json") "electron-builder is missing. Run: cd app; npm install"
Require-Path (Join-Path $pocRoot ".venv\Scripts\python.exe") "poc\.venv is missing. Install the Python runtime first."

$package = Get-Content -Raw -LiteralPath (Join-Path $appRoot "package.json") | ConvertFrom-Json
$version = $package.version
if (-not $version) {
    throw "app/package.json has no version field."
}
$versionTag = "V$version"
$outputRoot = Join-Path $projectRoot "release\$versionTag"

Write-Host ""
Write-Host "========================================"
Write-Host "  Meeting Copilot - $versionTag Windows Pack"
Write-Host "========================================"
Write-Host ""

$requiredModels = @(
    "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
    "silero_vad_v5.onnx"
)
foreach ($model in $requiredModels) {
    Require-Path (Join-Path $pocRoot "models\$model") "Missing local model: poc\models\$model"
}

if (Test-Path -LiteralPath $stagingRoot) {
    $resolvedStaging = (Resolve-Path -LiteralPath $stagingRoot).Path
    $resolvedRelease = (Resolve-Path -LiteralPath (Join-Path $projectRoot "release")).Path
    if (-not $resolvedStaging.StartsWith($resolvedRelease.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to clean staging path outside the workspace: $resolvedStaging"
    }
    Remove-Item -LiteralPath $stagingRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $runtimePocRoot -Force | Out-Null

# Copy only Python files needed at runtime; never include local config.py or API keys.
$runtimePythonFiles = @(
    "asr_aliyun.py", "asr_aliyun_file.py", "asr_hotwords.py", "asr_local.py", "asr_xfyun_llm.py",
    "audio_clock.py", "audio_constants.py", "audio_dsp.py",
    "audio_recorder.py", "base.py", "clean_transcript.py", "desktop_bridge.py",
    "diarize_offline.py", "document_extract.py", "enroll_voice.py", "generate_minutes.py",
    "knowledge_base.py", "mic_stream.py", "model_catalog.py",
    "online_audio_stream.py", "providers.py", "service_check.py", "speaker_me.py",
    "startup_timing.py", "suggest.py", "suggestion_benchmark.py", "turn_split.py", "warmup_meeting.py"
)
foreach ($file in $runtimePythonFiles) { Copy-RuntimeFile $file }
Copy-RuntimeFile "local_asr_models.json"

New-Item -ItemType Directory -Path (Join-Path $runtimePocRoot "models") -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $pocRoot "models\README.md") -Destination (Join-Path $runtimePocRoot "models\README.md") -Force
foreach ($model in $requiredModels) {
    Copy-Item -LiteralPath (Join-Path $pocRoot "models\$model") -Destination (Join-Path $runtimePocRoot "models\$model") -Force
}

Write-Host "[1/3] Building renderer..." -ForegroundColor Cyan
Push-Location -LiteralPath $appRoot
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "Renderer build failed." }
}
finally {
    Pop-Location
}

Write-Host "[2/3] Assembling a self-contained portable Python runtime..." -ForegroundColor Cyan

# 之前直接整拷 .venv：带 pyvenv.cfg、pip/setuptools 和开发垃圾，且依赖开发机
# 的绝对路径。这里改为从开发 .venv 解析标准 CPython 安装根（base_prefix），
# 组装一个真正独立可移植的运行时目录 poc\.python：
#   根级 python.exe / python3*.dll / vcruntime*.dll + 完整 DLLs + 标准库 Lib
#   + 开发 .venv 的第三方 site-packages（清理冗余包）。
# 主进程 main.cjs 优先探测 poc\.python\python.exe，找不到才回落 .venv。
# 隔离外部 Python 环境变量，防止宿主环境的 PYTHONPATH/PYTHONHOME 污染开发 .venv 解析或打包自检。
Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue
Remove-Item Env:PYTHONHOME -ErrorAction SilentlyContinue
$env:PYTHONDONTWRITEBYTECODE = "1"
$env:PYTHONNOUSERSITE = "1"

$devPython = Join-Path $pocRoot ".venv\Scripts\python.exe"
$basePrefix = (& $devPython -c "import sys; print(sys.base_prefix)").Trim()
if (-not (Test-Path -LiteralPath $basePrefix)) {
    throw "Resolved Python base prefix does not exist: $basePrefix"
}

$stagedPythonDir = Join-Path $runtimePocRoot ".python"
New-Item -ItemType Directory -Path $stagedPythonDir -Force | Out-Null

# 根级解释器与运行库（libcrypto/libssl 保证 ssl 模块在打包后可用）
$rootFilePatterns = @(
    "python.exe", "pythonw.exe", "python3*.dll", "vcruntime*.dll",
    "libcrypto*.dll", "libssl*.dll", "LICENSE.txt"
)
foreach ($pattern in $rootFilePatterns) {
    Get-ChildItem -LiteralPath $basePrefix -File -Filter $pattern -ErrorAction SilentlyContinue |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $stagedPythonDir $_.Name) -Force }
}

# 完整 DLLs 目录（标准库扩展模块 _ssl/_sqlite3 等 .pyd 都在这里）
Copy-Item -LiteralPath (Join-Path $basePrefix "DLLs") -Destination (Join-Path $stagedPythonDir "DLLs") -Recurse -Force

# 标准库：排除 site-packages 与开发/教学用包
$stagedLibDir = Join-Path $stagedPythonDir "Lib"
New-Item -ItemType Directory -Path $stagedLibDir -Force | Out-Null
$stdlibExclude = @(
    "site-packages", "test", "tests", "idlelib", "tkinter", "turtledemo",
    "venv", "ensurepip", "__pycache__"
)
Get-ChildItem -LiteralPath (Join-Path $basePrefix "Lib") -Force -ErrorAction SilentlyContinue |
    Where-Object { $stdlibExclude -notcontains $_.Name } |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $stagedLibDir -Recurse -Force }

# 开发 .venv 的第三方依赖包按原位拷入 site-packages
$devSitePackages = Join-Path $pocRoot ".venv\Lib\site-packages"
$stagedSitePackages = Join-Path $stagedPythonDir "Lib\site-packages"
New-Item -ItemType Directory -Path $stagedSitePackages -Force | Out-Null
Get-ChildItem -LiteralPath $devSitePackages -Force -ErrorAction SilentlyContinue |
    ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $stagedSitePackages -Recurse -Force }

# 清理开发/无关冗余包：包管理器、构建 CLI 及未用到的重依赖。
$redundantPackagePatterns = @(
    "pip*", "setuptools*", "reportlab*", "pygments*", "Pygments*",
    "rich*", "typer*", "shellingham*", "markdown_it*", "mdurl*"
)
foreach ($pattern in $redundantPackagePatterns) {
    Get-ChildItem -LiteralPath $stagedSitePackages -Filter $pattern -Force -ErrorAction SilentlyContinue |
        ForEach-Object { Remove-StagedPath $_.FullName }
}

# 严禁拷贝 pyvenv.cfg：存在它会让解释器把自身当成 venv 并向上回溯 home 路径。
Get-ChildItem -LiteralPath $runtimePocRoot -Filter "pyvenv.cfg" -Recurse -Force -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-StagedPath $_.FullName }

# 统一清理字节码缓存，减小体积并避免陈旧 .pyc。
Get-ChildItem -LiteralPath $stagedPythonDir -Directory -Filter "__pycache__" -Recurse -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending |
    ForEach-Object { Remove-StagedPath $_.FullName }
Get-ChildItem -LiteralPath $stagedPythonDir -File -Filter "*.pyc" -Recurse -ErrorAction SilentlyContinue |
    Remove-Item -Force

$stagedPython = Join-Path $stagedPythonDir "python.exe"
Require-Path $stagedPython "Portable Python runtime assembly failed."

# 自检前的环境护栏：不写字节码、不读用户 site-packages。
$env:PYTHONDONTWRITEBYTECODE = "1"
$env:PYTHONNOUSERSITE = "1"

if (-not (Test-Path -Path (Join-Path $stagedPythonDir "python3*.dll"))) {
    throw "Portable runtime is missing python3*.dll next to python.exe."
}
$strayPyvenvCfg = Get-ChildItem -LiteralPath $runtimePocRoot -Filter "pyvenv.cfg" -Recurse -Force -ErrorAction SilentlyContinue
if ($strayPyvenvCfg) {
    throw ("Staged runtime must not contain pyvenv.cfg: " + (($strayPyvenvCfg | ForEach-Object { $_.FullName }) -join "; "))
}

# 隐私自检：任何文本配置或源码文件不得包含当前用户目录路径，防止开发机环境泄露进安装包。
$stagedUsername = $env:USERNAME
if ($stagedUsername) {
    $textExts = @(".cfg", ".pth", ".py", ".json", ".txt", ".ini")
    $escapedUser = [regex]::Escape($stagedUsername)
    $userPathPattern = "(?i)([\\/]|^)users[\\/]$escapedUser([\\/]|$)"
    $leakedFiles = Get-ChildItem -LiteralPath $runtimePocRoot -Recurse -Force -File -ErrorAction SilentlyContinue |
        Where-Object { $textExts -contains $_.Extension.ToLowerInvariant() } |
        Where-Object {
            $rawText = Get-Content -LiteralPath $_.FullName -Raw -ErrorAction SilentlyContinue
            $null -ne $rawText -and $rawText -match $userPathPattern
        }
    if ($leakedFiles) {
        $sample = (($leakedFiles | Select-Object -First 5 | ForEach-Object { $_.FullName }) -join "; ")
        throw "Staged runtime contains machine user profile path in: $sample"
    }
}

Push-Location -LiteralPath $runtimePocRoot
try {
    $env:PYTHONIOENCODING = "utf-8"
    & $stagedPython -B -X utf8 -c "import os, sys, ssl, sqlite3; assert os.path.normcase(sys.prefix) == os.path.normcase(sys.base_prefix); print('staged portable prefix: ok')"
    if ($LASTEXITCODE -ne 0) { throw "Staged Python portable prefix/stdlib check failed." }
    & $stagedPython -B -X utf8 -c "import numpy, sounddevice, sherpa_onnx, pdfplumber; print('staged Python runtime imports: ok')"
    if ($LASTEXITCODE -ne 0) { throw "Staged Python runtime import check failed." }
    & $stagedPython -B -X utf8 -c "import audio_constants, speaker_me, certifi; assert audio_constants.SAMPLE_RATE == 16000; print('staged Python audio_constants/models: ok')"
    if ($LASTEXITCODE -ne 0) { throw "Staged Python audio_constants/model path check failed." }
    & $stagedPython -B -X utf8 -c "import desktop_bridge, asr_aliyun, asr_xfyun_llm, asr_local, generate_minutes, mic_stream, online_audio_stream, audio_dsp; print('staged meeting runtime imports: ok')"
    if ($LASTEXITCODE -ne 0) { throw "Staged meeting runtime import check failed." }
    $serviceStatusJson = & $stagedPython -B -X utf8 "service_check.py" "--status"
    if ($LASTEXITCODE -ne 0) { throw "Staged service_check.py failed." }
    $serviceStatus = ($serviceStatusJson | Select-Object -Last 1 | ConvertFrom-Json)
    if (-not $serviceStatus.providers -or -not $serviceStatus.retrieval) {
        throw "Staged service_check.py returned incomplete service status."
    }
}
finally {
    Pop-Location
}

Write-Host "[3/3] Building Windows package..." -ForegroundColor Cyan
Push-Location -LiteralPath $appRoot
try {
    $builderArgs = @("electron-builder", "--config", "electron-builder.yml", "--win", "nsis", "--x64")
    if ($DirOnly) { $builderArgs = @("electron-builder", "--config", "electron-builder.yml", "--dir", "--x64") }
    & npx.cmd --yes @builderArgs
    if ($LASTEXITCODE -ne 0) { throw "electron-builder build failed." }
}
finally {
    Pop-Location
}

if (-not $DirOnly -and -not $KeepUnpacked) {
    $unpackedDir = Join-Path $outputRoot "win-unpacked"
    $allowedOutputRoot = [System.IO.Path]::GetFullPath($outputRoot).TrimEnd('\') + '\'
    if (Test-Path -LiteralPath $unpackedDir) {
        $resolvedUnpacked = (Resolve-Path -LiteralPath $unpackedDir).Path
        if ($resolvedUnpacked.StartsWith($allowedOutputRoot, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolvedUnpacked -Recurse -Force
        }
    }
    $debugYml = Join-Path $outputRoot "builder-debug.yml"
    if (Test-Path -LiteralPath $debugYml) {
        Remove-Item -LiteralPath $debugYml -Force
    }
    if (Test-Path -LiteralPath $stagingRoot) {
        $resolvedStaging = (Resolve-Path -LiteralPath $stagingRoot).Path
        $resolvedRelease = (Resolve-Path -LiteralPath (Join-Path $projectRoot "release")).Path
        if ($resolvedStaging.StartsWith($resolvedRelease.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolvedStaging -Recurse -Force
        }
    }
}

Write-Host ""
Write-Host "Package complete." -ForegroundColor Green
Get-ChildItem -LiteralPath $outputRoot -File | Select-Object Name,Length,LastWriteTime | Format-Table
