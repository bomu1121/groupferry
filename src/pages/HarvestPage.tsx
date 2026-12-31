import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Check,
  EyeOff,
  Image as ImageIcon,
  Images,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UsersRound
} from "lucide-react";
import { api } from "../api";
import { AssetImage } from "../components/AssetImage";
import type { Dashboard, HarvestImage, HarvestOverview, TargetGroup, WatchGroup } from "../types";
import { cn, formatBytes, formatTime, relativeTime } from "../utils";
import { Button, EmptyState, IconButton, Modal, Toggle, useConfirmDialog } from "../components/UI";
import { QuietLoad } from "../lib/quiet-load";

type Notify = (message: string, kind?: "success" | "error" | "info") => void;

export function HarvestPage({
  nav,
  dashboard,
  notify,
  refreshDashboard,
  onForward
}: {
  nav?: ReactNode;
  dashboard: Dashboard | null;
  notify: Notify;
  refreshDashboard: () => Promise<void>;
  onForward: (draftId: string) => void;
}) {
  const [data, setData] = useState<HarvestOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState<"all" | "new">("all");
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<HarvestImage | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [allGroups, setAllGroups] = useState<TargetGroup[]>([]);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [pendingWatches, setPendingWatches] = useState<Set<string>>(() => new Set());
  const confirm = useConfirmDialog();

  const online = !!dashboard?.allow_live_send && (dashboard?.online_live_agents ?? 0) > 0;

  const load = useCallback(
    async (quiet = true) => {
      try {
        const result = await api.harvest({
          group: activeGroup ?? undefined,
          scope,
          limit: 80
        });
        setData(result);
        setSelected((current) => {
          const alive = new Set(result.images.map((item) => item.id));
          return new Set([...current].filter((id) => alive.has(id)));
        });
      } catch (error) {
        if (!quiet) notify(error instanceof Error ? error.message : "拾图载入失败", "error");
      } finally {
        setLoading(false);
      }
    },
    [activeGroup, scope, notify]
  );

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load(true);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    setSelected(new Set());
  }, [activeGroup, scope]);

  const groups = data?.groups ?? [];
  const images = data?.images ?? [];
  const stats = data?.stats;
  const watched = useMemo(() => new Set(groups.map((group) => group.name)), [groups]);

  const openAdd = async () => {
    setAddOpen(true);
    setQuery("");
    try {
      const result = await api.groups();
      setAllGroups(result.items);
    } catch {
      setAllGroups([]);
    }
  };

  const addWatch = async (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setAdding(true);
    try {
      await api.addWatchGroup(clean, 8);
      notify(`开始盯「${clean}」`, "success");
      await load(true);
      await refreshDashboard();
    } catch (error) {
      notify(error instanceof Error ? error.message : "添加失败", "error");
    } finally {
      setAdding(false);
    }
  };

  const toggleWatch = async (group: WatchGroup, enabled: boolean) => {
    if (pendingWatches.has(group.id)) return;
    setPendingWatches((current) => new Set(current).add(group.id));
    setData((current) =>
      current
        ? {
            ...current,
            groups: current.groups.map((item) =>
              item.id === group.id ? { ...item, enabled } : item
            )
          }
        : current
    );
    try {
      const updated = await api.updateWatchGroup(group.id, { enabled });
      setData((current) =>
        current
          ? { ...current, groups: current.groups.map((item) => (item.id === group.id ? updated : item)) }
          : current
      );
      await refreshDashboard();
    } catch (error) {
      setData((current) =>
        current
          ? {
              ...current,
              groups: current.groups.map((item) =>
                item.id === group.id ? { ...item, enabled: group.enabled } : item
              )
            }
          : current
      );
      notify(error instanceof Error ? error.message : "更新失败", "error");
    } finally {
      setPendingWatches((current) => {
        const next = new Set(current);
        next.delete(group.id);
        return next;
      });
    }
  };

  const removeWatch = (group: WatchGroup) => {
    confirm.ask({
      title: `不再盯「${group.name}」？`,
      description: "这个群会停止自动巡图，已经收下来的图片会保留。",
      confirmLabel: "停止盯群",
      tone: "danger",
      action: async () => {
        try {
          await api.deleteWatchGroup(group.id);
          if (activeGroup === group.name) setActiveGroup(null);
          await load(true);
          await refreshDashboard();
          notify("已经不盯这个群了", "info");
        } catch (error) {
          notify(error instanceof Error ? error.message : "删除失败", "error");
        }
      }
    });
  };

  const toggleAuto = async (enabled: boolean) => {
    if (autoBusy) return;
    setAutoBusy(true);
    try {
      await api.setHarvestEnabled(enabled);
      setData((current) => (current ? { ...current, settings: { enabled } } : current));
      notify(enabled ? "自动巡群已打开" : "自动巡群已暂停", "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "切换失败", "error");
    } finally {
      setAutoBusy(false);
    }
  };

  const scanNow = async () => {
    setScanning(true);
    try {
      const result = await api.scanHarvest(activeGroup ? groups.find((g) => g.name === activeGroup)?.id : undefined);
      if (!result.queued) {
        notify("没有可巡的群，先添加一个", "error");
      } else if (!online) {
        notify("已经排队，微信端上线后会去巡", "info");
      } else {
        notify("已经叫微信端去看了", "success");
      }
      window.setTimeout(() => void load(true), 1500);
    } catch (error) {
      notify(error instanceof Error ? error.message : "巡群请求没发出去", "error");
    } finally {
      setScanning(false);
    }
  };

  const forward = async (ids: string[]) => {
    if (!ids.length) return;
    setBusy(true);
    try {
      const draft = await api.harvestToDraft(ids);
      setPreview(null);
      setSelected(new Set());
      await load(true);
      await refreshDashboard();
      onForward(draft.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : "没能放进转发", "error");
    } finally {
      setBusy(false);
    }
  };

  const hide = async (item: HarvestImage) => {
    try {
      await api.hideHarvestImage(item.id);
      setPreview((current) => (current?.id === item.id ? null : current));
      setSelected((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      await load(true);
      notify("已经忽略这张", "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "忽略失败", "error");
    }
  };

  const toggleSelect = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const syncedGroups = allGroups.filter((group) => group.source === "wechat");
  const candidates = syncedGroups.filter(
    (group) => !watched.has(group.name) && (!query.trim() || group.name.includes(query.trim()))
  );

  const title = activeGroup ?? "全部群";
  const lastCapture = stats?.last_capture_at;

  return (
    <>
      <aside className="wf-sidebar shell-sidebar" aria-label="盯群">
        <div className="shell-sidebar-inner">
          {nav}
          <div className="wf-sidebar-head side-head">
              <div className="side-title-row">
                <span className="side-title">盯群</span>
                <span className="status-dot tone-blue" />
                <span className="side-count">{groups.length}</span>
              </div>
            </div>

            <div className="wf-sidebar-nav side-scroll">
              <div className="watch-auto">
                <div className="watch-auto-copy">
                  <strong>自动巡群</strong>
                  <span>{data?.settings.enabled ? "按间隔一轮一轮看" : "已暂停，只手动巡"}</span>
                </div>
                <Toggle
                  checked={!!data?.settings.enabled}
                  disabled={autoBusy}
                  onChange={(next) => void toggleAuto(next)}
                  label="自动巡群"
                />
              </div>

              {groups.length ? (
                <div className="watch-list">
                  <button
                    type="button"
                    className={cn("watch-row", !activeGroup && "is-active")}
                    onClick={() => setActiveGroup(null)}
                  >
                    <span className="watch-avatar"><Images size={15} /></span>
                    <span className="watch-copy">
                      <strong>全部群</strong>
                      <span>{stats?.total ?? 0} 张图 · {stats?.new ?? 0} 张新</span>
                    </span>
                  </button>
                  {groups.map((group) => (
                    <div
                      key={group.id}
                      className={cn(
                        "watch-row",
                        activeGroup === group.name && "is-active",
                        !group.enabled && "is-muted"
                      )}
                    >
                      <button
                        type="button"
                        className="watch-main"
                        onClick={() => setActiveGroup(group.name)}
                        title={group.last_error || group.last_result || group.name}
                      >
                        <span className={cn("watch-dot", group.enabled && "is-on")} />
                        <span className="watch-copy">
                          <strong>{group.name}</strong>
                          <span>
                            {group.last_scan_at ? `${relativeTime(group.last_scan_at)}巡过` : "还没巡过"}
                            {group.new_count > 0 ? ` · ${group.new_count} 新` : ""}
                          </span>
                        </span>
                      </button>
                      <span className="watch-tools">
                        <Toggle
                          checked={group.enabled}
                          disabled={pendingWatches.has(group.id)}
                          onChange={(next) => void toggleWatch(group, next)}
                          label={`${group.enabled ? "暂停" : "恢复"} ${group.name}`}
                        />
                        <IconButton
                          label="不再盯这个群"
                          disabled={pendingWatches.has(group.id)}
                          onClick={() => removeWatch(group)}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {groups.length > 0 && (
                <button type="button" className="watch-add" onClick={() => void openAdd()}>
                  <Plus size={14} /> 添加要盯的群
                </button>
              )}
            </div>

            <div className="wf-sidebar-footer side-foot">
              <div className={cn("harvest-side-status", online ? "is-on" : "is-off")}>
                <span className="status-dot" />
                {online ? "执行端在线" : "执行端离线"}
              </div>
              <Button
                className="wide-button"
                onClick={() => void scanNow()}
                disabled={scanning || !groups.length}
              >
                <RefreshCw size={14} className={scanning ? "spin" : undefined} />
                {scanning ? "正在排队" : "立即巡一遍"}
              </Button>
          </div>
        </div>
      </aside>

      <main className="wf-main shell-main">
        <div className="shell-main-frame">
          <div className="shell-view">
            <div className="view-scroll">
              <header className="wf-content-toolbar">
                <span className="wf-content-toolbar-title">{title}</span>
                <span className="wf-content-toolbar-meta">
                  {stats?.new ?? 0} 张新图 · 共 {stats?.total ?? 0} 张
                </span>
                <div className="wf-content-toolbar-actions">
                  <div className="wf-seg" role="group" aria-label="筛图">
                    <button
                      type="button"
                      className={cn(scope === "all" && "is-active")}
                      aria-pressed={scope === "all"}
                      onClick={() => setScope("all")}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      className={cn(scope === "new" && "is-active")}
                      aria-pressed={scope === "new"}
                      onClick={() => setScope("new")}
                    >
                      只看新
                    </button>
                  </div>
                  <IconButton label="刷新图库" onClick={() => void load(false)}>
                    <RefreshCw size={14} />
                  </IconButton>
                </div>
              </header>

              <div className="view-body harvest-body">
                <section className="harvest-stats" aria-label="拾图概况">
                  <div><strong>{stats?.new ?? 0}</strong><span>新收</span></div>
                  <div><strong>{stats?.total ?? 0}</strong><span>图库</span></div>
                  <div><strong>{stats?.watching ?? 0}</strong><span>盯群</span></div>
                  <div className="is-wide">
                    <strong>{lastCapture ? relativeTime(lastCapture) : "—"}</strong>
                    <span>最近收图</span>
                  </div>
                </section>

                {!data?.settings.enabled && (
                  <div className="harvest-banner">
                    <strong>自动巡群暂停了</strong>
                    <span>图不会自己进来，需要的话手动点「立即巡一遍」。</span>
                  </div>
                )}
                {data?.settings.enabled && !online && (
                  <div className="harvest-banner is-warn">
                    <strong>微信端不在线</strong>
                    <span>巡群请求会排队，执行端上线后继续。</span>
                  </div>
                )}

                {groups.length > 1 && (
                  <div className="harvest-chips" aria-label="按群筛选">
                    <button
                      type="button"
                      className={cn(!activeGroup && "is-active")}
                      aria-pressed={!activeGroup}
                      onClick={() => setActiveGroup(null)}
                    >
                      全部群
                    </button>
                    {groups.map((group) => (
                      <button
                        key={group.id}
                        type="button"
                        className={cn(activeGroup === group.name && "is-active")}
                        aria-pressed={activeGroup === group.name}
                        onClick={() => setActiveGroup(group.name)}
                      >
                        {group.name}
                        {group.new_count > 0 && <em>{group.new_count}</em>}
                      </button>
                    ))}
                  </div>
                )}

                {loading && !data ? (
                  <QuietLoad label="正在翻图…" />
                ) : !groups.length ? (
                  <div className="harvest-empty-layout">
                    <EmptyState
                      icon={<UsersRound size={24} />}
                      title="先挑几个群盯着"
                      description="把常发弔图的群加进来，微信端会按间隔去翻新图。"
                      action={<Button variant="primary" onClick={() => void openAdd()}><Plus size={14} /> 添加群</Button>}
                    />
                  </div>
                ) : images.length ? (
                  <>
                    <div className="harvest-section-head">
                      <span>{title}</span>
                      <span>{images.length} 张{scope === "new" ? "新图" : ""}</span>
                    </div>
                    <div className="shot-grid">
                      {images.map((item) => {
                        const isSelected = selected.has(item.id);
                        return (
                          <article key={item.id} className={cn("shot-card", isSelected && "is-selected")}>
                            <button
                              type="button"
                              className="shot-open"
                              onClick={() => setPreview(item)}
                              title="点开看大图"
                            >
                              <img
                                src={item.asset.url}
                                alt=""
                                loading="lazy"
                                draggable={false}
                              />
                            </button>
                            <div className="shot-top">
                              <button
                                type="button"
                                className={cn("shot-check", isSelected && "is-on")}
                                aria-label={isSelected ? "取消选中" : "选中这张图"}
                                onClick={() => toggleSelect(item.id)}
                              >
                                {isSelected && <Check size={12} strokeWidth={3} />}
                              </button>
                              {item.seen_count > 1 && (
                                <span className="shot-repeat" title={item.groups.join("、")}>
                                  同图 ×{item.seen_count}
                                </span>
                              )}
                            </div>
                            <div className="shot-meta">
                              <strong title={item.groups.join("、")}>{item.group_name}</strong>
                              <span>
                                {relativeTime(item.captured_at)}
                                {item.sender ? ` · ${item.sender}` : ""}
                                {item.seen_count > 1 ? ` · ${item.groups.slice(0, 2).join("、")}都见过` : ""}
                              </span>
                            </div>
                            <div className="shot-actions">
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={busy}
                                onClick={() => void forward([item.id])}
                              >
                                <Send size={12} /> 拿去转发
                              </Button>
                              <IconButton label="忽略这张" onClick={() => void hide(item)}>
                                <EyeOff size={13} />
                              </IconButton>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="harvest-empty-layout">
                    <EmptyState
                      icon={<ImageIcon size={24} />}
                      title={scope === "new" ? "没有新图" : "还没收到图"}
                      description={
                        scope === "new"
                          ? "新收的图都处理过了。切回「全部」看看图库。"
                          : "让微信端现在去巡一轮，或者再等一会儿。"
                      }
                      action={<Button onClick={() => void scanNow()}><RefreshCw size={14} /> 现在巡一遍</Button>}
                    />
                  </div>
                )}
              </div>
            </div>

            {selected.size > 0 && (
              <div className="harvest-selectbar" role="status">
                <span><Check size={14} /> 已选 {selected.size} 张</span>
                <div>
                  <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>清空</Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void forward([...selected])}
                  >
                    <Send size={13} /> {busy ? "放进去…" : "去转发"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <Modal
        open={!!preview}
        title={preview?.group_name ?? "弔图"}
        description={
          preview
            ? [preview.sender || "群友", formatTime(preview.captured_at), formatBytes(preview.asset.size)]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        onClose={() => setPreview(null)}
        width={880}
        footer={
          preview ? (
            <>
              <Button variant="ghost" onClick={() => void hide(preview)}>
                <EyeOff size={14} /> 忽略
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void forward([preview.id])}>
                <Send size={14} /> {busy ? "放进去…" : "拿去转发"}
              </Button>
            </>
          ) : null
        }
      >
        {preview && (
          <>
            <div className="shot-preview">
              <AssetImage asset={preview.asset} alt={preview.asset.original_name} />
            </div>
            <div className="shot-preview-meta">
              <span>{preview.asset.original_name}</span>
              <span>{preview.asset.width} × {preview.asset.height}</span>
              {preview.seen_count > 1 ? (
                <span className="is-warn">
                  同图出现 {preview.seen_count} 次：{preview.groups.join("、")}
                </span>
              ) : (
                <span>第一次见到这张图</span>
              )}
              {preview.forwarded_at && <span>已经拿去转发过</span>}
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={addOpen}
        title="盯哪些群"
        description="从微信同步到的群列表里选一个。"
        onClose={() => setAddOpen(false)}
        width={560}
      >
        <label className="harvest-search">
          <Search size={14} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="找群名"
            autoFocus
          />
        </label>
        <div className="harvest-pick-list">
          {candidates.length ? (
            candidates.map((group) => (
              <button
                key={group.id}
                type="button"
                className="harvest-pick-row"
                disabled={adding}
                onClick={() => void addWatch(group.name)}
              >
                <span>{group.name}</span>
                <span><Plus size={13} /> 盯</span>
              </button>
            ))
          ) : (
            <p className="harvest-pick-empty">
              {!syncedGroups.length
                ? "还没有同步到群，请先在「群」页从微信同步。"
                : query
                  ? "没有找到这个群。"
                  : "同步到的群都已经在盯了。"}
            </p>
          )}
        </div>
      </Modal>

      {confirm.dialog}
    </>
  );
}
