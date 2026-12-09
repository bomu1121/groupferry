param(
  [string]$Server = "http://127.0.0.1:8788",
  [string]$Token = $env:GROUPFERRY_AGENT_TOKEN,
  [string]$Relay = $env:GROUPFERRY_RELAY,
  [string]$Room = $env:GROUPFERRY_RELAY_ROOM,
  [string]$Code = $env:GROUPFERRY_RELAY_CODE,
  [ValidateSet("simulated", "live")]
  [string]$Mode = "live",
  [switch]$ConfirmLive,
  [string]$TaskName = "GroupFerryRunner",
  [switch]$DryRun,
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pythonExe = Join-Path $root "runner\.venv\Scripts\python.exe"
$pythonwExe = Join-Path $root "runner\.venv\Scripts\pythonw.exe"
$launcherPath = Join-Path $root "runner\runner-autostart.py"
$logDir = Join-Path $root "runner"

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "已移除计划任务 $TaskName"
  return
}

if (-not (Test-Path $pythonExe)) {
  throw "执行端尚未安装。先在本机运行 .\scripts\install-runner.ps1 -Live"
}
if ($Relay -and (-not $Room -or -not $Code)) {
  throw "使用中继时必须同时提供 -Room 和 -Code。"
}
if ($Relay -and -not $Token) {
  $Token = "relay-managed-by-host"
}
if (-not $Relay -and -not $Token) {
  throw "缺少执行端令牌。请先从群渡面板复制本机命令，或设置 GROUPFERRY_AGENT_TOKEN。"
}
if ($Mode -eq "live" -and -not $ConfirmLive) {
  throw "真实模式需要同时加 -ConfirmLive。"
}

# A logon task keeps the runner inside the interactive desktop session, which
# is the only place UI automation can see WeChat. A Windows service (session 0)
# would start but never be able to screenshot the chat window.
$args = @(
  "--server", $Server,
  "--token", $Token,
  "--mode", $Mode,
  "--verbose"
)
if ($Relay) { $args += @("--relay", $Relay, "--room", $Room, "--code", $Code) }
if ($Mode -eq "live") { $args += "--confirm-live" }

$quoted = ($args | ForEach-Object {
  if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
}) -join " "

# pythonw + a tiny redirecting launcher keeps the runner off the desktop.
# A visible console would cover WeChat and every screenshot would capture the
# black console instead of the chat window, so never use python.exe here.
if (-not (Test-Path $pythonwExe)) {
  throw "缺少 pythonw.exe。请先重建执行端虚拟环境，不能用 python.exe 常驻（控制台会盖住微信）。"
}
$launcher = @"
import sys
from pathlib import Path

log = Path(__file__).with_name("runner.log")
stream = open(log, "a", encoding="utf-8", buffering=1)
sys.stdout = stream
sys.stderr = stream

from groupferry.runner.cli import main

raise SystemExit(main())
"@
Set-Content -LiteralPath $launcherPath -Value $launcher -Encoding UTF8

if ($DryRun) {
  Write-Host "DryRun: 已写入 $launcherPath"
  Write-Host "计划任务 $TaskName 未注册。"
  return
}

$action = New-ScheduledTaskAction -Execute $pythonwExe -Argument "`"$launcherPath`" $quoted" -WorkingDirectory $logDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit (New-TimeSpan -Days 0) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Host "已注册登录自启任务 $TaskName，并已尝试启动。"
Write-Host "日志：$launcherPath 的输出写入 $logDir\runner.log。"
Write-Host "停止：Stop-ScheduledTask -TaskName $TaskName"
Write-Host "移除：.\scripts\install-autostart.ps1 -Uninstall"
