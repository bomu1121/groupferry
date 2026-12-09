import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Copy,
  KeyRound,
  Link2,
  LogIn,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  UsersRound,
  XCircle
} from "lucide-react";
import { api, groupsWithAvatars } from "../api";
import type { LoginStatus, RunnerInfo } from "../api";
import type { Dashboard, TargetGroup, WeChatLocalStatus } from "../types";
import { cn, relativeTime } from "../utils";
import { resolveSyncAvailability } from "../lib/syncAvailability";
import { Button, EmptyState, GroupAvatar, IconButton, Spinner, Toggle } from "../components/UI";

type Notify = (message: string, kind?: "success" | "error" | "info") => void;

export function GroupsPage({
  dashboard,
  notify,
  refreshDashboard
}: {
  dashboard: Dashboard | null;
  notify: Notify;
  refreshDashboard: () => Promise<void>;
}) {
  const [groups, setGroups] = useState<TargetGroup[]>([]);
  const [runner, setRunner] = useState<RunnerInfo | null>(null);
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [login, setLogin] = useState<LoginStatus | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [relayUrl, setRelayUrl] = useState("");
  const [relayBusy, setRelayBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newGroup, setNewGroup] = useState("");
  const [newNote, setNewNote] = useState("");
  const [adding, setAdding] = useState(false);
  const [sync, setSync] = useState<WeChatLocalStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);

  const load = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const result = await groupsWithAvatars();
      setGroups(result.items);
    } catch (error) {
      notify(error instanceof Error ? error.message : "群列表载入失败", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadRunner = useCallback(async () => {
    try {
      const info = await api.runnerInfo();
      setRunner(info);
      setRelayUrl((current) => current || info.relay?.url || "");
    } catch {
      setRunner(null);
    }
  }, []);

  const loadLogin = useCallback(async () => {
    try {
      setLogin(await api.loginStatus());
    } catch {
      // Login is optional; keep the last state if the runner capability is absent.
    }
  }, []);

  const loadSync = useCallback(async () => {
    try {
      setSync(await api.wechatLocal());
    } catch {
      // Group sync is optional; keep the last state if the host is older.
    }
  }, []);

  useEffect(() => {
    void load(true);
    void loadRunner();
    void loadLogin();
    void loadSync();
    const timer = window.setInterval(() => {
      void load(false);
      void loadRunner();
      void loadSync();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [load, loadRunner, loadLogin, loadSync]);

  useEffect(() => {
    if (!sync?.last_sync) return;
    void load(false);
  }, [sync?.last_sync, load]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadLogin(), 2000);
    return () => window.clearInterval(timer);
  }, [loadLogin]);

  useEffect(() => {
    if (login?.status !== "logged_in") return;
    void loadRunner();
    void refreshDashboard();
  }, [login?.status, loadRunner, refreshDashboard]);

  const setAllowLive = async (enabled: boolean) => {
    setRunnerBusy(true);
    try {
      await api.setAllowLive(enabled);
      setRunner(await api.runnerInfo());
      await refreshDashboard();
      notify(enabled ? "真实发送已开启；执行端仍需 --confirm-live" : "真实发送已关闭", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "切换失败", "error");
    } finally {
      setRunnerBusy(false);
    }
  };

  const regenerateToken = async () => {
    if (!window.confirm("换令牌会让当前执行端立刻断开，需要用新命令重启。继续？")) return;
    setRunnerBusy(true);
    try {
      await api.regenerateToken();
      setRunner(await api.runnerInfo());
      notify("令牌已更换，请复制新的启动命令", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "换令牌失败", "error");
    } finally {
      setRunnerBusy(false);
    }
  };

  const copyCommand = async () => {
    if (!runner?.command) return;
    try {
      await navigator.clipboard.writeText(runner.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      notify("启动命令已复制", "success");
    } catch {
      notify("复制失败，请手动选中命令", "error");
    }
  };

  const toggleGroup = async (group: TargetGroup, enabled: boolean) => {
    try {
      const updated = await api.updateGroup(group.id, { enabled });
      setGroups((items) => items.map((item) => (item.id === group.id ? updated : item)));
      await refreshDashboard();
      notify(enabled ? `已启用「${group.name}」` : `已停用「${group.name}」`, "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "更新失败", "error");
    }
  };

  const addGroup = async () => {
    const name = newGroup.trim();
    if (!name) return;
    setAdding(true);
    try {
      const group = await api.createGroup({ name, note: newNote.trim(), enabled: true });
      setGroups((items) => [...items, group]);
      setNewGroup("");
      setNewNote("");
      await refreshDashboard();
      notify("群已添加", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "添加失败", "error");
    } finally {
      setAdding(false);
    }
  };

  const startSync = async () => {
    setSyncBusy(true);
    try {
      setSync(await api.syncGroups());
      notify("已请求执行端扫描微信会话，完成后群列表会自动刷新", "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "群同步请求失败", "error");
    } finally {
      setSyncBusy(false);
    }
  };

  const removeGroup = async (group: TargetGroup) => {
    if (!window.confirm(`从列表里删除「${group.name}」？已经发过的记录不受影响。`)) return;
    try {
      await api.deleteGroup(group.id);
      setGroups((items) => items.filter((item) => item.id !== group.id));
      await refreshDashboard();
      notify("群已删除", "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "删除失败", "error");
    }
  };

  const startLogin = async () => {
    const remoteOnline = !!runner?.relay?.agent_online;
    const remoteCanCapture =
      remoteOnline &&
      runner?.relay?.agent_mode === "live" &&
      runner?.relay?.agent_login === true;
    const localReady = !remoteOnline && (runner?.online_live_agents ?? 0) > 0;
    if (!remoteCanCapture && !localReady) {
      if (remoteOnline && runner?.relay?.agent_mode !== "live") {
        notify("远端执行端现在是演练模式，不能截图；请用 -Mode live -ConfirmLive 重启执行端", "error");
      } else if (remoteOnline && runner?.relay?.agent_login !== true) {
        notify("远端执行端没有登录截图能力；请更新执行端后重新启动", "error");
      } else {
        notify("先配置远程中继，或在本机启动一个真实执行端", "error");
      }
      return;
    }
    setLoginBusy(true);
    try {
      const status = await api.loginStart();
      setLogin(status);
      notify(
        status.status === "logged_in" ? "执行端回报微信已登录" : "已请求执行端抓取微信登录二维码",
        "success"
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "无法发起登录", "error");
    } finally {
      setLoginBusy(false);
    }
  };

  const cancelLogin = async () => {
    setLoginBusy(true);
    try {
      setLogin(await api.loginCancel());
      notify("已取消登录", "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "取消失败", "error");
    } finally {
      setLoginBusy(false);
    }
  };

  const saveRelay = async (enabled = true) => {
    setRelayBusy(true);
    try {
      await api.configureRelay(relayUrl.trim(), enabled);
      await loadRunner();
      notify(enabled ? "中继设置已保存" : "中继已停用", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "中继设置失败", "error");
    } finally {
      setRelayBusy(false);
    }
  };

  const createPairing = async () => {
    setRelayBusy(true);
    try {
      await api.configureRelay(relayUrl.trim(), true);
      await api.createPairing("");
      await loadRunner();
      notify("配对已生成；把远程命令复制到微信所在的电脑", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "生成配对失败", "error");
    } finally {
      setRelayBusy(false);
    }
  };

  const copyRelayCommand = async () => {
    const command = runner?.relay?.remote_command;
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      notify("远程启动命令已复制", "success");
    } catch {
      notify("复制失败，请手动选中命令", "error");
    }
  };

  const copySetupCommand = async () => {
    const command = runner?.setup_command;
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      notify("执行端安装命令已复制", "success");
    } catch {
      notify("复制失败，请手动选中命令", "error");
    }
  };

  const liveAgents = dashboard?.online_live_agents ?? 0;
  const online = !!dashboard?.allow_live_send && liveAgents > 0;
  const runnerOnline = (runner?.online_live_agents ?? 0) > 0;
  const relayConnected = !!runner?.relay?.connected;
  const relayAgentOnline = !!runner?.relay?.agent_online;
  const relayReady = !!(runner?.relay?.enabled && runner.relay.room);
  const relayAgentCanCapture =
    relayAgentOnline &&
    runner?.relay?.agent_mode === "live" &&
    runner?.relay?.agent_login === true;
  const syncAvailability = resolveSyncAvailability({
    onlineLiveAgents: runner?.online_live_agents ?? 0,
    relayAgentOnline,
    relayAgentMode: runner?.relay?.agent_mode
  });
  const loginAgentReady = relayAgentOnline
    ? relayAgentCanCapture
    : (runner?.online_live_agents ?? 0) > 0;
  const enabledCount = groups.filter((group) => group.enabled).length;
  const loginActive = !!login?.active;
  const loginImageVisible = !!login?.has_image && login.status !== "scanned";
  const loginStep = !login?.status || login.status === "idle" || login.status === "cancelled"
    ? 1
    : login.status === "waiting_agent" || login.status === "starting_wechat"
      ? 1
      : login.status === "qr_ready" || login.status === "scanned"
        ? 2
        : login.status === "logged_in"
          ? 3
          : 1;
  const loginStatusText: Record<string, string> = {
    idle: "还没有请求登录。发起后，执行端会自己找到微信登录窗并回传二维码。",
    waiting_agent: "请求已登记，等待执行端轮询接收。",
    starting_wechat: "执行端正在启动微信登录窗口。",
    qr_ready: "二维码已就绪，请用手机微信扫描。",
    scanned: "已扫码，请在手机上确认登录。",
    logged_in: "微信已登录，执行端可以继续领任务。",
    expired: "二维码已失效，请重新获取。",
    failed: "抓取二维码失败，请检查执行端日志和桌面会话。",
    cancelled: "登录请求已取消。"
  };
  const lastSeenAt = groups.reduce<string | null>((latest, group) => {
    if (!group.last_seen_at) return latest;
    if (!latest) return group.last_seen_at;
    return new Date(group.last_seen_at) > new Date(latest) ? group.last_seen_at : latest;
  }, null);

  return (
    <>
      <aside className="shell-sidebar" aria-label="微信端与群">
        <div className="shell-sidebar-inner">
          <div className="side-nav">
            <div className="side-head">
          <div className="side-title-row">
            <span className="side-title">微信端</span>
            <span className={cn("status-dot", online ? "tone-green" : "tone-amber")} />
          </div>
        </div>

        <div className="side-scroll">
          <div className="connection-block">
            <strong>{!dashboard ? "正在连接" : online ? "在线" : "未就绪"}</strong>
            <p>
              {!dashboard
                ? "正在读取控制台状态。"
                : liveAgents > 0
                  ? `${liveAgents} 个执行端在线，可以操作微信。`
                  : "微信执行端离线。发送会先排队。"}
            </p>
          </div>

          <dl className="meta-list">
            <div><dt>真实发送</dt><dd>{dashboard?.allow_live_send ? "已开启" : "未开启"}</dd></div>
            <div><dt>群列表</dt><dd>{groups.length} 个</dd></div>
            <div><dt>已启用</dt><dd>{enabledCount} 个</dd></div>
            <div>
              <dt>群资料</dt>
              <dd className={cn(sync?.state === "done" ? "tone-green" : "tone-amber")}>
                {sync?.running
                  ? "同步中"
                  : sync?.state === "error"
                    ? "同步失败"
                    : (sync?.group_count ?? 0) > 0
                      ? `${sync?.group_count} 个`
                      : "待同步"}
              </dd>
            </div>
            <div><dt>最近看到</dt><dd>{lastSeenAt ? relativeTime(lastSeenAt) : "等待执行端"}</dd></div>
          </dl>

          <div className="runner-card">
            <div className="runner-card-head">
              <strong>微信执行端</strong>
              <span className={cn("status-dot", runnerOnline ? "tone-green" : "tone-amber")} />
            </div>
            <div className="runner-row"><span>本机回环</span><code>{runner?.url ?? "读取中…"}</code></div>
            <div className="runner-row"><span>在线真实端</span><strong>{runner?.online_live_agents ?? 0}</strong></div>
            <div className="runner-row">
              <span>中继</span>
              <strong className={relayConnected ? "tone-green" : "tone-amber"}>
                {relayConnected ? "已连接" : "未连接"}
              </strong>
            </div>
            <div className="runner-row">
              <span>远端执行端</span>
              <strong className={relayAgentOnline ? "tone-green" : "tone-amber"}>
                {relayAgentOnline ? "在线" : relayReady ? "等待上线" : "未配对"}
              </strong>
            </div>
            {runner?.relay?.agent_name ? (
              <div className="runner-row"><span>远端机器</span><code>{runner.relay.agent_name}</code></div>
            ) : null}
            <div className="runner-live">
              <span>真实发送总开关</span>
              <Toggle
                checked={!!runner?.allow_live_send}
                disabled={runnerBusy}
                onChange={(next) => void setAllowLive(next)}
                label="真实发送总开关"
              />
            </div>
            <pre className="runner-command">{runner?.command ?? "等待宿主返回启动命令"}</pre>
            <p className="runner-setup">
              首次使用先在本插件仓库运行 <code>{runner?.setup_command ?? ".\\scripts\\install-runner.ps1 -Live"}</code>。
            </p>
            <div className="runner-actions">
              <Button onClick={() => void copySetupCommand()} disabled={!runner?.setup_command}>
                <Copy size={14} /> 安装命令
              </Button>
              <Button onClick={() => void copyCommand()} disabled={!runner?.command}>
                <Copy size={14} /> {copied ? "已复制" : "本机命令"}
              </Button>
            </div>
            <Button className="wide-button" onClick={() => void regenerateToken()} disabled={runnerBusy}>
              <KeyRound size={14} /> 换本机令牌
            </Button>

            <div className="runner-relay">
              <div className="runner-relay-head">
                <span><Link2 size={12} /> 远程连接</span>
                <span className={cn("status-dot", relayAgentOnline ? "tone-green" : relayConnected ? "tone-amber" : "tone-amber")} />
              </div>
              <p className="runner-setup">
                1. 填同步服务器地址；2. 生成配对；3. 在微信所在的电脑运行远程命令。远端只主动出站，不需要公网端口。
              </p>
              <input
                value={relayUrl}
                onChange={(event) => setRelayUrl(event.target.value)}
                placeholder="http://10.88.0.1:8787"
                aria-label="群渡中继地址"
              />
              <div className="runner-actions">
                <Button onClick={() => void saveRelay(true)} disabled={relayBusy || !relayUrl.trim()}>
                  保存中继
                </Button>
                <Button onClick={() => void createPairing()} disabled={relayBusy || !relayUrl.trim()}>
                  生成配对
                </Button>
              </div>
              {runner?.relay?.room ? (
                <>
                  <div className="pairing-row">
                    <span>房间 <code>{runner.relay.room}</code></span>
                    <span>配对码 <strong>{runner.relay.runner_code}</strong></span>
                  </div>
                  <div className="pairing-row">
                    <span>
                      有效至{" "}
                      {runner.relay.expires_at
                        ? new Date(runner.relay.expires_at).toLocaleString("zh-CN", {
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit"
                          })
                        : "服务端未返回"}
                    </span>
                    <span>房间过期后重新生成配对</span>
                  </div>
                  <pre className="runner-command">{runner.relay.remote_command}</pre>
                  <Button className="wide-button" onClick={() => void copyRelayCommand()}>
                    <Copy size={13} /> 复制远程命令
                  </Button>
                  {runner.relay.last_error ? <p className="runner-error">{runner.relay.last_error}</p> : null}
                </>
              ) : (
                <p className="runner-setup">
                  还没有配对。填同步服务器地址后点「生成配对」，再把远程命令带到微信所在的电脑。
                </p>
              )}
            </div>
          </div>

          <p className="side-hint">
            群名通过执行端扫描微信会话同步：本机以 live 模式启动的执行端在线，或配置已配对的远端中继。执行端离线时仍可手动添加群。真实发送要同时满足：面板总开关、执行端 --confirm-live。
          </p>
        </div>

        <div className="side-foot">
          <Button className="wide-button" onClick={() => { void load(false); void loadRunner(); }} disabled={loading}>
            <RefreshCw size={14} />
            刷新状态
          </Button>
            </div>
          </div>
        </div>
      </aside>

      <main className="shell-main">
        <div className="shell-main-frame">
          <div className="shell-view">
            <div className="view-scroll">
          <header className="view-head">
            <div>
              <h1>群</h1>
              <p>启用的群会出现在转发页。真实发送时，执行端还会再核对一次群名。</p>
            </div>
            <div className="view-actions">
              <span className="quiet-count">{enabledCount} / {groups.length} 已启用</span>
            </div>
          </header>

          <div className="view-body groups-body">
            <section
              className={cn(
                "login-card",
                login?.status === "logged_in" && "is-ok",
                (login?.status === "expired" || login?.status === "failed") && "is-error",
                loginActive && "is-active"
              )}
              aria-label="微信扫码登录"
            >
              <div className="login-copy">
                <div className="login-head">
                  <span className="login-icon"><LogIn size={15} /></span>
                  <div>
                    <strong>微信登录</strong>
                    <p>{login?.message || loginStatusText[login?.status || "idle"]}</p>
                  </div>
                  {loginActive ? <span className="login-live">进行中</span> : null}
                </div>
                <div className="login-meta">
                  <span>中继 {relayConnected ? "已连接" : "未连接"}</span>
                  <span>
                    远端执行端{" "}
                    {relayAgentOnline
                      ? runner?.relay?.agent_mode === "live"
                        ? "在线 · 真实"
                        : "在线 · 演练"
                      : "离线"}
                  </span>
                  {relayAgentOnline && !relayAgentCanCapture ? <span>不支持登录截图</span> : null}
                  {login?.has_image ? <span>二维码 {login.expires_in_seconds}s 后过期</span> : null}
                  {login?.updated_at ? <span>更新于 {relativeTime(login.updated_at)}</span> : null}
                </div>
                <ol className="login-steps" aria-label="登录进度">
                  <li className={cn(loginStep > 1 && "is-done", loginStep === 1 && "is-active")}>
                    <span>1</span> 请求执行端抓取登录窗
                  </li>
                  <li className={cn(loginStep > 2 && "is-done", loginStep === 2 && "is-active")}>
                    <span>2</span> 手机扫码并在手机上确认
                  </li>
                  <li className={cn(loginStep >= 3 && "is-done", loginStep === 3 && "is-active")}>
                    <span>3</span> 登录后自动恢复心跳与领任务
                  </li>
                </ol>
                <div className="login-actions">
                  {!loginActive ? (
                    <Button variant="primary" onClick={() => void startLogin()} disabled={loginBusy}>
                      <QrCode size={14} /> {loginBusy ? "请求中" : "获取登录二维码"}
                    </Button>
                  ) : (
                    <Button onClick={() => void cancelLogin()} disabled={loginBusy}>
                      <XCircle size={14} /> 取消登录
                    </Button>
                  )}
                  {login && (login.status === "expired" || login.status === "failed") ? (
                    <Button onClick={() => void startLogin()} disabled={loginBusy}>
                      <RefreshCw size={14} /> 重新获取
                    </Button>
                  ) : null}
                </div>
              </div>
              {login && loginImageVisible ? (
                <div className="login-qr-frame">
                  <img
                    src={`data:image/png;base64,${login.image_base64}`}
                    alt="微信登录二维码"
                    width={login.width || undefined}
                    height={login.height || undefined}
                  />
                  <span>执行端原始截图 · 只在内存短期显示 · 失效会自动刷新</span>
                </div>
              ) : login?.status === "scanned" ? (
                <div className="login-placeholder is-scanned">
                  <Smartphone size={38} strokeWidth={1.2} />
                  <span>已扫码，等待手机确认</span>
                </div>
              ) : login?.status === "logged_in" ? (
                <div className="login-placeholder is-ok">
                  <ShieldCheck size={38} strokeWidth={1.2} />
                  <span>微信已登录</span>
                </div>
              ) : (
                <div className="login-placeholder" aria-hidden="true">
                  <QrCode size={42} strokeWidth={1.2} />
                  <span>
                    {loginAgentReady
                      ? "等待执行端回传"
                      : relayAgentOnline
                        ? "执行端不支持截图"
                        : "远端执行端未连接"}
                  </span>
                </div>
              )}
            </section>

            <div className="groups-workspace">
              <section className="groups-main" aria-label="群列表">
                <div className="groups-list-tools">
                  <span className="quiet-count">
                    {sync?.running
                      ? "正在扫描微信会话，可能需要十几秒…"
                      : sync?.state === "error"
                        ? sync.last_error || "上次同步失败"
                        : sync?.last_sync
                          ? `上次同步 ${relativeTime(sync.last_sync)}`
                          : syncAvailability.ready
                            ? "还没有从微信同步过"
                            : syncAvailability.reason}
                  </span>
                  <Button
                    onClick={() => void startSync()}
                    disabled={syncBusy || !syncAvailability.ready}
                    title={syncAvailability.reason}
                  >
                    <RefreshCw size={14} /> {sync?.running ? "同步中" : "从微信同步"}
                  </Button>
                </div>
                <div className="groups-list-head">
                  <span>群名称</span>
                  <span>最近同步</span>
                  <span>启用</span>
                </div>

                {loading && !groups.length ? (
                  <Spinner label="载入群列表" />
                ) : groups.length ? (
                  <div className="group-list">
                    {groups.map((group) => (
                      <article key={group.id} className="group-row">
                        <div className="group-identity">
                          <GroupAvatar url={group.avatar_url} name={group.name} size={30} />
                          <div className="group-copy">
                            <div className="group-name-line">
                              <strong>{group.name}</strong>
                              {group.source !== "wechat" && <span className="quiet-tag">手动</span>}
                            </div>
                            <span>
                              {group.note && group.note !== "从微信会话自动同步" ? group.note : "微信会话"}
                            </span>
                          </div>
                        </div>
                        <span className="group-last-seen">
                          {group.last_seen_at ? relativeTime(group.last_seen_at) : "尚未看到"}
                        </span>
                        <div className="group-controls">
                          <Toggle
                            checked={group.enabled}
                            onChange={(next) => void toggleGroup(group, next)}
                            label={`${group.enabled ? "停用" : "启用"} ${group.name}`}
                          />
                          <IconButton label="删除群" onClick={() => void removeGroup(group)}>
                            <Trash2 size={14} />
                          </IconButton>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    icon={<UsersRound size={24} />}
                    title="还没有群"
                    description="等本地微信库同步，或在右侧手动添加。群名必须和微信里完全一致。"
                  />
                )}
              </section>

              <aside className="groups-side">
                <section className="add-group-panel">
                  <div className="groups-card-head">
                    <Plus size={14} />
                    <strong>手动添加群</strong>
                  </div>
                  <p>用于还没有自动同步时先建目标群；发送前执行端会再核对群名。</p>
                  <div className="add-group-form">
                    <label>
                      <span>群名称</span>
                      <input
                        value={newGroup}
                        onChange={(event) => setNewGroup(event.target.value)}
                        placeholder="和微信里完全一致"
                      />
                    </label>
                    <label>
                      <span>备注</span>
                      <input
                        value={newNote}
                        onChange={(event) => setNewNote(event.target.value)}
                        placeholder="可选"
                      />
                    </label>
                    <Button variant="primary" onClick={() => void addGroup()} disabled={!newGroup.trim() || adding}>
                      <Plus size={14} /> {adding ? "添加中" : "添加"}
                    </Button>
                  </div>
                </section>

                <section className="groups-check">
                  <h3>发送前会核对</h3>
                  <ul>
                    <li className={cn(groups.some((group) => group.enabled) && "is-ok")}>
                      <CheckCircle2 size={13} />
                      <span>至少启用一个群</span>
                      <em>{enabledCount} 个</em>
                    </li>
                    <li className={cn(runner?.allow_live_send ? "is-ok" : "is-warn")}>
                      <ShieldCheck size={13} />
                      <span>真实发送总开关</span>
                      <em>{runner?.allow_live_send ? "已开启" : "未开启"}</em>
                    </li>
                    <li className={cn(runnerOnline ? "is-ok" : "is-warn")}>
                      <Radio size={13} />
                      <span>微信执行端</span>
                      <em>{runnerOnline ? "在线" : "离线"}</em>
                    </li>
                    <li className={cn(groups.length ? "is-ok" : "is-warn")}>
                      <CircleAlert size={13} />
                      <span>群名与微信一致</span>
                      <em>发送时复核</em>
                    </li>
                  </ul>
                </section>
              </aside>
            </div>
          </div>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
