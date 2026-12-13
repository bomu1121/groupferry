import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Copy,
  KeyRound,
  Link2,
  LoaderCircle,
  MonitorSmartphone,
  QrCode,
  RefreshCw,
  Search,
  ServerCog,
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
import { humanizeGroupSyncError, resolveSyncAvailability } from "../lib/syncAvailability";
import {
  Badge,
  Button,
  EmptyState,
  GroupAvatar,
  IconButton,
  Modal,
  Toggle,
  useConfirmDialog
} from "../components/UI";
import { QuietLoad } from "../lib/quiet-load";

type Notify = (message: string, kind?: "success" | "error" | "info") => void;
type GroupFilter = "all" | "enabled" | "disabled";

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
  const [groupsError, setGroupsError] = useState("");
  const [runner, setRunner] = useState<RunnerInfo | null>(null);
  const [runnerError, setRunnerError] = useState("");
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [login, setLogin] = useState<LoginStatus | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [relayUrl, setRelayUrl] = useState("");
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayOpen, setRelayOpen] = useState(false);
  const [copiedAction, setCopiedAction] = useState("");
  const [loading, setLoading] = useState(true);
  const [sync, setSync] = useState<WeChatLocalStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<GroupFilter>("all");
  const [pendingGroups, setPendingGroups] = useState<Set<string>>(() => new Set());
  const syncResultPending = useRef(false);
  const previousLoginStatus = useRef("");
  const confirm = useConfirmDialog();

  const load = useCallback(
    async (showLoading = false) => {
      if (showLoading) setLoading(true);
      try {
        const result = await groupsWithAvatars();
        setGroups(result.items);
        setGroupsError("");
      } catch (error) {
        const message = error instanceof Error ? error.message : "群列表载入失败";
        setGroupsError(message);
        if (showLoading) notify(message, "error");
      } finally {
        setLoading(false);
      }
    },
    [notify]
  );

  const loadRunner = useCallback(async () => {
    try {
      const info = await api.runnerInfo();
      setRunner(info);
      setRunnerError("");
      setRelayUrl((current) => current || info.relay?.url || "");
    } catch (error) {
      setRunner(null);
      setRunnerError(error instanceof Error ? error.message : "执行端状态读取失败");
    }
  }, []);

  const loadLogin = useCallback(async () => {
    try {
      setLogin(await api.loginStatus());
    } catch {
      // An older host may not expose the login capability. The action explains
      // why it is unavailable instead of replacing the whole page.
    }
  }, []);

  const loadSync = useCallback(async () => {
    try {
      setSync(await api.wechatLocal());
    } catch {
      // Group sync is optional; keep the last known state on older hosts.
    }
  }, []);

  useEffect(() => {
    void load(true);
    void loadRunner();
    void loadLogin();
    void loadSync();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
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
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void loadLogin();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [loadLogin]);

  useEffect(() => {
    if (!sync?.running) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void loadSync();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [sync?.running, loadSync]);

  useEffect(() => {
    if (!syncResultPending.current || !sync || sync.running || sync.state === "requested") {
      return;
    }
    syncResultPending.current = false;
    if (sync.state === "error") {
      notify(humanizeGroupSyncError(sync.last_error || "群同步失败"), "error");
      return;
    }
    if (sync.state === "done") {
      const count = sync.group_count ?? 0;
      notify(
        count > 0
          ? sync.complete
            ? `同步完成，已读取 ${count} 个微信群`
            : `已读取 ${count} 个微信群，列表尚未完整`
          : "同步完成，群列表为空",
        count > 0 && sync.complete ? "success" : "info"
      );
    }
  }, [notify, sync]);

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
      notify(enabled ? "真实发送已开启；执行端仍需要 -ConfirmLive" : "真实发送已关闭", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "切换失败", "error");
    } finally {
      setRunnerBusy(false);
    }
  };

  const requestSetAllowLive = (enabled: boolean) => {
    if (!enabled) {
      void setAllowLive(false);
      return;
    }
    confirm.ask({
      title: "开启真实发送？",
      description: "开启后，面板中的真实任务才会进入微信执行端。执行端仍需以 live 模式运行并带 -ConfirmLive。",
      confirmLabel: "开启真实发送",
      tone: "danger",
      action: () => setAllowLive(true)
    });
  };

  const regenerateToken = () => {
    confirm.ask({
      title: "更换本机令牌？",
      description: "当前执行端会立刻断开，需要使用新启动命令重新连接。",
      confirmLabel: "更换令牌",
      tone: "danger",
      action: async () => {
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
      }
    });
  };

  const copyText = async (text: string, label: string, actionKey: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAction(actionKey);
      window.setTimeout(() => setCopiedAction((current) => (current === actionKey ? "" : current)), 1800);
      notify(`${label}已复制`, "success");
    } catch {
      notify("复制失败，请手动选中命令", "error");
    }
  };

  const toggleGroup = async (group: TargetGroup, enabled: boolean) => {
    if (pendingGroups.has(group.id)) return;
    setPendingGroups((current) => new Set(current).add(group.id));
    setGroups((items) => items.map((item) => (item.id === group.id ? { ...item, enabled } : item)));
    try {
      const updated = await api.updateGroup(group.id, { enabled });
      setGroups((items) => items.map((item) => (item.id === group.id ? updated : item)));
      await refreshDashboard();
      notify(enabled ? `已启用「${group.name}」` : `已停用「${group.name}」`, "success");
    } catch (error) {
      setGroups((items) =>
        items.map((item) => (item.id === group.id ? { ...item, enabled: group.enabled } : item))
      );
      notify(error instanceof Error ? error.message : "更新失败", "error");
    } finally {
      setPendingGroups((current) => {
        const next = new Set(current);
        next.delete(group.id);
        return next;
      });
    }
  };

  const startSync = async (automatic = false) => {
    setSyncBusy(true);
    syncResultPending.current = true;
    try {
      setSync(await api.syncGroups());
      notify(
        automatic ? "微信已登录，正在自动同步群列表" : "正在读取微信完整群列表，结果会自动显示",
        "info"
      );
    } catch (error) {
      syncResultPending.current = false;
      notify(error instanceof Error ? error.message : "群同步请求失败", "error");
    } finally {
      setSyncBusy(false);
    }
  };

  useEffect(() => {
    const status = login?.status || "";
    const becameLoggedIn = previousLoginStatus.current !== "logged_in" && status === "logged_in";
    previousLoginStatus.current = status;
    if (becameLoggedIn && sync?.state === "error" && !sync.running) {
      void startSync(true);
    }
  }, [login?.status, sync?.state, sync?.running]);

  const removeGroup = (group: TargetGroup) => {
    confirm.ask({
      title: `移除「${group.name}」？`,
      description: "该群会从可发送列表里移除。已经产生的发送记录和图片不会被删除。",
      confirmLabel: "从列表移除",
      tone: "danger",
      action: async () => {
        try {
          await api.deleteGroup(group.id);
          setGroups((items) => items.filter((item) => item.id !== group.id));
          await refreshDashboard();
          notify("群已从列表移除", "info");
        } catch (error) {
          notify(error instanceof Error ? error.message : "删除失败", "error");
        }
      }
    });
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
        notify("执行端未连接；先配置远程连接或启动本机执行端", "error");
      }
      return;
    }
    setLoginBusy(true);
    try {
      const status = await api.loginStart();
      setLogin(status);
      notify(
        status.status === "logged_in" ? "执行端回报微信已登录" : "已请求执行端读取微信登录状态",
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

  const recreatePairing = () => {
    if (relayReady && !relayExpired) {
      confirm.ask({
        title: "重新生成配对？",
        description: "当前房间和配对码会立即失效，远端执行端需要使用新命令重新启动。",
        confirmLabel: "重新生成",
        tone: "danger",
        action: createPairing
      });
      return;
    }
    void createPairing();
  };

  const disableRelay = () => {
    confirm.ask({
      title: "停用远程中继？",
      description: "远端执行端会断开。已经排队的数据仍留在宿主里，重新配对后可继续。",
      confirmLabel: "停用中继",
      tone: "danger",
      action: () => saveRelay(false)
    });
  };

  const liveAgents = dashboard?.online_live_agents ?? 0;
  const online = !!dashboard?.allow_live_send && liveAgents > 0;
  const runnerOnline = (runner?.online_live_agents ?? 0) > 0;
  const relayConnected = !!runner?.relay?.connected;
  const relayAgentOnline = !!runner?.relay?.agent_online;
  const relayReady = !!(runner?.relay?.enabled && runner.relay.room);
  const relayExpiresAt = runner?.relay?.expires_at ? new Date(runner.relay.expires_at) : null;
  const relayExpired =
    relayReady &&
    !relayConnected &&
    !relayAgentOnline &&
    !!relayExpiresAt &&
    ((runner?.relay?.expires_in_seconds ?? 1) <= 0 || relayExpiresAt.getTime() <= Date.now());
  const relayNeedsAttention = relayReady && (!relayAgentOnline || relayExpired);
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
  const disabledCount = groups.length - enabledCount;
  const filteredGroups = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("zh-CN");
    return groups.filter((group) => {
      const matchesFilter =
        filter === "all" ||
        (filter === "enabled" && group.enabled) ||
        (filter === "disabled" && !group.enabled);
      if (!matchesFilter) return false;
      if (!needle) return true;
      return `${group.name} ${group.note}`.toLocaleLowerCase("zh-CN").includes(needle);
    });
  }, [filter, groups, query]);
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
    idle: "尚未读取执行端的微信登录状态。",
    waiting_agent: "执行端正在读取微信登录窗口。",
    starting_wechat: "正在启动微信登录窗口。",
    qr_ready: "请用手机微信扫码。",
    scanned: "已扫码，请在手机上确认。",
    logged_in: "微信已登录。",
    expired: "二维码已失效。",
    failed: "抓取二维码失败，请检查执行端。",
    cancelled: "登录已取消。"
  };
  const loginMessage = loginIdle
    ? "在线只代表连接正常；读取登录状态需要操作远端微信，未登录时会继续显示二维码。"
    : loginLoggedIn
      ? `上次检查 ${relativeTime(login.updated_at)} · 执行端可以继续领任务`
      : login?.message || loginStatusText[login?.status || "idle"];
  const loginTitle = loginLoggedIn
    ? "微信已登录"
    : login?.status === "scanned"
      ? "已扫码，等待确认"
      : login?.status === "qr_ready"
        ? "扫码登录微信"
        : loginActive
          ? "正在连接微信"
          : "登录状态尚未读取";
  const loginMark = loginLoggedIn ? (
    <ShieldCheck size={17} strokeWidth={1.9} />
  ) : login?.status === "scanned" ? (
    <Smartphone size={17} strokeWidth={1.9} />
  ) : login?.status === "failed" || login?.status === "expired" ? (
    <CircleAlert size={17} strokeWidth={1.9} />
  ) : loginActive ? (
    <RefreshCw size={17} strokeWidth={1.9} className="login-spin" />
  ) : (
    <QrCode size={17} strokeWidth={1.9} />
  );
  const loginActionLabel = loginBusy
    ? "请求中"
    : loginNeedsCheck
      ? "读取登录状态"
      : loginLoggedIn
        ? "重新检查"
        : "获取二维码";
  const loginPrerequisite = loginAgentReady
    ? ""
    : relayAgentOnline
      ? runner?.relay?.agent_mode !== "live"
        ? "远端执行端需要 live 模式"
        : "远端执行端缺少登录截图能力"
      : "先启动本机执行端或连接远端";
  const remoteState = !runner
    ? "正在读取"
    : !relayReady
      ? "未配置远程中继"
      : relayExpired
        ? "配对已过期"
        : relayAgentOnline
          ? `远端在线${runner.relay.agent_name ? ` · ${runner.relay.agent_name}` : ""}`
          : relayConnected
            ? "中继可达，等待执行端"
            : "等待中继心跳";
  const runnerHeadline = !runner
    ? "正在读取执行端"
    : runnerOnline
      ? `${runner.online_live_agents} 个执行端在线`
      : relayAgentOnline
        ? "远端执行端在线"
        : "没有可用的真实执行端";
  const syncErrorText =
    sync?.state === "error"
      ? loginActive
        ? "微信尚未登录。先完成二维码登录，随后再重新同步微信群。"
        : humanizeGroupSyncError(sync.last_error || "群同步失败")
      : "";
  const syncFinished = !sync?.running && sync?.state === "done";
  const syncText = sync?.running
    ? "正在读取微信完整群列表，可能需要十几秒"
    : sync?.state === "error"
      ? syncErrorText
      : syncFinished
        ? (sync.group_count ?? 0) > 0
          ? sync.complete
            ? `同步完成，已读取 ${sync.group_count} 个微信群`
            : `已读取 ${sync.group_count} 个微信群，列表尚未完整`
          : "同步完成，群列表为空"
      : lastSyncedAt
        ? `上次同步 ${relativeTime(lastSyncedAt)}`
        : syncAvailability.ready
          ? "还没有从微信同步过"
          : syncAvailability.reason;

  return (
    <>
      <aside className="shell-sidebar" aria-label="运行环境">
        <div className="shell-sidebar-inner">
          <div className="side-nav">
            <div className="side-head">
              <div className="side-title-row">
                <span className="side-title">运行环境</span>
                <span
                  className={cn(
                    "status-dot",
                    runnerOnline || relayAgentOnline ? "tone-green" : "tone-amber"
                  )}
                />
              </div>
              <IconButton
                label="刷新运行状态"
                onClick={() => {
                  void load(false);
                  void loadRunner();
                  void loadSync();
                }}
                disabled={loading}
              >
                <RefreshCw size={14} className={loading ? "spin" : undefined} />
              </IconButton>
            </div>

            <div className="side-scroll">
              <section className="runner-overview" aria-label="执行端概况">
                <div className="runner-overview-head">
                  <span className={cn("runner-state-mark", runnerOnline || relayAgentOnline ? "is-on" : "")}>
                    <MonitorSmartphone size={16} />
                  </span>
                  <div>
                    <strong>{runnerHeadline}</strong>
                    <p>{online ? "真实发送链路已就绪" : "发送任务会排队等待执行端"}</p>
                  </div>
                </div>
                <dl className="runner-facts">
                  <div>
                    <dt>在线执行端</dt>
                    <dd>{runner ? `${runner.online_live_agents} 在线` : "读取中"}</dd>
                  </div>
                  <div>
                    <dt>远程执行端</dt>
                    <dd className={cn(relayAgentOnline && !relayExpired && "is-ok", relayExpired && "is-bad")}>
                      {remoteState}
                    </dd>
                  </div>
                  <div>
                    <dt>中继服务</dt>
                    <dd>{relayConnected ? "可达" : relayReady ? "未回应" : "未启用"}</dd>
                  </div>
                </dl>
                {runnerError ? <p className="runner-error">{runnerError}</p> : null}
                <Button className="wide-button runner-settings-button" onClick={() => setRelayOpen(true)}>
                  <Link2 size={14} />
                  连接与配对
                  <ChevronRight size={14} />
                </Button>
              </section>

              <details className="runner-details">
                <summary>本机调试</summary>
                <p className="runner-details-copy">
                  用于本机微信调试。安装或更换令牌时使用，正常远程使用不需要展开。
                </p>
                <pre className="runner-command">{runner?.command ?? "等待宿主返回启动命令"}</pre>
                <div className="runner-actions">
                  <Button
                    size="sm"
                    onClick={() => void copyText(runner?.command || "", "启动命令", "local-command")}
                    disabled={!runner?.command}
                  >
                    <Copy size={13} />
                    {copiedAction === "local-command" ? "已复制" : "复制命令"}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => void copyText(runner?.setup_command || "", "安装命令", "setup-command")}
                    disabled={!runner?.setup_command}
                  >
                    <Copy size={13} />
                    {copiedAction === "setup-command" ? "已复制" : "安装命令"}
                  </Button>
                </div>
                <Button
                  className="wide-button"
                  variant="ghost"
                  size="sm"
                  onClick={regenerateToken}
                  disabled={runnerBusy}
                >
                  <KeyRound size={13} />
                  更换本机令牌
                </Button>
              </details>
            </div>

            <div className="side-foot">
              <div className={cn("side-runtime-foot", online && loginLoggedIn ? "is-on" : "is-off")}>
                <span className="status-dot" />
                <span>
                  {!online
                    ? "执行端离线，任务会排队"
                    : loginLoggedIn
                      ? "微信已登录，可接收任务"
                      : "执行端在线，微信状态待确认"}
                </span>
              </div>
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
                </div>
                <div className="view-actions groups-head-summary">
                  <Badge tone={enabledCount ? "green" : "neutral"} dot>
                    {enabledCount} 个可发送
                  </Badge>
                  <span className="quiet-count">{groups.length} 个群</span>
                </div>
              </header>

              <div className="view-body groups-body">
                <section className="runtime-bar" aria-label="运行状态">
                  <div className="runtime-item">
                    <div className="runtime-kicker">
                      <ServerCog size={14} />
                      执行端
                    </div>
                    <div className="runtime-value">
                      <span className={cn("status-dot", runnerOnline || relayAgentOnline ? "tone-green" : "tone-amber")} />
                      <strong>{runnerHeadline}</strong>
                    </div>
                    <p>{remoteState}</p>
                    <button type="button" className="runtime-inline-action" onClick={() => setRelayOpen(true)}>
                      连接设置
                      <ChevronRight size={13} />
                    </button>
                  </div>

                  <div
                    className={cn(
                      "runtime-item",
                      loginLoggedIn && "is-ok",
                      (login?.status === "expired" || login?.status === "failed") && "is-warn"
                    )}
                  >
                    <div className="runtime-kicker">
                      {loginMark}
                      微信登录
                    </div>
                    <div className="runtime-value">
                      <strong>{loginTitle}</strong>
                      {loginActive ? <span className="runtime-live">进行中</span> : null}
                    </div>
                    <p>{loginMessage}</p>
                    <div className="runtime-actions">
                      {loginActive ? (
                        <Button size="sm" variant="ghost" onClick={() => void cancelLogin()} disabled={loginBusy}>
                          <XCircle size={13} />
                          取消
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void startLogin()}
                          disabled={loginBusy || !loginAgentReady}
                          title={loginAgentReady ? undefined : loginPrerequisite}
                        >
                          {loginLoggedIn || loginNeedsCheck ? (
                            <RefreshCw size={13} />
                          ) : (
                            <QrCode size={13} />
                          )}
                          {loginActionLabel}
                        </Button>
                      )}
                      {!loginAgentReady ? <span className="runtime-action-hint">{loginPrerequisite}</span> : null}
                    </div>
                  </div>

                  <div className={cn("runtime-item", runner?.allow_live_send && "is-live")}>
                    <div className="runtime-kicker">
                      <ShieldCheck size={14} />
                      真实发送
                    </div>
                    <div className="runtime-value">
                      <strong>{runner?.allow_live_send ? "总开关已开启" : "总开关已关闭"}</strong>
                      <span className={cn("runtime-live", runner?.allow_live_send && "is-danger")}>
                        {runner?.allow_live_send ? "会真实发送" : "安全状态"}
                      </span>
                    </div>
                    <p>开启后仍需执行端以 live 模式运行并确认。</p>
                    <label className="runtime-switch">
                      <span>{runner?.allow_live_send ? "开启" : "关闭"}</span>
                      <Toggle
                        checked={!!runner?.allow_live_send}
                        disabled={runnerBusy}
                        onChange={requestSetAllowLive}
                        label="真实发送总开关"
                      />
                    </label>
                  </div>
                </section>

                {relayNeedsAttention ? (
                  <section className={cn("runtime-recovery", relayExpired && "is-error")} aria-live="polite">
                    <span className="runtime-recovery-mark">
                      <CircleAlert size={16} />
                    </span>
                    <div>
                      <strong>{relayExpired ? "远端配对已过期" : "远端执行端尚未连接"}</strong>
                      <span>
                        {relayExpired
                          ? `房间 ${runner?.relay.room || ""} 已于 ${
                              relayExpiresAt?.toLocaleString("zh-CN", {
                                month: "2-digit",
                                day: "2-digit",
                                hour: "2-digit",
                                minute: "2-digit"
                              }) || "此前"
                            } 过期`
                          : runner?.relay?.agent_last_seen_at
                            ? `最后心跳 ${relativeTime(runner.relay.agent_last_seen_at)}`
                            : "生成配对后，到微信所在电脑启动执行端"}
                      </span>
                    </div>
                    <Button size="sm" variant="primary" onClick={() => setRelayOpen(true)}>
                      {relayExpired ? "恢复连接" : "查看连接"}
                    </Button>
                  </section>
                ) : null}

                {loginImageVisible || login?.status === "scanned" ? (
                  <section className={cn("login-session", login?.has_image && "has-image")} aria-label="微信登录进度">
                    <span className={cn("login-session-mark", login?.status === "scanned" && "is-ok")}>
                      {loginMark}
                    </span>
                    <div className="login-session-copy">
                      <div className="login-session-head">
                        <strong>{loginTitle}</strong>
                        {login?.has_image ? (
                          <span>二维码 {login.expires_in_seconds}s 后失效</span>
                        ) : null}
                      </div>
                      <p>{loginMessage}</p>
                      {login?.has_image ? (
                        <div className="login-qr-frame">
                          <img
                            src={`data:image/png;base64,${login.image_base64}`}
                            alt="微信登录二维码"
                            width={login.width || undefined}
                            height={login.height || undefined}
                          />
                        </div>
                      ) : null}
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => void cancelLogin()} disabled={loginBusy}>
                      取消登录
                    </Button>
                  </section>
                ) : null}

                <section className="groups-workspace" aria-label="群管理">
                  <div className="groups-toolbar">
                    <div className="groups-toolbar-title">
                      <strong>群列表</strong>
                      <span>
                        {filteredGroups.length}
                        {filteredGroups.length !== groups.length ? ` / ${groups.length}` : ""} 个
                      </span>
                    </div>
                    <label className="groups-search">
                      <Search size={14} />
                      <input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="搜索群名或备注"
                        aria-label="搜索群"
                      />
                      {query ? (
                        <button type="button" onClick={() => setQuery("")} aria-label="清空搜索">
                          ×
                        </button>
                      ) : null}
                    </label>
                    <div className="groups-filter" role="group" aria-label="筛选群">
                      {([
                        ["all", "全部", groups.length],
                        ["enabled", "启用", enabledCount],
                        ["disabled", "停用", disabledCount]
                      ] as const).map(([value, label, count]) => (
                        <button
                          key={value}
                          type="button"
                          className={cn(filter === value && "is-active")}
                          aria-pressed={filter === value}
                          onClick={() => setFilter(value)}
                        >
                          {label}
                          <span>{count}</span>
                        </button>
                      ))}
                    </div>
                    <Button
                      size="sm"
                      onClick={() => void startSync()}
                      disabled={syncBusy || sync?.running || !syncAvailability.ready}
                      title={syncAvailability.ready ? undefined : syncAvailability.reason}
                    >
                      <RefreshCw size={13} className={syncBusy || sync?.running ? "spin" : undefined} />
                      {sync?.running ? "同步中" : "从微信同步"}
                    </Button>
                  </div>

                  <div
                    className={cn(
                      "groups-sync-line",
                      sync?.running && "is-running",
                      sync?.state === "error" && "is-error",
                      syncFinished && "is-done"
                    )}
                  >
                    {sync?.running ? (
                      <LoaderCircle size={14} className="spin" />
                    ) : sync?.state === "error" || groupsError ? (
                      <CircleAlert size={14} />
                    ) : syncFinished ? (
                      <CircleCheck size={14} />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    <span title={sync?.last_error || groupsError || undefined}>
                      {groupsError || syncText}
                    </span>
                    {groupsError ? (
                      <button type="button" onClick={() => void load(true)}>
                        重试
                      </button>
                    ) : sync?.state === "error" ? (
                      <>
                        {loginAgentReady && !loginActive ? (
                          <button type="button" onClick={() => void startLogin()}>
                            读取登录状态
                          </button>
                        ) : null}
                        <button type="button" onClick={() => void startSync()}>
                          重新同步
                        </button>
                      </>
                    ) : !syncAvailability.ready ? (
                      <button type="button" onClick={() => setRelayOpen(true)}>
                        查看连接要求
                      </button>
                    ) : null}
                  </div>

                  <div className="groups-list-head" aria-hidden="true">
                    <span>微信群</span>
                    <span>最近同步</span>
                    <span>接收</span>
                    <span />
                  </div>

                  {loading && !groups.length ? (
                    <QuietLoad label="正在载入群列表…" compact />
                  ) : filteredGroups.length ? (
                    <div className="group-list">
                      {filteredGroups.map((group) => {
                        const pending = pendingGroups.has(group.id);
                        return (
                          <article
                            key={group.id}
                            className={cn(
                              "group-row",
                              pending && "is-pending",
                              !group.enabled && !pending && "is-disabled"
                            )}
                          >
                            <div className="group-identity">
                              <GroupAvatar url={group.avatar_url} name={group.name} size={32} />
                              <div className="group-copy">
                                <div className="group-name-line">
                                  <strong>{group.name}</strong>
                                  <span className={cn("group-enable-state", group.enabled && "is-on")}>
                                    {pending ? "更新中" : group.enabled ? "可发送" : "已停用"}
                                  </span>
                                </div>
                                <span>
                                  {group.note &&
                                  !["从微信会话自动同步", "微信 · 自动同步"].includes(group.note)
                                    ? group.note
                                    : "微信 · 自动同步"}
                                </span>
                              </div>
                            </div>
                            <span className="group-last-seen">
                              {group.last_seen_at ? relativeTime(group.last_seen_at) : "尚未看到"}
                            </span>
                            <div className="group-controls">
                              {pending ? <LoaderCircle size={14} className="spin" /> : null}
                              <Toggle
                                checked={group.enabled}
                                disabled={pending}
                                onChange={(next) => void toggleGroup(group, next)}
                                label={`${group.enabled ? "停止接收" : "允许发送到"} ${group.name}`}
                              />
                              <IconButton
                                label={`从列表移除 ${group.name}`}
                                className="group-delete"
                                onClick={() => removeGroup(group)}
                              >
                                <Trash2 size={14} />
                              </IconButton>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : groups.length ? (
                    <EmptyState
                      icon={<Search size={22} />}
                      title="没有匹配的群"
                      description="换个关键词，或切回全部群继续查找。"
                      action={
                        <Button
                          size="sm"
                          onClick={() => {
                            setQuery("");
                            setFilter("all");
                          }}
                        >
                          清除筛选
                        </Button>
                      }
                    />
                  ) : (
                    <EmptyState
                      icon={<UsersRound size={22} />}
                      title={groupsError ? "群列表暂时没有载入" : "还没有群"}
                      description={
                        groupsError
                          ? groupsError
                          : syncAvailability.ready
                            ? "从微信读取一次完整群列表，这里会出现可选择的群。"
                            : relayExpired
                              ? "远端配对已过期。恢复连接后就能同步群列表。"
                              : syncAvailability.reason
                      }
                      action={
                        <div className="empty-actions">
                          <Button onClick={() => void load(true)} disabled={loading}>
                            <RefreshCw size={13} />
                            重试
                          </Button>
                          {syncAvailability.ready ? (
                            <Button
                              variant="primary"
                              onClick={() => void startSync()}
                              disabled={syncBusy || sync?.running}
                            >
                              <RefreshCw size={13} />
                              {sync?.running ? "同步中" : "从微信同步"}
                            </Button>
                          ) : (
                            <Button variant="primary" onClick={() => setRelayOpen(true)}>
                              <Link2 size={13} />
                              配置连接
                            </Button>
                          )}
                        </div>
                      }
                    />
                  )}
                </section>
              </div>
            </div>
          </div>
        </div>
      </main>

      <Modal
        open={relayOpen}
        title="远程执行端"
        description="远程电脑保持微信和执行端在线。这里只管理中继地址、配对和启动命令。"
        width={620}
        onClose={() => {
          if (!relayBusy) setRelayOpen(false);
        }}
        footer={
          <>
            {relayReady ? (
              <Button
                variant="danger"
                onClick={disableRelay}
                disabled={relayBusy}
                className="relay-disable"
              >
                停用中继
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setRelayOpen(false)} disabled={relayBusy}>
              关闭
            </Button>
          </>
        }
      >
        <div className="relay-modal-status">
          <span
            className={cn(
              "relay-state-icon",
              relayAgentOnline && !relayExpired && "is-ok",
              relayExpired && "is-bad"
            )}
          >
            {relayAgentOnline && !relayExpired ? <CircleCheck size={18} /> : <CircleAlert size={18} />}
          </span>
          <div>
            <strong>{remoteState}</strong>
            <p>
              {relayAgentOnline
                ? runner?.relay.agent_last_seen_at
                  ? `最后心跳 ${relativeTime(runner.relay.agent_last_seen_at)}`
                  : "执行端在线"
                : relayExpired
                  ? "当前配对不能继续使用，请生成新配对。"
                  : "保存中继地址后，生成一次配对并在微信所在电脑启动执行端。"}
            </p>
          </div>
        </div>

        <form
          className="relay-form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveRelay(true);
          }}
        >
          <label>
            <span>同步服务器地址</span>
            <input
              value={relayUrl}
              onChange={(event) => setRelayUrl(event.target.value)}
              placeholder="http://10.88.0.1:8787"
              autoComplete="off"
              data-autofocus
            />
          </label>
          <div className="relay-form-actions">
            <Button type="submit" disabled={relayBusy || !relayUrl.trim()}>
              保存地址
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={recreatePairing}
              disabled={relayBusy || !relayUrl.trim()}
            >
              <Link2 size={14} />
              {relayExpired ? "生成新配对" : relayReady ? "重新生成配对" : "生成配对"}
            </Button>
          </div>
        </form>
        <p className="relay-auto-note">
          连接期间会自动续期。同步服务异常退出时，服务器看门狗会在一分钟内拉起并恢复房间。
        </p>

        {runner?.relay?.room ? (
          <div className="relay-pairing">
            <div className="relay-pairing-facts">
              <div>
                <span>房间</span>
                <code>{runner.relay.room}</code>
              </div>
              <div>
                <span>配对码</span>
                <strong>{runner.relay.runner_code}</strong>
              </div>
              <div>
                <span>{relayExpired ? "过期时间" : relayConnected || relayAgentOnline ? "续期状态" : "有效至"}</span>
                <b>
                  {relayConnected || relayAgentOnline
                    ? "连接活跃，自动续期"
                    : relayExpiresAt
                    ? relayExpiresAt.toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit"
                      })
                    : "服务端未返回"}
                </b>
              </div>
              <div>
                <span>远端版本</span>
                <b>{runner.relay.agent_name || "尚未上报"}</b>
              </div>
            </div>
            {relayExpired ? (
              <p className="relay-callout">
                这个配对已经失效。生成新配对后，用下方新命令重启远端执行端。
              </p>
            ) : null}
            <div className="relay-command-head">
              <span>远端启动命令</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void copyText(runner.relay.remote_command, "远程启动命令", "relay-command")
                }
              >
                <Copy size={13} />
                {copiedAction === "relay-command" ? "已复制" : "复制"}
              </Button>
            </div>
            <pre className="runner-command">{runner.relay.remote_command}</pre>
            {runner.relay.last_error ? <p className="runner-error">{runner.relay.last_error}</p> : null}
          </div>
        ) : null}
      </Modal>

      {confirm.dialog}
    </>
  );
}
