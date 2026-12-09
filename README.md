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
- `groupferry.runner`：执行端地址、令牌、真实发送总开关；这三项不会暴露给只读能力。
- `storage:readwrite`：草稿篮、选中的群和已折叠批次写在宿主按插件隔离的本机存储里，不用 iframe 的 `localStorage`。

面板不直接访问 SQLite、文件路径或 Tauri IPC；图片由宿主读成 base64 缩略图后通过 RPC 返回。

## 执行端

执行端源码在 `runner/`，不再自带旧控制台。首次使用在插件仓库根目录安装：

```powershell
.\scripts\install-runner.ps1 -Live
```

之后在「群」页复制启动命令，形状如下：

```powershell
$env:GROUPFERRY_AGENT_TOKEN="<宿主生成>"; .\scripts\start-runner.ps1 -Server http://127.0.0.1:8788 -Mode live -ConfirmLive -VerboseOutput
```

8788 被占用时宿主会改用随机回环端口，务必以「群」页显示的真实地址为准。`allow_live_send` 默认关闭，必须在面板里显式开启；执行端仍需要 `-ConfirmLive` 才会真实发送。只跑演练时用 `.\scripts\start-runner.ps1 -Mode simulated`。

真实微信环境、会话保持和排错见 [`docs/LIVE-SETUP.md`](docs/LIVE-SETUP.md)。
