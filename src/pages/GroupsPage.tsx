import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleAlert,
  Copy,
  KeyRound,
  Link2,
  QrCode,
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
import { Button, EmptyState, GroupAvatar, IconButton, Toggle } from "../components/UI";
import { QuietLoad } from "../lib/quiet-load";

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
  const [relayOpen, setRelayOpen] = useState(false);
  const relayRef = useRef<HTMLDetailsElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sync, setSync] = useState<WeChatLocalStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);

  const load = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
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
        notify("远端执行端未连接；先在「远程连接」生成配对，再在微信所在电脑启动执行端", "error");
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

  const recreatePairing = async () => {
    if (relayReady && !relayExpired) {
      const ok = window.confirm("重新生成配对会让当前房间和配对码失效，远端执行端要用新命令重启。继续？");
      if (!ok) return;
    }
    await createPairing();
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
  const relayExpiresAt = runner?.relay?.expires_at ? new Date(runner.relay.expires_at) : null;
  const relayExpired =
    relayReady && !!relayExpiresAt && (runner?.relay?.expires_in_seconds ?? 0) <= 0;
  const relayNeedsAttention = relayReady && (!relayAgentOnline || relayExpired);
  const openRelay = () => {
    setRelayOpen(true);
    if (relayRef.current) relayRef.current.open = true;
  };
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
  const latestGroupSeen = groups.reduce(
    (latest, group) => (group.last_seen_at && group.last_seen_at > latest ? group.last_seen_at : latest),
    ""
  );
  const lastSyncedAt = sync?.last_sync || latestGroupSeen;
  const loginActive = !!login?.active;
  const loginImageVisible = !!login?.has_image && login.status !== "scanned";
  const loginIdle = !login || login.status === "idle";
  const loginNeedsCheck = loginIdle || login?.status === "cancelled";
  const loginLoggedIn = login?.status === "logged_in";
  const loginStatusText: Record<string, string> = {
    idle: "尚未检查远端微信登录状态。",
    waiting_agent: "等待执行端接收。",
    starting_wechat: "正在启动微信登录窗口。",
    qr_ready: "请用手机微信扫码。",
    scanned: "已扫码，请在手机上确认。",
    logged_in: "微信已登录。",
    expired: "二维码已失效。",
    failed: "抓取二维码失败，请检查执行端。",
    cancelled: "登录已取消。"
  };
  const loginMessage = loginIdle
    ? "尚未检查远端状态。点「检查微信登录」：已登录直接回报，未登录再取二维码。"
    : loginLoggedIn
      ? `上次检查 ${relativeTime(login.updated_at)} · 执行端在线，可以继续领任务`
      : login?.message || loginStatusText[login?.status || "idle"];
  const loginTitle = loginLoggedIn
    ? "微信已登录"
    : login?.status === "scanned"
      ? "已扫码"
      : login?.status === "qr_ready"
        ? "微信扫码登录"
        : "微信登录";
  const loginMark =
    loginLoggedIn ? (
      <ShieldCheck size={16} strokeWidth={1.9} />
    ) : login?.status === "scanned" ? (
      <Smartphone size={16} strokeWidth={1.9} />
    ) : login?.status === "failed" || login?.status === "expired" ? (
      <CircleAlert size={16} strokeWidth={1.9} />
    ) : login?.status === "waiting_agent" || login?.status === "starting_wechat" ? (
      <RefreshCw size={16} strokeWidth={1.9} className="login-spin" />
    ) : (
      <QrCode size={16} strokeWidth={1.9} />
    );
  const loginActionLabel =
    loginBusy
      ? "请求中"
      : loginNeedsCheck
        ? "检查微信登录"
        : loginLoggedIn
          ? "重新检查"
          : "获取登录二维码";

  useEffect(() => {
    if (relayNeedsAttention) setRelayOpen(true);
  }, [relayNeedsAttention]);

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
                  ? `${liveAgents} 个执行端在线`
                  : "执行端离线，发送会排队"}
            </p>
          </div>

          <div className="runner-card">
            <div className="runner-card-head">
              <strong>微信执行端</strong>
              <span className={cn("status-dot", runnerOnline ? "tone-green" : "tone-amber")} />
            </div>
            <div className="runner-row"><span>在线</span><strong>{runner?.online_live_agents ?? 0}</strong></div>
            <div className="runner-row">
              <span>远端</span>
              <strong className={cn(
                relayAgentOnline && !relayExpired ? "tone-green" : "tone-amber",
                relayExpired && "tone-red"
              )}>
                {relayExpired
                  ? "配对已过期"
                  : relayAgentOnline
                    ? "在线"
                    : relayConnected
                      ? "等待上线"
                      : relayReady
                        ? "未上线"
                        : "未配对"}
              </strong>
            </div>
            <div className="runner-live">
              <span>真实发送总开关</span>
              <Toggle
                checked={!!runner?.allow_live_send}
                disabled={runnerBusy}
                onChange={(next) => void setAllowLive(next)}
                label="真实发送总开关"
              />
            </div>

            <details
              ref={relayRef}
              className="runner-relay"
              open={relayOpen}
              onToggle={(event) => setRelayOpen(event.currentTarget.open)}
            >
              <summary>
                <span><Link2 size={12} /> 远程连接</span>
                <span className={cn("status-dot", relayAgentOnline && !relayExpired ? "tone-green" : "tone-amber")} />
              </summary>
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
                      {relayExpired ? "已过期于 " : "有效至 "}
                      {relayExpiresAt
                        ? relayExpiresAt.toLocaleString("zh-CN", {
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit"
                          })
                        : "服务端未返回"}
                    </span>
                    <span className={cn(relayExpired ? "tone-red" : relayAgentOnline ? "tone-green" : "tone-amber")}>
                      {relayAgentOnline
                        ? `远端在线${runner.relay.agent_name ? ` · ${runner.relay.agent_name}` : ""}`
                        : runner.relay.agent_last_seen_at
                          ? `最后心跳 ${relativeTime(runner.relay.agent_last_seen_at)}`
                          : "远端从未上线"}
                    </span>
                  </div>
                  {relayExpired ? (
                    <p className="runner-error">配对已过期，远端执行端不会再连上；请生成新配对，并在微信所在电脑重启执行端。</p>
                  ) : null}
                  <pre className="runner-command">{runner.relay.remote_command}</pre>
                  <Button className="wide-button" onClick={() => void copyRelayCommand()}>
                    <Copy size={13} /> 复制远程命令
                  </Button>
                  {runner.relay.last_error ? <p className="runner-error">{runner.relay.last_error}</p> : null}
                </>
              ) : null}
            </details>

            <details className="runner-details">
              <summary>本机调试（可选）</summary>
              <pre className="runner-command">{runner?.command ?? "等待宿主返回启动命令"}</pre>
              <div className="runner-actions">
                <Button onClick={() => void copyCommand()} disabled={!runner?.command}>
                  <Copy size={14} /> {copied ? "已复制" : "复制命令"}
                </Button>
                <Button onClick={() => void copySetupCommand()} disabled={!runner?.setup_command}>
                  <Copy size={14} /> 安装命令
                </Button>
              </div>
              <Button className="wide-button" onClick={() => void regenerateToken()} disabled={runnerBusy}>
                <KeyRound size={14} /> 换本机令牌
              </Button>
            </details>
          </div>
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
            <div><h1>群</h1></div>
            <div className="view-actions">
              <span className="quiet-count">{enabledCount} / {groups.length} 已启用</span>
            </div>
          </header>

          <div className="view-body groups-body">
            {relayNeedsAttention ? (
              <section className={cn("runner-alert", relayExpired && "is-error")} aria-live="polite">
                <CircleAlert size={16} />
                <div>
                  <strong>{relayExpired ? "远端配对已过期" : "远端执行端未连接"}</strong>
                  <p>
                    {relayExpired
                      ? `房间 ${runner?.relay.room ?? ""} 已在 ${relayExpiresAt?.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) ?? "此前"} 过期。生成新配对后，在微信所在电脑重启执行端即可恢复。`
                      : runner?.relay?.agent_last_seen_at
                        ? `远端最后心跳在 ${relativeTime(runner.relay.agent_last_seen_at)}；确认微信所在电脑和执行端仍在运行。`
                        : "还没有远端执行端连上这个房间；在微信所在电脑启动执行端后会显示在这里。"}
                  </p>
                </div>
                <div className="runner-alert-actions">
                  <Button variant="primary" onClick={() => void recreatePairing()} disabled={relayBusy || !relayUrl.trim()}>
                    {relayExpired ? "生成新配对" : "重新配对"}
                  </Button>
                  <Button onClick={openRelay}>远程连接</Button>
                </div>
              </section>
            ) : null}
            <section
              className={cn(
                "login-card",
                loginLoggedIn && "is-ok",
                (login?.status === "expired" || login?.status === "failed") && "is-error",
                loginActive && "is-active",
                loginImageVisible && "has-qr"
              )}
              aria-label="微信扫码登录"
            >
              <span className="login-mark" aria-hidden="true">{loginMark}</span>
              <div className="login-copy">
                <div className="login-head">
                  <strong>{loginTitle}</strong>
                  {loginActive ? <span className="login-live">进行中</span> : null}
                  {login?.has_image ? (
                    <span className="login-expiry">{login.expires_in_seconds}s 后失效</span>
                  ) : null}
                </div>
                <p>{loginMessage}</p>
              </div>
              <div className="login-actions">
                {!loginActive ? (
                  <Button
                    variant={loginLoggedIn ? "ghost" : "primary"}
                    onClick={() => void startLogin()}
                    disabled={loginBusy || !loginAgentReady}
                    title={loginAgentReady ? undefined : "远端执行端未连接，或没有登录截图能力"}
                  >
                    {loginLoggedIn ? <RefreshCw size={13} /> : <QrCode size={13} />} {loginActionLabel}
                  </Button>
                ) : (
                  <Button onClick={() => void cancelLogin()} disabled={loginBusy}>
                    <XCircle size={13} /> 取消登录
                  </Button>
                )}
                {login && (login.status === "expired" || login.status === "failed") ? (
                  <Button onClick={() => void startLogin()} disabled={loginBusy}>
                    <RefreshCw size={13} /> 重新获取
                  </Button>
                ) : null}
              </div>
              {login && loginImageVisible ? (
                <div className="login-qr-frame">
                  <img
                    src={`data:image/png;base64,${login.image_base64}`}
                    alt="微信登录二维码"
                    width={login.width || undefined}
                    height={login.height || undefined}
                  />
                </div>
              ) : null}
            </section>

            <div className="groups-workspace">
              <section className="groups-main" aria-label="群列表">
                <div className="groups-list-tools">
                  <span className="quiet-count">
                    {sync?.running
                      ? "正在扫描微信会话，可能需要十几秒…"
                      : sync?.state === "error"
                        ? sync.last_error || "上次同步失败"
                        : lastSyncedAt
                          ? `上次同步 ${relativeTime(lastSyncedAt)}`
                          : syncAvailability.ready
                            ? "还没有从微信同步过"
                            : syncAvailability.reason}
                  </span>
                  {groups.length > 0 && (
                    <Button
                      onClick={() => void startSync()}
                      disabled={syncBusy || !syncAvailability.ready}
                      title={syncAvailability.reason}
                    >
                      <RefreshCw size={14} /> {sync?.running ? "同步中" : "从微信同步"}
                    </Button>
                  )}
                </div>
                <div className="groups-list-head">
                  <span>群名称</span>
                  <span>最近同步</span>
                  <span>启用</span>
                </div>

                {loading && !groups.length ? (
                  <QuietLoad label="正在载入群列表…" compact />
                ) : groups.length ? (
                  <div className="group-list">
                    {groups.map((group) => (
                      <article key={group.id} className="group-row">
                        <div className="group-identity">
                          <GroupAvatar url={group.avatar_url} name={group.name} size={30} />
                          <div className="group-copy">
                            <div className="group-name-line">
                              <strong>{group.name}</strong>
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
                    description={
                      syncAvailability.ready
                        ? "从微信会话同步一次，这里会出现可选择的群。"
                        : relayExpired
                          ? "远端配对已过期。生成新配对并在微信所在电脑重启执行端后，就能同步群列表。"
                          : "远端执行端连上后，这里会列出微信里的群。"
                    }
                    action={
                      syncAvailability.ready ? (
                        <Button
                          variant="primary"
                          onClick={() => void startSync()}
                          disabled={syncBusy}
                        >
                          <RefreshCw size={14} /> {sync?.running ? "同步中" : "从微信同步"}
                        </Button>
                      ) : (
                        <Button variant="primary" onClick={openRelay}>
                          <Link2 size={14} /> 配置远程连接
                        </Button>
                      )
                    }
                  />
                )}
              </section>
            </div>
          </div>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
