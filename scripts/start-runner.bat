@echo off
setlocal
if "%GROUPFERRY_AGENT_TOKEN%"=="" (
  echo Missing GROUPFERRY_AGENT_TOKEN. Copy the command from the GroupFerry panel first.
  exit /b 2
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-runner.ps1" -Server "http://127.0.0.1:8788" -Mode simulated %*
