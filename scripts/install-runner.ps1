param(
  [switch]$Live,
  [string]$Python = "py"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $root "runner"
$venv = Join-Path $runner ".venv"
$pythonExe = Join-Path $venv "Scripts\python.exe"

if (-not (Test-Path $pythonExe)) {
  Write-Host "Creating runner venv at $venv"
  & $Python -3.12 -m venv $venv
  if ($LASTEXITCODE -ne 0) {
    & $Python -3 -m venv $venv
  }
}

& $pythonExe -m pip install --upgrade pip
& $pythonExe -m pip install -e $runner
if ($Live) {
  & $pythonExe -m pip install `
    "pywin32>=306" `
    "rapidocr-onnxruntime>=1.3,<2" `
    "windows-capture>=2.0,<3"
}

& $pythonExe -m groupferry.runner.cli --help | Out-Null
Write-Host ""
Write-Host "Runner ready. Start it with:"
Write-Host '  $env:GROUPFERRY_AGENT_TOKEN="<from GroupFerry panel>"'
Write-Host '  .\scripts\start-runner.ps1 -Server http://127.0.0.1:8788 -Mode simulated'
