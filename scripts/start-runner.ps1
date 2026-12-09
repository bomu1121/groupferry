param(
  [string]$Server = "http://127.0.0.1:8788",
  [string]$Token = $env:GROUPFERRY_AGENT_TOKEN,
  [string]$Relay = $env:GROUPFERRY_RELAY,
  [string]$Room = $env:GROUPFERRY_RELAY_ROOM,
  [string]$Code = $env:GROUPFERRY_RELAY_CODE,
  [ValidateSet("simulated", "live")]
  [string]$Mode = "simulated",
  [switch]$ConfirmLive,
  [switch]$VerboseOutput
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pythonExe = Join-Path $root "runner\.venv\Scripts\python.exe"

if (-not $Relay -and -not $Token) {
  throw "缺少执行端令牌。请先在群渡面板「群」页复制启动命令，或设置 GROUPFERRY_AGENT_TOKEN。"
}
if ($Relay -and (-not $Room -or -not $Code)) {
  throw "使用中继时必须同时提供 -Room 和 -Code。"
}
if ($Relay -and -not $Token) {
  # The host injects its own runner token when forwarding relay calls.
  $Token = "relay-managed-by-host"
}
if (-not (Test-Path $pythonExe)) {
  throw "执行端尚未安装。先在插件仓库根目录运行 .\scripts\install-runner.ps1 -Live"
}
if ($Mode -eq "live" -and -not $ConfirmLive) {
  throw "真实模式需要同时加 -ConfirmLive，并在群渡面板开启真实发送总开关。"
}

$arguments = @("-m", "groupferry.runner.cli", "--server", $Server, "--token", $Token, "--mode", $Mode)
if ($Relay) {
  $arguments += @("--relay", $Relay, "--room", $Room, "--code", $Code)
}
if ($Mode -eq "live") { $arguments += "--confirm-live" }
if ($VerboseOutput) { $arguments += "--verbose" }

& $pythonExe @arguments
