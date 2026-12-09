param(
  [string]$Server = "http://127.0.0.1:8788",
  [string]$Token = $env:GROUPFERRY_AGENT_TOKEN,
  [ValidateSet("simulated", "live")]
  [string]$Mode = "simulated",
  [switch]$ConfirmLive,
  [switch]$VerboseOutput
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pythonExe = Join-Path $root "runner\.venv\Scripts\python.exe"

if (-not $Token) {
  throw "缺少执行端令牌。请先在群渡面板「群」页复制启动命令，或设置 GROUPFERRY_AGENT_TOKEN。"
}
if (-not (Test-Path $pythonExe)) {
  throw "执行端尚未安装。先在插件仓库根目录运行 .\scripts\install-runner.ps1 -Live"
}
if ($Mode -eq "live" -and -not $ConfirmLive) {
  throw "真实模式需要同时加 -ConfirmLive，并在群渡面板开启真实发送总开关。"
}

$arguments = @("-m", "groupferry.runner.cli", "--server", $Server, "--token", $Token, "--mode", $Mode)
if ($Mode -eq "live") { $arguments += "--confirm-live" }
if ($VerboseOutput) { $arguments += "--verbose" }

& $pythonExe @arguments
