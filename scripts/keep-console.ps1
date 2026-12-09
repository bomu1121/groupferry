param(
  [switch]$Force
)

# Closing an RDP window leaves the session disconnected and the desktop
# locked, so WeChat screenshots come back black. Moving the session back to
# the console keeps it rendered while the remote client is gone.
$ErrorActionPreference = "Stop"
$session = (Get-Process -Id $PID).SessionId
if (-not $Force) {
  Write-Host "当前会话 ID：$session。执行后远程桌面会断开，但会话留在控制台并保持解锁。"
  Write-Host "确认请加 -Force。"
  return
}
$output = & tscon.exe $session /dest:console 2>&1
if ($LASTEXITCODE -ne 0) {
  throw "tscon 失败（需要管理员权限）：$output"
}
Write-Host "会话 $session 已切回控制台。"
