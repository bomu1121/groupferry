# 群渡 GroupFerry 面板

群渡是页边笔记（文溯）的 `workbench` 插件：面板只负责收集、编排和查看进度，数据、图片、任务队列与执行端令牌都由宿主 Rust 侧保管。真实微信操作仍由独立的 Python 执行端完成，它通过 `127.0.0.1` 回环 HTTP 领取任务。

仓库：<https://github.com/bomu1121/groupferry>

## 安装

方式一：在文溯「插件 → 市场」里使用默认索引；本仓库发布后会生成
`https://github.com/bomu1121/groupferry/releases/latest/download/registry.json`。

方式二：从 [Releases](https://github.com/bomu1121/groupferry/releases/latest) 下载
`groupferry.pane-<version>.zip` 和 `.sha256`，在「插件 → 从 ZIP 安装」里选择 ZIP。

## 开发

```powershell
npm install
npm run dev          # http://127.0.0.1:3946
npm run verify       # typecheck + SDK 漂移检查 + 构建 + 清单校验
npm run install:local
```

要在 `tauri dev` 里跑 Vite HMR，先临时给 `plugin/plugin.json` 的面板加
`"devPaneUrl": "http://127.0.0.1:3946"`；release 构建会忽略它。默认不加，
避免没开 Vite 时面板空白。

宿主开发时先关闭已安装版，再在仓库根目录运行 `npm run dev:app`，避免 single-instance 顶掉 dev 实例。安装后的插件目录是 `%APPDATA%\com.yebian.notes\plugins\groupferry.pane\`。

## 能力

- `groupferry.read`：dashboard、素材、草稿、群、批次、记录、拾图。
- `groupferry.write`：收集素材、编辑草稿、启停群、创建/开始/暂停/重试批次、巡群与转草稿。
- `groupferry.runner`：执行端地址、令牌、真实发送总开关、微信登录二维码和远程中继配对；这些不会暴露给只读能力。
- `storage:readwrite`：草稿篮、选中的群和已折叠批次写在宿主按插件隔离的本机存储里，不用 iframe 的 `localStorage`。

面板不直接访问 SQLite、文件路径或 Tauri IPC；图片由宿主读成 base64 缩略图后通过 RPC 返回。

## 界面

面板按文溯宿主里的工作台来排版，不再自带第二套应用外壳：

- 顶部只有一条紧凑页面栏：转发、拾图、记录、群；待处理批次和新图会显示为计数。
- 全局导航只保留宿主左侧轨道；面板内左侧是当前页面的上下文侧栏（选群、盯群、历史或执行端）。
- 字体和结构色跟随宿主主题；空态、统计条和列表行使用 GitPane / WeekPane 的密度。
- 转发页是两栏工作台：左侧选群，右侧收集与编排；宽屏下内容列居中，空态只保留一个限宽 760px 的投放框，不再重复「素材篮预览」和「发送流程」说明。820px 以下上下文侧栏改为带遮罩的浮层并自动收起。
- 拾图、记录、群页都提供可操作的业务主区，不再用大标题和留白撑页面；浅色 / 暗色主题共用同一套宿主 token。
- 发送固定走真实模式，不再提供「演练 / 真实」切换；真实发送仍受面板总开关、确认弹窗和执行端 `-ConfirmLive` 三重限制。
- 群页的执行端启动命令和远程配对默认折叠，群列表只从微信“选择一个已有群”列表同步，不再提供手填群名，也不再拿最近会话冒充完整群列表；拾图、记录的步骤说明已移除，只保留状态与操作。

## 执行端

执行端源码在 `runner/`，不再自带旧控制台。首次使用在插件仓库根目录安装：

```powershell
.\scripts\install-runner.ps1 -Live
```

之后在「群」页复制启动命令，形状如下：

```powershell
$env:GROUPFERRY_AGENT_TOKEN="<宿主生成>"; .\scripts\start-runner.ps1 -Server http://127.0.0.1:8788 -Mode live -ConfirmLive -VerboseOutput
```

「从微信同步」需要真实执行端：本机 `-Mode live` 在线即可，或在「远程中继」里配好并在远端跑真实执行端。远端处于`演练`模式时同步按钮会禁用，并提示原因。执行端 3 分钟没有回应时，面板会结束「同步中」并显示超时提示，不会一直转圈。

群同步只读取微信「发起群聊 → 选择一个已有群」面板，并从每行左侧裁下群头像；宿主存成 72×72 PNG，群列表和发送页按需批量显示。最近会话列表只保留作历史数据，不再作为群同步的降级来源，避免把几条最近聊天误当成完整群列表。

执行端遇到「存储空间不足」或「请重新登录」弹窗时，只点该弹窗允许的处理按钮（如「知道了」「进入微信」），不会点「退出登录」；扫码登录探测会把强制重新登录识别为登录流程，而不是已登录。

8788 被占用时宿主会改用随机回环端口，务必以「群」页显示的真实地址为准。`allow_live_send` 默认关闭，必须在面板里显式开启；执行端仍需要 `-ConfirmLive` 才会真实发送。执行端保留 `-Mode simulated` 作为独立诊断开关，但面板不再创建演练批次，模拟执行端不会领到面板发送任务。

## 微信扫码登录

微信未登录时，打开「群」页，点「获取登录二维码」。执行端会自己恢复/定位微信登录窗口，用 OpenCV 定位二维码，OCR 只作为补充；即使登录卡文字没识别出来，只要二维码检测命中也会上传。面板显示二维码后直接用手机扫码，状态会自动从「等待扫码」走到「已扫码，请在手机上确认」和「已登录」。二维码失效时执行端会先尝试点登录卡上的刷新，刷新失败才报过期。二维码只存在宿主内存和当前面板，不写素材库、SQLite 或日志；扫码完成、登录成功或取消后立即清空。

二维码截取和执行端回传是默认路径，不依赖外部 Agent。只有显式设置
`GROUPFERRY_LOGIN_AGENT=dsh` 时，执行端才会在直接探测失败后调用可选兜底 Agent。
正常安装不需要这项环境变量。

登录截图只接受真实执行端：面板会检查远端心跳的 `mode=live` 和 `capabilities.login=true`；演练模式或旧执行端会明确提示，不会让登录会话一直空等。

如果执行端在另一台电脑，先在「群」页的「远程中继」里填写同步服务器地址（例如 `http://10.88.0.1:8787`），点「生成配对」，把生成命令带到微信所在电脑执行：

```powershell
.\scripts\start-runner.ps1 -Relay "http://10.88.0.1:8787" -Room "<房间>" -Code "<配对码>" -Mode live -ConfirmLive -VerboseOutput
```

中继和宿主都只主动出站，不需要公网 IP 或端口映射；它只转发 `/api/runner/*`，不接触宿主执行端令牌。房间按 12 小时无活动过期，宿主的持续轮询会为正在使用的房间自动续期；配对凭证也会保存在同步服务器，服务重启后自动恢复。正常使用不需要定期重新生成命令。远端电脑需要先安装执行端，`start-runner.ps1` 里的 `-Token` 可以省略，宿主转发时会注入自己的令牌。同步服务器必须是包含 `/v1/groupferry/*` 的新二进制；旧服务器会返回 404。完整协议、失败矩阵和部署顺序见 [`docs/REMOTE_LOGIN_DESIGN.md`](docs/REMOTE_LOGIN_DESIGN.md)。

需要让远端在重新登录、执行端崩溃或重新生成配对后自动恢复时，在微信所在电脑安装中继守护任务：

```powershell
.\scripts\install-relay-supervisor.ps1 `
  -PythonExe "C:\py312\python.exe" `
  -RunnerRoot "C:\groupferry-runner"
```

守护任务从同步服务器的中继状态中自动选择最新有效房间，房间变化时切换到新房间，执行端退出时自动重启。它仍运行在当前用户的交互桌面会话中，不会把微信操作放进服务会话。

真实微信环境、会话保持和排错见 [`docs/LIVE-SETUP.md`](docs/LIVE-SETUP.md)。
