[CmdletBinding()]
param(
    [string]$ProjectDir = (Get-Location).Path,
    [switch]$SkipTests
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Write-Host "Checking InternMatch workspace at $ProjectDir"
if (-not (Test-Path (Join-Path $ProjectDir "app"))) {
    throw "Missing app/ directory in $ProjectDir"
}

$venvPython = Join-Path $ProjectDir ".venv\Scripts\python.exe"
$pythonExe = if (Test-Path $venvPython) { $venvPython } else { "python" }

if (-not $SkipTests) {
    & $pythonExe -m pytest -q
}

git status --short
