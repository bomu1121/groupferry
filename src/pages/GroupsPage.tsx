import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Plus, RefreshCw, Trash2, UsersRound } from "lucide-react";
import { api } from "../api";
import type { RunnerInfo } from "../api";
import type { Dashboard, TargetGroup } from "../types";
import { cn, relativeTime } from "../utils";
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
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [newGroup, setNewGroup] = useState("");
  const [newNote, setNewNote] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const result = await api.groups();
      setGroups(result.items);
    } catch (error) {
      notify(error instanceof Error ? error.message : "群列表载入失败", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadRunner = useCallback(async () => {
    try {
      setRunner(await api.runnerInfo());
    } catch {
      setRunner(null);
    }
  }, []);

  useEffect(() => {
    void load(true);
    void loadRunner();
    const timer = window.setInterval(() => {
      void load(false);
      void loadRunner();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [load, loadRunner]);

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

  const liveAgents = dashboard?.online_live_agents ?? 0;
  const online = !!dashboard?.allow_live_send && liveAgents > 0;
  const runnerOnline = (runner?.online_live_agents ?? 0) > 0;
  const enabledCount = groups.filter((group) => group.enabled).length;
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
            <div><dt>群资料</dt><dd className="tone-amber">未迁移</dd></div>
            <div><dt>最近看到</dt><dd>{lastSeenAt ? relativeTime(lastSeenAt) : "等待执行端"}</dd></div>
          </dl>

          <div className="runner-card">
            <div className="runner-card-head">
              <strong>微信执行端</strong>
              <span className={cn("status-dot", runnerOnline ? "tone-green" : "tone-amber")} />
            </div>
            <div className="runner-row"><span>回环地址</span><code>{runner?.url ?? "读取中…"}</code></div>
            <div className="runner-row"><span>在线真实端</span><strong>{runner?.online_live_agents ?? 0}</strong></div>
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
              <Button onClick={() => void copyCommand()} disabled={!runner?.command}>
                <Copy size={14} /> {copied ? "已复制" : "复制命令"}
              </Button>
              <Button onClick={() => void regenerateToken()} disabled={runnerBusy}>
                <KeyRound size={14} /> 换令牌
              </Button>
            </div>
          </div>

          <p className="side-hint">
            本地微信群同步尚未迁移；先手动添加群或等执行端心跳。真实发送要同时满足：面板总开关、执行端 --confirm-live。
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
            {loading && !groups.length ? (
              <Spinner label="载入群列表" />
            ) : groups.length ? (
              <div className="group-list">
                {groups.map((group) => (
                  <article key={group.id} className="group-row">
                    <div className="group-identity">
                      <GroupAvatar url={group.avatar_url} name={group.name} size={34} />
                      <div className="group-copy">
                        <div className="group-name-line">
                          <strong>{group.name}</strong>
                          {group.source !== "wechat" && <span className="quiet-tag">手动</span>}
                        </div>
                        <span>
                          {[
                            group.note && group.note !== "从微信会话自动同步" ? group.note : "",
                            group.last_seen_at ? `${relativeTime(group.last_seen_at)}看到` : "尚未在微信里看到"
                          ].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                    </div>
                    <Toggle
                      checked={group.enabled}
                      onChange={(next) => void toggleGroup(group, next)}
                      label={`${group.enabled ? "停用" : "启用"} ${group.name}`}
                    />
                    <IconButton label="删除群" onClick={() => void removeGroup(group)}>
                      <Trash2 size={14} />
                    </IconButton>
                  </article>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={<UsersRound size={24} />}
                title="还没有群"
                description="等本地微信库同步，或者手动添加一个。群名必须和微信里完全一致。"
              />
            )}

            <details className="add-group-panel">
              <summary><Plus size={14} /> 手动添加群</summary>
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
            </details>
          </div>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
