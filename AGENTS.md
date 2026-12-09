# AGENTS.md

群渡（GroupFerry）是文溯（yebian）的独立面板插件仓库。本文件约束本仓库的工作方式；与宿主主仓冲突时，插件协议以主仓的插件系统文档和 SDK 为准。

## 开工前

1. 先读 `README.md`、`docs/LIVE-SETUP.md`、`CONTRIBUTING.md`。
2. 涉及宿主行为时，再读主仓：
   - `docs/PLUGIN_SYSTEM.md`
   - `docs/PLUGIN_SDK.md`
   - `src/lib/pluginCapabilities.ts`
   - `plugin-sdk/wensu-pane.ts`
3. 需要参考实现时读同一作者的其他面板插件仓库，不要凭记忆写旧协议。

## 仓库边界

- 宿主 Rust 适配（`groupferry_rpc`、SQLite、图片与缩略图、批次状态机、回环 HTTP）留在文溯主仓 `src-tauri/src/groupferry/`，不复制进本仓库。
- 本仓库负责面板 UI、`pane:` 协议对接、构建、安装包、发布、Python 微信执行端与契约文档。
- 面板只通过 `pane:` 协议访问宿主；不直接调用 Tauri IPC，不读取任意文件系统，不直接联网。
- 执行端只访问 `127.0.0.1` 回环 HTTP，不接触宿主数据库或 Tauri IPC。

## 开发纪律

- 一次只改一个变量；功能、协议迁移、视觉、文档不要混在同一轮里。
- 改代码前先跑基线 `npm run typecheck`；改完用 `npm run verify` 复测。
- 提交按层分组：面板、执行端、构建/发布、文档分开。
- 不提交 `site/`、`dist/`、`node_modules/`、`shots/`、`runner/.venv/`、`*.egg-info/` 和运行时日志。
- `package.json` 与 `plugin/plugin.json` 的版本必须一致；协议破坏性变更升 minor，并写进 `CHANGELOG.md`。
- 真实发送默认关闭。任何改动都不能绕过面板总开关与执行端 `-ConfirmLive` 的双重确认。

## 常用命令

```powershell
npm run verify          # typecheck + SDK 漂移检查 + 构建 + 清单校验
npm run install:local   # 构建并安装到本机文溯插件目录
.\scripts\install-runner.ps1 -Live
.\scripts\start-runner.ps1 -Mode simulated
```
