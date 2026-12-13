import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  CirclePause,
  Clock3,
  Copy,
  FileText,
  History,
  Image as ImageIcon,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  XCircle
} from "lucide-react";
import { api } from "../api";
import { AssetImage } from "../components/AssetImage";
import type { Asset } from "../types";
import type { Batch, BatchStatus, Dashboard, DraftItem, EventRecord, JobStatus } from "../types";
import {
  batchStatusLabel,
  cn,
  formatBytes,
  formatClock,
  formatTime,
  itemSummary,
  jobStatusLabel,
  relativeTime
} from "../utils";
import { Badge, Button, EmptyState, IconButton, Modal, useConfirmDialog } from "../components/UI";
import { QuietLoad } from "../lib/quiet-load";

type Notify = (message: string, kind?: "success" | "error" | "info") => void;
type Tone = "neutral" | "green" | "amber" | "red" | "blue";

const STATUS_TONE: Record<BatchStatus, Tone> = {
  ready: "amber",
  scheduled: "blue",
  queued: "blue",
  running: "green",
  paused: "amber",
  done: "green",
  partial: "red",
  cancelled: "neutral"
};

const JOB_TONE: Record<JobStatus, Tone> = {
  draft: "neutral",
  scheduled: "blue",
  queued: "blue",
  sending: "green",
  sent: "green",
  failed: "red",
  paused: "amber",
  cancelled: "neutral"
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

function formatRange(pair: [number, number] | undefined): string {
  if (!pair) return "—";
  const value = (ms: number) => {
    const seconds = ms / 1000;
    return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
  };
  return `${value(pair[0])}–${value(pair[1])} 秒`;
}

function modeLabel(items: DraftItem[]): string {
  if (items.length <= 1) return "单条发送";
  const merged = items.filter((item) => item.mode !== "single").length;
  const singles = items.length - merged;
  if (singles === 0) return "合并转发";
  if (merged === 0) return "逐条单发";
  return `混合 · ${merged} 条合并 / ${singles} 条单发`;
}

export function RecordsPage({
  dashboard,
  notify,
  refreshDashboard
}: {
  dashboard: Dashboard | null;
  notify: Notify;
  refreshDashboard: () => Promise<void>;
}) {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchEvents, setBatchEvents] = useState<EventRecord[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ asset: Asset; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedJob, setExpandedJob] = useState<string | null>(null);
  const [rebuildTarget, setRebuildTarget] = useState<Batch | null>(null);
  const [rebuildMode, setRebuildMode] = useState<"keep" | "merge" | "single">("keep");
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [query, setQuery] = useState("");
  const confirm = useConfirmDialog();

  const load = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const result = await api.batches(true);
      setBatches(result.items);
      setSelectedId((current) => {
        if (current && result.items.some((batch) => batch.id === current)) return current;
        return result.items[0]?.id ?? null;
      });
    } catch (error) {
      if (showLoading) {
        notify(error instanceof Error ? error.message : "记录载入失败", "error");
      }
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load(false);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  const selectedBatch = batches.find((batch) => batch.id === selectedId) ?? batches[0] ?? null;
  const jobs = selectedBatch?.jobs ?? [];
  const content = selectedBatch?.content ?? [];
  const selectedBatchId = selectedBatch?.id ?? null;
  const selectedLive = !!selectedBatch && ["scheduled", "queued", "running", "paused"].includes(selectedBatch.status);

  useEffect(() => {
    if (!selectedBatchId) {
      setBatchEvents([]);
      return;
    }
    let stopped = false;
    setBatchEvents([]);
    setEventsLoading(true);
    const loadEvents = async () => {
      try {
        const result = await api.batchEvents(selectedBatchId, 240);
        if (!stopped) setBatchEvents(result.items);
      } catch {
        if (!stopped) setBatchEvents([]);
      } finally {
        if (!stopped) setEventsLoading(false);
      }
    };
    void loadEvents();
    if (!selectedLive) return () => { stopped = true; };
    const timer = window.setInterval(() => void loadEvents(), 2500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [selectedBatchId, selectedLive]);

  const eventsByJob = useMemo(() => {
    const map = new Map<string, EventRecord[]>();
    for (const event of batchEvents) {
      if (!event.job_id) continue;
      const list = map.get(event.job_id) ?? [];
      list.push(event);
      map.set(event.job_id, list);
    }
    return map;
  }, [batchEvents]);

  const imageCount = content.filter((item) => item.type === "image").length;
  const textCount = content.filter((item) => item.type === "text").length;
  const imageBytes = content.reduce(
    (total, item) => total + (item.type === "image" ? item.asset?.size || 0 : 0),
    0
  );
  const startedAt = selectedBatch?.started_at ? Date.parse(selectedBatch.started_at) : NaN;
  const endedAt = selectedBatch?.completed_at
    ? Date.parse(selectedBatch.completed_at)
    : selectedLive
      ? Date.now()
      : NaN;
  const duration = Number.isFinite(startedAt) && Number.isFinite(endedAt) ? endedAt - startedAt : NaN;
  const timelineEvents = [...batchEvents].reverse();
  const visibleBatches = batches.filter((batch) => {
    const needle = query.trim().toLocaleLowerCase("zh-CN");
    if (!needle) return true;
    return `${batch.title} ${batch.group_names.join(" ")}`.toLocaleLowerCase("zh-CN").includes(needle);
  });

  const selectBatch = (id: string) => {
    setSelectedId(id);
    setExpandedJob(null);
  };

  const action = async (
    kind: "start" | "pause" | "resume" | "retry" | "cancel",
    batch: Batch
  ) => {
    setActionBusy(true);
    try {
      if (kind === "start") await api.startBatch(batch.id, null);
      if (kind === "pause") await api.pauseBatch(batch.id);
      if (kind === "resume") await api.resumeBatch(batch.id);
      if (kind === "retry") await api.retryBatch(batch.id);
      if (kind === "cancel") await api.cancelBatch(batch.id);
      await Promise.all([load(false), refreshDashboard()]);
      notify(
        { start: "已经开始发了", pause: "先停一下", resume: "继续发", retry: "失败的群已重新排队", cancel: "这一趟已取消" }[kind],
        "success"
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "操作失败", "error");
    } finally {
      setActionBusy(false);
    }
  };

  const requestAction = (kind: "start" | "pause" | "resume" | "retry" | "cancel", batch: Batch) => {
    if (kind === "start") {
      confirm.ask({
        title: "现在开始发送？",
        description: `任务会进入微信执行端，目标为 ${batch.group_names.slice(0, 4).join("、")}${
          batch.group_names.length > 4 ? ` 等 ${batch.group_names.length} 个群` : ""
        }。`,
        confirmLabel: "开始发送",
        tone: "danger",
        action: () => action("start", batch)
      });
      return;
    }
    if (kind === "cancel") {
      confirm.ask({
        title: "取消这一趟？",
        description: "还没发送的群会取消。正在发送的那一组可能仍会完成，已经发出的内容无法撤回。",
        confirmLabel: "取消这一趟",
        tone: "danger",
        action: () => action("cancel", batch)
      });
      return;
    }
    void action(kind, batch);
  };

  const submitRebuild = async () => {
    if (!rebuildTarget) return;
    setRebuildBusy(true);
    try {
      const copy = await api.rebuildBatch(rebuildTarget.id, rebuildMode);
      await Promise.all([load(false), refreshDashboard()]);
      setSelectedId(copy.id);
      setRebuildTarget(null);
      notify("已重建，确认后再开始发", "success");
    } catch (error) {
      notify(error instanceof Error ? error.message : "重建失败", "error");
    } finally {
      setRebuildBusy(false);
    }
  };

  return (
    <>
      <aside className="shell-sidebar" aria-label="发送记录">
        <div className="shell-sidebar-inner">
          <div className="side-nav">
            <div className="side-head">
          <div className="side-title-row">
            <span className="side-title">记录</span>
            <span className="side-count">{visibleBatches.length}</span>
          </div>
          <button type="button" className="side-link icon-only" onClick={() => void load(true)} title="刷新记录">
            <RefreshCw size={14} />
          </button>
        </div>

        <label className="history-search">
          <Search size={13} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题或群名"
            aria-label="搜索发送记录"
          />
        </label>

        <div className={cn("side-scroll history-list", !loading && !batches.length && "is-empty")}>
          {loading && !batches.length ? (
            <QuietLoad label="正在翻记录…" compact />
          ) : visibleBatches.length ? (
            visibleBatches.map((batch) => (
              <button
                type="button"
                key={batch.id}
                className={cn("history-row", selectedBatch?.id === batch.id && "is-active")}
                onClick={() => selectBatch(batch.id)}
              >
                <span className={cn("status-dot", `tone-${STATUS_TONE[batch.status]}`)} />
                <span className="history-copy">
                  <strong>{batch.title}</strong>
                  <small>
                    {formatTime(batch.created_at)}
                    {batch.content?.length ? ` · ${itemSummary(batch.content)}` : ` · ${batch.total} 个群`}
                  </small>
                </span>
                <span className="history-count">{batch.sent}/{batch.total}</span>
              </button>
            ))
          ) : (
            <div className="side-empty">
              <p>{batches.length ? "没有匹配的记录。" : "还没有发送记录。"}</p>
            </div>
          )}
        </div>

        <div className="side-foot">
          {!!dashboard?.pending_batches && (
            <p className="side-hint">{dashboard.pending_batches} 趟还在队列里</p>
          )}
            </div>
          </div>
        </div>
      </aside>

      <main className="shell-main">
        <div className="shell-main-frame">
          <div className="shell-view">
            <div className="view-scroll">
          {loading && !selectedBatch ? (
            <QuietLoad label="正在载入记录…" />
          ) : !selectedBatch ? (
            <div className="record-empty-layout">
              <EmptyState
                icon={<History size={24} />}
                title="还没发过东西"
                description="从转发页发出后，这里会留下每个群的结果。"
              />
            </div>
          ) : (
            <>
              <header className="view-head record-head">
                <div>
                  <div className="record-kicker">
                    <span>{formatTime(selectedBatch.created_at)}</span>
                    {selectedBatch.execution_mode === "simulated" && <span className="quiet-tag">演练</span>}
                  </div>
                  <h1>{selectedBatch.title}</h1>
                  <p className="record-target-line">
                    <span>{selectedBatch.total} 个群</span>
                    <span>
                      {selectedBatch.group_names.slice(0, 3).join("、") || "还没有目标群"}
                      {selectedBatch.group_names.length > 3 ? ` 等 ${selectedBatch.group_names.length} 个` : ""}
                    </span>
                  </p>
                </div>
                <div className="view-actions record-actions">
                  <Badge tone={STATUS_TONE[selectedBatch.status]} dot>{batchStatusLabel(selectedBatch.status)}</Badge>
                  {selectedBatch.status === "ready" && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => requestAction("start", selectedBatch)}
                      disabled={actionBusy}
                    >
                      <Play size={13} fill="currentColor" /> {actionBusy ? "处理中" : "开始"}
                    </Button>
                  )}
                  {["scheduled", "queued", "running"].includes(selectedBatch.status) && (
                    <Button
                      size="sm"
                      onClick={() => requestAction("pause", selectedBatch)}
                      disabled={actionBusy}
                    >
                      <CirclePause size={13} /> 暂停
                    </Button>
                  )}
                  {selectedBatch.status === "paused" && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => requestAction("resume", selectedBatch)}
                      disabled={actionBusy}
                    >
                      <Play size={13} /> 继续
                    </Button>
                  )}
                  {(selectedBatch.counts.failed || 0) > 0 && (
                    <Button
                      size="sm"
                      onClick={() => requestAction("retry", selectedBatch)}
                      disabled={actionBusy}
                    >
                      <RotateCcw size={13} /> 重发失败
                    </Button>
                  )}
                  {["partial", "cancelled"].includes(selectedBatch.status) &&
                    selectedBatch.total > selectedBatch.sent && (
                      <Button
                        size="sm"
                        onClick={() => {
                          setRebuildMode("keep");
                          setRebuildTarget(selectedBatch);
                        }}
                      >
                        <Copy size={13} /> 重建
                      </Button>
                    )}
                  {!["done", "partial", "cancelled"].includes(selectedBatch.status) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => requestAction("cancel", selectedBatch)}
                      disabled={actionBusy}
                    >
                      <XCircle size={13} /> 取消
                    </Button>
                  )}
                </div>
              </header>

              <div className="view-body record-body">
                <div className="record-overview">
                  <div className="record-stat">
                    <span className="record-stat-label"><FileText size={12} />内容</span>
                    <strong>{content.length}<em>条</em></strong>
                    <small>{itemSummary(content) || "发送快照未留存"}</small>
                  </div>
                  <div className="record-stat">
                    <span className="record-stat-label"><Users size={12} />送达</span>
                    <strong>{selectedBatch.sent}<em>/ {selectedBatch.total} 群</em></strong>
                    <small>{batchStatusLabel(selectedBatch.status)} · {Math.round(selectedBatch.progress)}%</small>
                  </div>
                  <div className="record-stat">
                    <span className="record-stat-label"><Clock3 size={12} />用时</span>
                    <strong>{formatDuration(duration)}</strong>
                    <small>
                      {selectedBatch.started_at ? `${formatClock(selectedBatch.started_at)} 开始` : "还没开始"}
                    </small>
                  </div>
                  <div className="record-stat">
                    <span className="record-stat-label"><ImageIcon size={12} />方式</span>
                    <strong>{modeLabel(content)}</strong>
                    <small>{selectedBatch.execution_mode === "live" ? "真实微信执行" : "模拟演练"}</small>
                  </div>
                </div>

                <div className="record-progress">
                  <div className="record-progress-bar">
                    <span style={{ width: `${Math.max(0, Math.min(100, selectedBatch.progress))}%` }} />
                  </div>
                  <span>{Math.round(selectedBatch.progress)}%</span>
                  {selectedBatch.next_send_at && <span>下一组 {relativeTime(selectedBatch.next_send_at)}</span>}
                </div>

                <div className="record-layout">
                  <div className="record-column">
                    <section className="record-section">
                      <div className="record-section-head">
                        <h2>这一趟发了什么</h2>
                        <span>
                          {content.length} 条
                          {imageBytes ? ` · ${formatBytes(imageBytes)}` : ""}
                        </span>
                      </div>
                      {content.length ? (
                        <div className="record-preview">
                          {content.map((item, index) => {
                            const label = String(index + 1).padStart(2, "0");
                            if (item.type === "image" && item.asset) {
                              return (
                                <figure className="record-shot" key={`image-${item.asset.id}-${index}`}>
                                  <button
                                    type="button"
                                    className="record-shot-open"
                                    title="点击查看完整图片"
                                    onClick={() =>
                                      setPreviewImage({
                                        asset: item.asset!,
                                        name: item.asset!.original_name || "发送图片"
                                      })
                                    }
                                  >
                                    <img
                                      src={item.asset.url}
                                      alt={item.asset.original_name || "发送图片"}
                                      loading="lazy"
                                    />
                                  </button>
                                  <figcaption>
                                    <span>图 {label}</span>
                                    <span>{formatBytes(item.asset.size)}</span>
                                  </figcaption>
                                </figure>
                              );
                            }
                            return (
                              <div className="record-quote" key={`text-${index}`} title={item.text}>
                                <span className="record-quote-index">文字 {label}</span>
                                <p>{item.text || "（空文字）"}</p>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="record-empty-line">这一趟没有留下内容快照，只保留了发送结果。</p>
                      )}
                    </section>

                    <section className="record-section record-delivery">
                      <div className="record-section-head">
                        <h2>送达明细</h2>
                        <span>{selectedBatch.sent} / {selectedBatch.total} 个群</span>
                      </div>
                      <div className="job-list">
                        {jobs.map((job) => {
                          const open = expandedJob === job.id;
                          const jobEvents = eventsByJob.get(job.id) ?? [];
                          const jobStarted = job.started_at ? Date.parse(job.started_at) : NaN;
                          const jobEnded = job.finished_at ? Date.parse(job.finished_at) : NaN;
                          const jobDuration =
                            Number.isFinite(jobStarted) && Number.isFinite(jobEnded) ? jobEnded - jobStarted : NaN;
                          return (
                            <article key={job.id} className="job-row">
                              <div className="job-summary">
                                <span className={cn("job-avatar", `tone-${JOB_TONE[job.status]}`)}>
                                  {job.group_name.trim().slice(0, 1) || "群"}
                                </span>
                                <div className="job-copy">
                                  <strong>{job.group_name}</strong>
                                  <span>
                                    {job.finished_at
                                      ? `${formatClock(job.finished_at)} 送达 · ${relativeTime(job.finished_at)}`
                                      : job.started_at
                                        ? "正在发送"
                                        : "等待中"}
                                    {Number.isFinite(jobDuration) ? ` · 用时 ${formatDuration(jobDuration)}` : ""}
                                    {job.attempts > 1 ? ` · 第 ${job.attempts} 次` : ""}
                                  </span>
                                  {job.error && <small className="job-error">{job.error}</small>}
                                </div>
                                <span className={cn("job-status", `tone-${JOB_TONE[job.status]}`)}>
                                  {jobStatusLabel(job.status)}
                                </span>
                                <IconButton
                                  label={open ? "收起过程" : "查看这一组的过程"}
                                  onClick={() => setExpandedJob(open ? null : job.id)}
                                >
                                  {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                </IconButton>
                              </div>
                              {open && (
                                <div className="job-detail">
                                  {jobEvents.length ? (
                                    [...jobEvents].slice(0, 24).reverse().map((event) => (
                                      <div
                                        key={event.id}
                                        className={cn("job-event", event.level === "error" && "is-error")}
                                      >
                                        <time>{formatClock(event.created_at)}</time>
                                        <span>{event.message}</span>
                                      </div>
                                    ))
                                  ) : (
                                    <span className="job-event is-empty">还没有更细的过程记录。</span>
                                  )}
                                </div>
                              )}
                            </article>
                          );
                        })}
                        {!jobs.length && <p className="record-empty-line">这一趟还没有生成群任务。</p>}
                      </div>
                    </section>
                  </div>

                  <aside className="record-aside">
                    <section className="record-section">
                      <div className="record-section-head">
                        <h2>过程</h2>
                        <span>{eventsLoading ? "刷新中…" : `${batchEvents.length} 条`}</span>
                      </div>
                      {timelineEvents.length ? (
                        <ol className="record-timeline">
                          {timelineEvents.map((event) => (
                            <li
                              key={event.id}
                              className={cn("record-event", event.level === "error" && "is-error")}
                            >
                              <span className="record-event-dot" />
                              <time>{formatClock(event.created_at)}</time>
                              <p>{event.message}</p>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="record-empty-line">还没有过程记录。</p>
                      )}
                    </section>

                    <section className="record-section">
                      <div className="record-section-head"><h2>发送设置</h2></div>
                      <dl className="record-facts">
                        <div><dt>执行方式</dt><dd>{selectedBatch.execution_mode === "live" ? "真实微信执行" : "模拟演练"}</dd></div>
                        <div><dt>群与群</dt><dd>{formatRange(selectedBatch.settings.group_gap_ms)}</dd></div>
                        <div>
                          <dt>条与条</dt>
                          <dd>{formatRange(selectedBatch.settings.item_delay_ms ?? selectedBatch.settings.text_delay_ms)}</dd>
                        </div>
                        <div><dt>发起</dt><dd>{formatTime(selectedBatch.created_at)}</dd></div>
                        <div><dt>结束</dt><dd>{formatTime(selectedBatch.completed_at)}</dd></div>
                      </dl>
                      <p className="record-receipt-id" title={selectedBatch.id}>
                        回执 · {selectedBatch.id.replace(/^batch_/, "")}
                      </p>
                    </section>
                  </aside>
                </div>
              </div>
            </>
          )}
            </div>
          </div>
        </div>
      </main>

      <Modal
        open={!!previewImage}
        title="图片预览"
        description={previewImage?.name}
        width={980}
        onClose={() => setPreviewImage(null)}
      >
        {previewImage && (
          <div className="record-image-preview">
            <AssetImage asset={previewImage.asset} alt={previewImage.name} />
          </div>
        )}
      </Modal>

      <Modal
        open={!!rebuildTarget}
        title="重建这一趟"
        description={
          rebuildTarget
            ? `按原内容重建 ${rebuildTarget.total - rebuildTarget.sent} 个未发送群，生成的新记录不会自动发送。`
            : undefined
        }
        width={520}
        onClose={() => {
          if (!rebuildBusy) setRebuildTarget(null);
        }}
        footer={
          <>
            <Button onClick={() => setRebuildTarget(null)} disabled={rebuildBusy}>取消</Button>
            <Button variant="primary" onClick={() => void submitRebuild()} disabled={rebuildBusy}>
              {rebuildBusy ? "正在重建" : "重建"}
            </Button>
          </>
        }
      >
        <div className="rebuild-modes" role="radiogroup" aria-label="重建发送方式">
          {([
            {
              value: "keep",
              title: "保持原设置",
              hint: `当前：${modeLabel(rebuildTarget?.content ?? [])}`,
            },
            {
              value: "merge",
              title: "全部合并转发",
              hint: "所有内容合成一张聊天记录卡片；只有一条时与单发相同",
            },
            {
              value: "single",
              title: "全部逐条单发",
              hint: "每条内容单独发送，不再合并成卡片",
            },
          ] as const).map((option) => (
            <button
              type="button"
              role="radio"
              aria-checked={rebuildMode === option.value}
              key={option.value}
              className={cn("rebuild-mode", rebuildMode === option.value && "is-active")}
              onClick={() => setRebuildMode(option.value)}
            >
              <span className="rebuild-mode-mark" aria-hidden="true" />
              <span className="rebuild-mode-copy">
                <strong>{option.title}</strong>
                <small>{option.hint}</small>
              </span>
            </button>
          ))}
        </div>
      </Modal>

      {confirm.dialog}
    </>
  );
}
