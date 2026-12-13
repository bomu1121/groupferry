# 群渡远程微信扫码登录设计

> 目标：宿主面板点一次「获取登录二维码」，远端执行端自己找到微信登录窗口、截取二维码并经中继送回面板；用户在当前电脑扫码并确认，执行端识别到登录成功后自动恢复心跳和领任务。二维码不落盘、不写素材库、不写日志，宿主不暴露公网端口。

## 1. 结论

采用三段式链路：

```text
文溯宿主（面板 + 登录会话 + 回环执行端 API）
   │  主动出站 HTTP，带 room + host_token
   ▼
同步服务器（新增请求中继，与现有云同步共用一个进程）
   ▲  主动出站 HTTP，带 room + runner_code
   │
远端 Windows 桌面（groupferry-runner + 微信 4.x）
```

这样做的原因：

- 宿主不需要公网 IP、端口映射、动态 DNS 或反向代理。
- 执行端不需要知道宿主地址，只需要能访问同步服务器。
- 同步服务器只做“请求信箱”，不认识二维码、微信窗口或业务内容；即使中继进程被看到，也拿不到宿主执行端令牌。
- 现有 WireGuard 地址 `http://10.88.0.1:8787` 可以继续复用；换成域名 HTTPS 时协议不变。

## 2. 状态机

```text
idle
  └─ 面板「获取登录二维码」→ waiting_agent
       ├─ 执行端领取请求、微信未运行 → starting_wechat
       ├─ 执行端截到登录卡 → qr_ready
       ├─ 手机已扫、等待确认 → scanned
       ├─ 微信主窗口出现 → logged_in
       ├─ 二维码过期且刷新失败 → expired
       ├─ 执行端探测/截图失败 → failed
       └─ 用户取消 → cancelled
```

规则：

- `waiting_agent` 最多等 10 分钟；没有执行端领取时提示“执行端离线/桌面未解锁”。
- `qr_ready`、`scanned` 按 150 秒 TTL 计时；每次执行端上报会刷新 `updated_at`。
- 进入 `logged_in / expired / failed / cancelled` 后立即清空二维码字节，面板不能再取到。
- 执行端只在宿主明确请求时探测登录窗；平时不截图、不 OCR、不碰微信登录状态。
- 二维码失效时执行端先尝试点登录卡上的「刷新/重新获取」；刷新成功继续 `qr_ready`，失败才报 `expired`。

## 3. 协议

### 3.1 面板 → 宿主（`pane:rpc`，能力 `groupferry.runner`）

| 方法 | 作用 |
| --- | --- |
| `loginStatus` | 读取当前登录会话；只有活动会话返回 `image_base64` |
| `loginStart` | 新建会话，状态 `waiting_agent`；已有活动会话时幂等返回 |
| `loginCancel` | 取消并清空二维码 |
| `relayInfo` | 中继地址、房间、配对码、宿主轮询状态、远端执行端在线状态、配对到期时间 |
| `configureRelay` | 保存中继地址并启停远程执行端 |
| `createPairing` | 调同步服务器创建房间，保存 `host_token`/`runner_code`，返回远程启动命令 |
| `runnerInfo` | 本地回环地址、令牌、在线执行端；`relay` 字段已合并 `relayInfo` 诊断 |

### 3.2 执行端 → 宿主（`/api/runner/*`，仍校验 `X-Agent-Token`）

| 方法 | 作用 |
| --- | --- |
| `GET /api/runner/login` | 查询当前是否有登录抓取请求；返回 `requested/session_id/status` |
| `POST /api/runner/login/update` | 上报 `session_id/status/message/image_base64/image_hash/width/height/agent_id` |
| 既有 heartbeat/claim/progress/complete/harvest | 不变 |

登录响应带 `Cache-Control: no-store, max-age=0`；二维码只存在于进程内存。

### 3.3 执行端 → 中继 → 宿主

| 方法 | 作用 |
| --- | --- |
| `POST /v1/groupferry/rooms` | 创建空闲 12 小时房间，返回 `room/host_token/runner_code/ttl_seconds` |
| `POST /v1/groupferry/rooms/{room}/poll` | 宿主长轮询取一个待转发请求，最多等 25 秒 |
| `POST /v1/groupferry/rooms/{room}/reply` | 宿主回传状态码、Content-Type、原始响应体 |
| `POST /v1/groupferry/rooms/{room}/call` | 执行端提交 method/path/body，最多等 45 秒 |

约束：

- 只接受 `GET/POST` 和 `/api/runner/` 前缀，路径长度不超过 512，拒绝 `://`、`..` 和空路径。
- 请求体、响应体上限 12 MiB；中继进程整体 JSON body 上限 64 MiB。
- 房间最多 64 个；每个房间最多 1 个宿主轮询者、1 个执行端配对码、8 条在途/排队请求。
- `runner_code` 只给执行端；`host_token` 只给宿主。中继不保存宿主执行端令牌，宿主转发时才注入。
- 房间凭证持久化在同步服务器数据目录；进程重启后恢复。宿主或执行端有活动时会刷新空闲计时，因此持续使用不会在 12 小时处强制断开。

### 3.4 为什么宿主还要把请求转发到自己的 `127.0.0.1:8788`

宿主本身就是回环 API 的提供者。中继收到执行端请求后，宿主用同一个进程内 HTTP 客户端把请求打回自己的 `127.0.0.1` 端口，统一复用已有的鉴权、限额和业务逻辑，避免中继绕过本地 API 直接调用内部函数。这样中继与宿主之间只有一条代码路径，也方便以后把宿主 API 换成独立进程。

## 4. 执行端探测细节

1. 执行端启动视觉适配器时先开启 per-monitor DPI awareness，否则缩放桌面上的窗口坐标和截图会错位。
2. 枚举窗口标题包含“微信 / WeChat”的 Qt 窗口；最小化窗口用 `GetWindowPlacement` 的还原矩形做尺寸判断。
3. 横屏且宽高比至少 1.15 的视为已登录主窗口，直接 `logged_in`；**不会**在已有主窗口时点任何按钮。
4. 竖屏、宽 220–1100、高 260–1400 的视为登录卡候选；取面积最大的一个。找不到时先把隐藏/最小化的微信窗口恢复一次，再重新枚举。
5. 截图客户区后先做 OCR；同时用 OpenCV 二维码检测作为独立证据。**二维码检测命中即可当登录卡**，不要求 OCR 一定识别出文字，避免登录卡字体/缩放导致漏判。
6. 黑屏或纯白截图直接 `failed`，提示远端桌面可能锁屏或窗口未渲染。
7. 命中“二维码已失效”且登录卡上有刷新文字时，点击一次刷新并重新截图；4 秒内不重复点。
8. 命中“已扫码/扫描成功/请在手机/确认登录”报 `scanned`；出现主窗口或“进入微信”报 `logged_in`。`scanned` 之后宿主立即丢弃二维码字节，只保留会话。
9. 没找到窗口时，如果 25 秒启动宽限期内或刚启动 `Weixin.exe`，报 `starting_wechat`；如果进程在运行但找不到窗口，提示解锁桌面/恢复窗口；否则 `waiting_agent`。
10. 二维码检测失败但 OCR 确认是登录卡时，保留整张登录卡上传，优先保证可扫。

执行端只在 `login_tick()` 中被调用，主循环在登录期间暂停领取发送任务；状态或截图哈希变化才上传，`qr_ready` 相同画面最多 3 秒上传一次，避免中继被动画帧刷爆。

## 5. 安全边界

- 二维码视为高敏登录凭据：不写 SQLite、不写 `assets/`、不写临时文件、不写日志、不写 `localStorage`。
- 不自动确认手机端登录，不提取会话密钥，不绕过微信风控。
- 不结束已有微信进程；只在收到明确登录请求且进程不存在时尝试启动 `Weixin.exe`。
- 演练模式执行端不能抓取二维码；面板只对 `mode=live` 且心跳声明 `capabilities.login=true` 的执行端开放登录按钮。
- 远端桌面必须解锁并保持交互会话；锁屏、RDP 断开、会话 0 都可能黑屏。
- 中继只转发 `/api/runner/*`，执行端无法借中继访问云同步库、管理接口或任意 URL。
- 配对码是执行端凭证；不要发公开群。连续 12 小时无宿主和执行端活动后才会过期。
- 插件面板不直接联网；所有中继调用都在宿主 `groupferry.runner` 能力后面。

## 6. 失败矩阵

| 现象 | 最可能原因 | 看哪里 | 恢复 |
| --- | --- | --- | --- |
| 面板点「获取登录二维码」后一直 `waiting_agent` | 远端执行端没启动、中继没连、房间过期 | 「群」页中继/远端执行端状态、执行端日志 | 重新生成配对，远端重新运行命令 |
| 一直 `starting_wechat` | 微信进程在运行但窗口在托盘/别的桌面，或启动宽限期 | 远端桌面 | 解锁桌面，把微信窗口恢复到当前桌面 |
| `failed: 黑屏` | 远端锁屏/RDP 断开/会话 0 | 远端桌面 | 解锁后重新获取 |
| 二维码显示但手机扫不动 | 截图被缩得太小、登录卡被裁剪、屏幕缩放异常 | 面板二维码原图尺寸、执行端日志 | 调大面板/窗口，重新获取 |
| 远端执行端在线但登录被拒绝 | 远端跑的是演练模式，或旧执行端没有 `login` 能力 | 「群」页远端模式/能力提示 | 用 `-Mode live -ConfirmLive` 重启；更新执行端 |
| 扫码后一直 `scanned` | 手机没确认，或 OCR 没看到主窗口 | 手机、远端微信 | 手机点确认；仍不行重试 |
| `expired` | 二维码超过微信有效期且自动刷新失败 | 远端登录卡 | 点「重新获取」 |
| `中继拒绝创建房间：HTTP 404` | 同步服务器还是旧二进制，没有 `/v1/groupferry/*` | 服务器版本 | 按部署文档替换 `yebian-sync-server.exe` 并重启任务 |
| `中继轮询被拒绝：HTTP 404` | 宿主保存了旧房间/旧服务器 | 「群」页 `last_error` | 重新填地址并生成配对 |
| `执行端令牌无效` | 宿主换了本机令牌，远端仍用旧命令 | 宿主 `runnerInfo` | 重新复制本机命令 |
| 图片能下载但发送失败 | 远端 `download_asset` 未走中继 | 执行端日志 | 本版本已修复，更新执行端 |

## 7. 部署顺序

1. 构建并替换同步服务器二进制：
   ```powershell
   cargo build --release --manifest-path sync-server/Cargo.toml
   ```
   把 `yebian-sync-server.exe` 放到服务器 `C:\YebianSync\`，重启 `YebianSync` 计划任务。旧二进制没有 `/v1/groupferry/*`，会直接 404。
   新版本 `/v1/health` 会返回 `features.groupferry_relay=1`，可先用它确认服务器版本。
2. 正常重启文溯到包含 `groupferry/login.rs`、`relay.rs` 的新宿主二进制。不要为了开发验收反复关闭用户正在用的窗口；由用户选择重启时机。
3. 在插件仓库安装执行端：
   ```powershell
   .\scripts\install-runner.ps1 -Live
   ```
4. 在宿主「群」页填中继地址，生成配对，把远程命令复制到微信所在电脑。
5. 远端桌面保持解锁，运行远程命令；面板应显示“中继已连接 / 远端执行端在线”。
6. 点「获取登录二维码」；微信未登录时远端会打开登录卡并回传二维码。
7. 手机扫码、确认；面板走到 `logged_in` 后，执行端自动恢复心跳和领任务。

## 8. 验收

### 8.1 本地可重复验证（不需要退出微信）

- 宿主 `cargo check --lib --no-default-features` 通过。
- 同步服务器 `cargo test` 6/6 通过（含路径白名单和房间号边界）。
- 插件 `npm run typecheck` / `npm run verify` 通过。
- 执行端 `python -m compileall` 通过。
- 执行端 `python -m unittest discover -s tests` 6/6 通过：OCR 漏字但二维码命中、无二维码不误判、纯白失败、已登录不点击、过期刷新、已扫码状态。
- 已登录微信下 `login_probe()` 只返回 `logged_in`，动作记录里只有 `login.logged_in`，不会点击“进入微信”。
- 合成登录卡测试覆盖 `qr_ready → scanned → logged_in` 和过期自动刷新。
- 中继回环测试覆盖：创建房间 → 宿主长轮询 → 执行端 `call` → 宿主 `reply`。

### 8.2 真实扫码（需要用户同意）

只能在用户明确同意退出当前微信登录后做；不要由代理自动退出登录、自动点手机确认或绕过风控。验收时记录：

- 从点按钮到 `qr_ready` 的秒数；
- 二维码原始尺寸和面板显示尺寸；
- `scanned → logged_in` 是否自动完成；
- 登录后 8 秒内执行端心跳是否恢复；
- 二维码是否在登录成功/取消后从宿主响应中消失。

## 9. 代码落点

- 宿主：`src-tauri/src/groupferry/login.rs`（内存会话）、`relay.rs`（出站轮询/诊断）、`http.rs`（`/api/runner/login*`）、`mod.rs`（RPC）。
- 中继：`sync-server/src/groupferry_relay.rs`，挂在 `sync-server/src/lib.rs` 的 router。
- 执行端：`runner/groupferry/runner/client.py`（中继传输/图片下载）、`cli.py`（登录轮询/节流）、`adapters/visual_adapter.py`（窗口识别/截图/OCR/刷新）。
- 面板：`groupferry-pane/src/pages/GroupsPage.tsx`、`src/api.ts`、`src/styles/workbench.css`。
- 约定：面板只通过 `pane:rpc` 调 `groupferry.runner`；不直接 `fetch` 中继，不读宿主数据目录。

## 10. 不做什么

- 不做“把二维码上传到公网图床/聊天工具再转发”。
- 不做“宿主开公网端口让远端直连”。
- 不做“自动登录/自动确认/保存微信密码或会话密钥”。
- 不把二维码写进笔记库、素材库、SQLite、日志或市场截图。
- 不为了开发方便关闭用户正在使用的文溯窗口；重启由用户决定。

## 11. 远端常驻（一次性部署）

UI 自动化只能在**有交互桌面的登录会话**里看到微信。注册成 Windows 服务
（session 0）会启动成功，但永远截不到聊天窗口。所以远端用登录自启计划任务：

```powershell
.\scripts\install-runner.ps1 -Live
.\scripts\install-autostart.ps1 -Relay "http://10.88.0.1:8787" -Room "<房间>" -Code "<配对码>" `
  -Mode live -ConfirmLive
```

任务只在当前用户登录时运行；换配对码后重跑一次即可覆盖。移除用
`.\scripts\install-autostart.ps1 -Uninstall`。

### 11.1 自动跟随配对与崩溃恢复

固定传入 `-Room` 和 `-Code` 的任务无法跟随面板后来生成的新配对。长期部署改用中继守护任务：

```powershell
.\scripts\install-relay-supervisor.ps1 `
  -PythonExe "C:\py312\python.exe" `
  -RunnerRoot "C:\groupferry-runner" `
  -RelayStatePath "C:\YebianSync\data\groupferry-relay.json"
```

守护进程读取同步服务器持久化的房间状态，选择最近仍有效的房间启动执行端。面板生成新配对后，已验证中的宿主或执行端活动会刷新房间状态，守护进程自动停止旧执行端并切换到新房间。子进程异常退出后约 3 秒重启，`GroupFerryRunner` 计划任务每分钟巡查一次并负责拉起守护进程本身。守护任务仍使用当前用户的登录会话与 `pythonw.exe`，不会引入可见控制台，也不能改成 session 0 服务。

**必须用 pythonw，不能用 python**：`python.exe` 会带一个黑色控制台窗口，它会盖住
微信主窗口，截图和点击全部落在控制台上，表现为“找不到微信主窗口”而实际微信好好的。
`install-autostart.ps1` 现在生成 `runner-autostart.py` 并用 `pythonw.exe` 启动，
stdout/stderr 重定向到 `runner\runner.log`；手工部署时也必须用 `pythonw.exe`。

**遮挡弹窗**：微信 4.x 会弹「为了你的账号安全，请重新登录」和「存储空间不足」，
它们是独立的小窗口，会把登录卡或聊天区挡住。排查时先截整屏确认没有弹窗压在上面。

**会话坑**：直接关闭远程桌面窗口会让会话变成“已断开”，桌面锁屏，截图返回黑图。
两种处理：

1. 远程桌面窗口最小化而不是关闭，会话保持活动；
2. 或断开前运行 `.\scripts\keep-console.ps1 -Force`（管理员），把会话切回控制台，
   客户端断开但桌面继续渲染。

验收时先看面板“远端机器”是否就是服务器主机名；如果显示本机名，说明执行端跑在
本机，验的不是远端链路。

## 12. 远端 agent 主取码（2026-12-11）

### 12.1 结论

宿主点「获取登录二维码」后，runner 直接读取微信登录窗口、截取二维码并通过中继回传。
这是默认且完整的产品路径，不依赖外部 Agent，也不需要人工再次触发。

可选 `dsh`（DeepSeek Harness）Agent 只用于桌面严重遮挡、自动窗口恢复仍无法解释的
异常环境。必须显式设置 `GROUPFERRY_LOGIN_AGENT=dsh` 才会加载，默认关闭。启用后：

- agent 无结果/超时/状态模糊时回退；
- agent 返回 `qr_ready` 后，用低成本 probe 轮询 `scanned / logged_in`。

链路：

```text
宿主 loginStart
  → 中继 room
  → runner login watch 线程
  → dsh agent（独立 Windows 交互会话）
  → agent_tools probe/snapshot/move-*
  → VisualAdapter（窗口枚举、截图、OCR、点击）
  → login-result.json
  → runner login_update
  → 宿主 loginStatus
```

### 12.2 触发策略

- 新 session：runner 先直接 probe；拿到 `qr_ready/scanned/logged_in` 就立即上报。
- 只有显式启用外部 Agent 且直接 probe 处于遮挡/模糊状态时，才调用一次兜底 Agent。
- agent 返回 `waiting_agent/failed/expired`：回退确定性 probe，避免把模糊桌面直接报死。
- 已经展示 `qr_ready/scanned` 后，probe 的瞬时 `waiting_agent/failed` **不覆盖**宿主上的
  实时二维码；只有歧义持续 25 秒才重试 agent，避免用户扫码期间二维码被撤掉。
- 宿主进入 `logged_in/expired/failed/cancelled` 后 runner 清 session；二维码只在活动
  session 返回，`scanned` 和终态都会清空图片字节。
- 宿主的登录 session 只存在内存里。宿主重启后 `loginStatus` 回到 `idle`，这只表示
  “还没有重新检查”，不表示远端微信已经退出登录。面板此时显示“尚未检查登录状态”，
  由用户点「检查微信登录」再触发 agent/probe；不要在 `idle` 时自动显示“未登录”。

### 12.3 agent 工具面

agent 只能看到固定命令，不自己写截图/OCR/坐标代码：

| 工具 | 作用 |
| --- | --- |
| `probe` | 抓登录卡/主窗口，写 `login-result.json`、`probe.json` |
| `status` | 只读 `login-result.json` 的状态词；默认不需要调用 |
| `snapshot` | 整屏、窗口列表、OCR、login/main/overlays/blockers |
| `move-blockers` | 最小化遮挡登录卡的非微信窗口 |
| `move-overlays` | 把微信浮动聊天窗移到屏幕右侧 |
| `focus` | 聚焦登录卡 |
| `dismiss-popup` | 只关闭白名单弹窗（重新登录、存储空间等） |

agent 不允许发消息、退出登录、结束微信进程，也不允许点击通讯录/聊天列表/设置。

### 12.4 桌面仲裁

登录和巡群/保存图共用同一个交互桌面，必须串行：

- `_login_lock` 保证主循环和 login watch 线程不会同时跑登录逻辑；
- `_desktop_busy` 标记正在巡群/保存图；watch 线程看到登录请求后先等它释放；
- `list_groups(should_stop=...)` 在点击、翻页、OCR 之间检查登录请求，收到后关闭群选择
  弹窗并返回“已中断”，不把半份群列表上报；
- `harvest_images(..., should_stop=...)` 同样在每屏/每次点击前中断。

### 12.5 已修稳定性坑

- **后台主循环被巡群卡住**：登录请求以前只在主循环轮询，群扫描 60 秒期间登录只能排队。
  现在 watch 线程独立处理，群扫描在检查点中断。
- **旧登录卡压住主窗口**：扫码成功后主窗口已出现，但旧登录卡仍可见；probe 以前卡片优先，
  会一直返回旧 `qr_ready`。现在 `GetForegroundWindow()` 的 root 是主窗口时主窗口优先，
  直接报 `logged_in`；登录卡仍在前台时才走卡片优先。
- **Qt 窗口消失**：登录卡刷新会销毁/重建窗口，枚举后 `GetWindowRect` 可能报
  `invalid window handle`。现在 `_login_windows` 跳过消失窗口，`login_probe` 对单候选
  失败继续并重试；`agent_tools probe` 失败也写 `failed` 契约文件，`status` 不再返回
  `missing`。
- **最近会话冒充群列表**：群选择面板打开失败时，旧实现会自动扫描最近聊天并上报，
  把 3 条最近会话留在群列表。现在只接受「发起群聊 → 选择一个已有群」中的行，
  群名 OCR 不完整时用左侧头像确认；选择面板无法打开会回报失败，不再静默降级。
- **GDI 截图看不到 Qt 群面板**：微信 4.x 的 GPU 内容在部分桌面环境中通过普通抓屏会变成
  空白。登录卡、群入口和群选择列表现在优先用 Windows Graphics Capture 读取窗口自身帧；
  WGC 不可用时才回退到普通截图。
- **磁盘满弹窗挡住群列表**：微信提示文案可能是「存储空间不足」或「存储空间已满」。
  执行端启动时会清理可重建缓存；同步前用 WGC OCR 检查中央弹窗，清不掉时回报明确的
  存储空间错误，而不是继续点击并误报“找不到群入口”。
- **snapshot 被 PNG 锁拖死**：`snapshot.png` 被占用时仍写 `snapshot.json`，窗口列表和
  blockers 照常给 agent。
- **控制台盖住登录卡**：`dsh` 子进程用 `CREATE_NO_WINDOW`；`TEMP/TMP=C:\Temp`；手工
  诊断任务用 `pythonw.exe`，不要用 `cmd /c python ... > log`，否则黑色控制台会挡住微信。
- **二维码落盘**：不再写 `qr.png`；`login-result.json` 由 runner 读取后删除，只在
  agent 运行期间短暂存在。

### 12.6 验收

- runner 单测 **64 passed / 0 failed**。
- 远端 15:33:56 开始巡群，15:34:05 被登录请求中断，agent 15:34:32 上报 `logged_in`。
- 15:35:08 再次请求登录，15:35:35 到达 `logged_in`；agent 用时 **24.5s**，端到端 **27s**。
- 远端 probe 在已登录桌面返回 `logged_in`；relay `connected=true / agent_online=true`。
- **2026-12-11 15:58 复核**：宿主重启后从面板重新发起 `loginStart`；15:58:30 dsh agent
  接手，15:59:16 上报 `logged_in`，15:59:18 宿主 `loginStatus` 为
  `logged_in / active=false / has_image=false`（`agent_1c8b84afd0a94be9`）。端到端约
  **59s**，原因是 15:58:17 有一次巡群正在运行，agent 等到 15:58:30 才拿到桌面。
  完整截图：`yebian/shots/groupferry-logged-in-1559.png`。

### 12.7 边界

- dsh 仍需要约 24–28 秒；这是模型推理和工具调用成本，不是 runner 卡死。
- 本轮没有再次退出登录扫全新二维码；真实扫码由用户完成，`logged_in` 已验证。
- 远端微信进程存在但主窗口被关到托盘时，probe 只能返回 `starting_wechat`，无法仅凭
  进程判断账号是否仍登录；需要把微信主窗口留在桌面上再检查。
- 通过 SSH 直接运行 `agent_tools.py probe` 会落在**会话 0**，只能看到 SSH 自己的控制台，
  看不到会话 1 的微信窗口，通常只返回 `starting_wechat` 或 `screen grab failed`。判断
  登录状态必须看会话 1 里 runner 上报的 `loginStatus`，不能用 SSH probe 代替。
- 完整群列表仍需在微信保持登录时做一次真机确认；登录卡停在手机确认阶段时，执行端会
  返回 `scanned`，不会提前报告 `logged_in`。
