# 群渡执行端

这是群渡插件的 Windows 微信执行端。它不再自带控制台：控制台、素材、草稿、批次和令牌都由文溯宿主保管，执行端只通过 `127.0.0.1` 回环 HTTP 领取任务并操作微信。

## 安装

在插件仓库根目录：

```powershell
.\scripts\install-runner.ps1 -Live
```

只跑模拟演练时可以省略 `-Live`。

## 启动

```powershell
$env:GROUPFERRY_AGENT_TOKEN="<从群渡面板复制>"
.\scripts\start-runner.ps1 -Server http://127.0.0.1:8788 -Mode live -ConfirmLive
```

中文模式下 `-Mode simulated` 只演练发送顺序，不操作微信。真实模式必须同时由面板开启总开关、执行端加 `-ConfirmLive`，并在微信所在桌面会话中运行。

详细环境、会话保持、探针和排错见 [`../docs/LIVE-SETUP.md`](../docs/LIVE-SETUP.md)。
