param(
  [string]$RunnerRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\runner")).Path,
  [string]$RelayStatePath = "C:\YebianSync\data\groupferry-relay.json",
  [string]$PythonExe = "python.exe",
  [string]$Relay = "http://10.88.0.1:8787",
  [string]$TaskName = "GroupFerryRunner",
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$python = (Get-Command $PythonExe -ErrorAction Stop).Source
$pythonDirectory = Split-Path -Parent $python
$pythonw = Join-Path $pythonDirectory "pythonw.exe"
$supervisor = Join-Path $RunnerRoot "relay_supervisor.py"
$bootstrap = Join-Path $RunnerRoot "bootstrap.py"
$logPath = Join-Path $RunnerRoot "runner.log"

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed scheduled task $TaskName"
  return
}

if (-not (Test-Path -LiteralPath $supervisor)) {
  throw "Missing $supervisor"
}
if (-not (Test-Path -LiteralPath $bootstrap)) {
  throw "Missing $bootstrap"
}
if (-not (Test-Path -LiteralPath $pythonw)) {
  throw "Missing pythonw.exe; the live runner must not open a console window."
}
if (-not (Test-Path -LiteralPath $RelayStatePath)) {
  throw "Missing relay state file $RelayStatePath"
}

$arguments = @(
  "`"$supervisor`"",
  "--state", "`"$RelayStatePath`"",
  "--runner-root", "`"$RunnerRoot`"",
  "--python", "`"$python`"",
  "--relay", "`"$Relay`"",
  "--log", "`"$logPath`""
) -join " "
$action = New-ScheduledTaskAction `
  -Execute $pythonw `
  -Argument $arguments `
  -WorkingDirectory $RunnerRoot
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtLogOn -User $identity
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 1) `
  -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew

$principal = New-ScheduledTaskPrincipal `
  -UserId $identity `
  -LogonType Interactive `
  -RunLevel Limited
Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger @($logon, $repeat) `
  -Settings $settings `
  -Principal $principal `
  -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 5
Get-ScheduledTask -TaskName $TaskName | Select-Object TaskName, State
Write-Host "Supervisor log: $logPath"
