import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Clipboard,
  GripVertical,
  ImagePlus,
  ListChecks,
  MessageSquareText,
  Radio,
  Send,
  ShieldCheck,
  Trash2,
  Type,
  UploadCloud
} from "lucide-react";
import { api, groupsWithAvatars } from "../api";
import { AssetImage } from "../components/AssetImage";
import { pane } from "../lib/pane";
import type {
  Batch,
  BatchStatus,
  Dashboard,
  DraftItem,
  EventRecord,
  QuickSendPayload,
  TargetGroup
} from "../types";
import {
  batchStatusLabel,
  cn,
  formatBytes,
  formatClock,
  formatTime,
  itemSummary,
  jobStatusLabel,
  truncate
} from "../utils";
import { Button, GroupAvatar, IconButton, Modal, Spinner } from "../components/UI";

type Notify = (message: string, kind?: "success" | "error" | "info") => void;

const TRAY_KEY = "groupferry.tray.v2";
const GROUPS_KEY = "groupferry.groups.v2";
const DISMISSED_KEY = "groupferry.dismissedRuns.v1";

function newItemId(): string {
  return `item_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function parseTray(raw: string | null): DraftItem[] {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is DraftItem => {
      if (!item || typeof item !== "object") return false;
      const value = item as DraftItem;
      if (value.type === "text") return typeof value.text === "string" && !!value.text.trim();
      if (value.type === "image") return !!value.asset?.id;
      return false;
    }).map((item) => ({ ...item, mode: itemMode(item) }));
  } catch {
    return [];
  }
}

function parseGroups(raw: string | null): string[] {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseDismissedRuns(raw: string | null): Set<string> {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(
      Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
    );
  } catch {
    return new Set();
  }
}

function trayTitle(items: DraftItem[]): string {
  const firstText = items.find((item) => item.type === "text" && item.text?.trim())?.text || "";
  if (firstText) return truncate(firstText.replace(/\s+/g, " ").trim(), 30);
  const imageCount = items.filter((item) => item.type === "image").length;
  return imageCount ? `${imageCount} 张图片` : "随手转发";
}

function itemMode(item: DraftItem): "merge" | "single" {
  return item.mode === "single" ? "single" : "merge";
}

/** Group consecutive items the same way the runner will. */
function traySegments(items: DraftItem[]): Array<{ mode: "merge" | "single"; items: DraftItem[] }> {
  const segments: Array<{ mode: "merge" | "single"; items: DraftItem[] }> = [];
  for (const item of items) {
    const mode = itemMode(item);
    const last = segments[segments.length - 1];
    if (last && last.mode === mode) last.items.push(item);
    else segments.push({ mode, items: [item] });
  }
  return segments;
}

function planSummary(items: DraftItem[]): string {
  const segments = traySegments(items);
  const cards = segments.filter((segment) => segment.mode === "merge" && segment.items.length > 1);
  const singles = segments
    .filter((segment) => segment.mode === "single" || segment.items.length === 1)
    .reduce((sum, segment) => sum + segment.items.length, 0);
  const parts: string[] = [];
  if (cards.length) parts.push(`${cards.map((segment) => segment.items.length).join("、")} 条合并`);
  if (singles) parts.push(`${singles} 条单发`);
  return parts.length ? parts.join(" + ") : "逐条发";
}

function segmentLabel(segment: { mode: "merge" | "single"; items: DraftItem[] }): string {
  const count = segment.items.length;
  if (segment.mode === "single") return `逐条发 ${count} 条`;
  if (count === 1) return "单独 1 条";
  return `合成 1 条 · ${count} 项`;
}

/** Merge adjacent runs that will all be sent one-by-one anyway. */
function displaySegments(items: DraftItem[]): Array<{ mode: "merge" | "single"; items: DraftItem[] }> {
  const runs: Array<{ mode: "merge" | "single"; items: DraftItem[] }> = [];
  for (const segment of traySegments(items)) {
    const effective = segment.mode === "single" || segment.items.length === 1 ? "single" : "merge";
    const last = runs[runs.length - 1];
    if (last && last.mode === effective) last.items.push(...segment.items);
    else runs.push({ mode: effective, items: [...segment.items] });
  }
  return runs;
}

type RunTone = "run" | "wait" | "done" | "warn" | "muted";

interface RunStageView {
  label: string;
  state: "done" | "active" | "todo";
}

interface RunView {
  tone: RunTone;
  live: boolean;
  headline: string;
  stages: RunStageView[];
  percent: number;
  elapsed: string;
  latest: string | null;
  latestAt: string;
  meta: string;
}

const LIVE_STATUSES: BatchStatus[] = ["queued", "scheduled", "running", "paused"];

function stagedCount(messages: string[]): { staged: number; total: number } | null {
  for (const message of messages) {
    const match = message.match(/^\[(\d+)\/(\d+)\]/);
    if (match) {
      const total = Number(match[2]);
      if (total > 0) return { staged: Number(match[1]), total };
    }
  }
  return null;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function deriveRun(batch: Batch, events: EventRecord[], now: number): RunView {
  const terminal = ["done", "partial", "cancelled"].includes(batch.status);
  const live = !terminal;
  const messages = events.map((event) => event.message);
  const merged = messages.some((message) => /暂存|组装|合并转发/.test(message));
  const labels = merged ? ["准备", "暂存", "合并转发", "核对"] : ["准备", "发送", "核对"];
  const allDone = batch.status === "done" || batch.status === "partial";

  let completed = 0;
  if (merged) {
    if (allDone) completed = 4;
    else if (messages.some((message) => /聊天记录卡片|合并结果核对/.test(message))) completed = 3;
    else if (messages.some((message) => /已把聊天记录合并转发/.test(message))) completed = 3;
    else if (messages.some((message) => /开始多选并合并转发/.test(message))) completed = 2;
    else if (messages.some((message) => /已放进暂存会话|组装开始/.test(message))) completed = 1;
  } else {
    if (allDone) completed = 3;
    else if (messages.some((message) => /已确认新消息|已输入并发出|图片已发出/.test(message))) completed = 2;
    else if (messages.some((message) => /已打开|内容备好/.test(message))) completed = 1;
  }

  const staged = merged ? stagedCount(messages) : null;
  const stages: RunStageView[] = labels.map((label, index) => {
    const state = index < completed ? "done" : index === completed && live ? "active" : "todo";
    if (merged && index === 1 && state === "active" && staged) {
      return { label: `暂存 ${staged.staged}/${staged.total}`, state };
    }
    return { label, state };
  });

  let stagePercent = 0;
  if (merged) {
    if (batch.status === "done" || completed >= 4) stagePercent = 100;
    else if (completed === 3) stagePercent = 88;
    else if (completed === 2) stagePercent = 66;
    else if (completed === 1) {
      const fraction = staged ? Math.min(1, staged.staged / staged.total) : 0.18;
      stagePercent = 14 + 46 * fraction;
    } else stagePercent = 8;
  } else {
    stagePercent = batch.status === "done" ? 100 : Math.min(96, (completed / 3) * 100);
  }

  const total = Math.max(1, batch.total || 1);
  const sent = batch.sent || 0;
  let percent = stagePercent;
  if (total > 1) {
    const current = live ? stagePercent / 100 : batch.status === "done" ? 1 : 0;
    percent = ((sent + current) / total) * 100;
  }
  if (batch.status === "partial" || batch.status === "cancelled") percent = batch.progress || percent;

  const currentJob =
    batch.jobs?.find((job) => job.status === "sending") ||
    batch.jobs?.find((job) => job.status === "queued" || job.status === "scheduled");
  const groupName = currentJob?.group_name || batch.group_names[0] || "微信群";
  let headline: string;
  switch (batch.status) {
    case "running":
      headline = total > 1 ? `正在发往 ${groupName}（${Math.min(sent + 1, total)}/${total}）` : `正在发往 ${groupName}`;
      break;
    case "queued":
      headline = "排队中，等微信端领取";
      break;
    case "scheduled":
      headline = "已排期，稍后开始";
      break;
    case "paused":
      headline = "已暂停";
      break;
    case "partial":
      headline = "部分群没有送达";
      break;
    case "cancelled":
      headline = "这一趟已取消";
      break;
    default:
      headline = total > 1 ? `已送达 ${total} 个群` : `已送达 ${groupName}`;
  }

  const startedAt = Date.parse(batch.started_at || batch.created_at);
  const endedAt = terminal ? Date.parse(batch.completed_at || "") || now : now;
  const elapsed = formatElapsed(Number.isFinite(startedAt) ? endedAt - startedAt : 0);

  const metaParts = [`${Math.round(percent)}%`, `${sent}/${total} 个群`];
  if (live && batch.next_send_at) {
    const wait = Math.round((Date.parse(batch.next_send_at) - now) / 1000);
    if (wait > 0 && wait < 3600) metaParts.push(`下一组约 ${wait} 秒后`);
  }
  if (batch.execution_mode === "simulated") metaParts.push("演练");

  const tone: RunTone =
    batch.status === "done"
      ? "done"
      : batch.status === "partial" || batch.status === "paused"
        ? "warn"
        : batch.status === "cancelled"
          ? "muted"
          : batch.status === "running"
            ? "run"
            : "wait";

  const latest = events[0];
  return {
    tone,
    live,
    headline,
    stages,
    percent: Math.max(0, Math.min(100, percent)),
    elapsed,
    latest: latest?.message || null,
    latestAt: latest ? formatClock(latest.created_at) : "",
    meta: metaParts.join(" · ")
  };
}

function RunCard({
  batch,
  events,
  now,
  busy,
  onCancel,
  onDismiss,
  onOpenRecords
}: {
  batch: Batch;
  events: EventRecord[];
  now: number;
  busy: boolean;
  onCancel: () => void;
  onDismiss: () => void;
  onOpenRecords: () => void;
}) {
  const view = deriveRun(batch, events, now);
  const jobs = batch.jobs ?? [];
  return (
    <section className={cn("run-card", !view.live && "is-compact", `is-${view.tone}`)} aria-live="polite">
      <div className="run-top">
        <div className="run-title">
          <span className="run-indicator" />
          <strong>{view.headline}</strong>
          <span className="run-elapsed">{view.elapsed}</span>
        </div>
        <div className="run-actions">
          {view.live && (
            <button type="button" className="run-link" onClick={onCancel} disabled={busy}>
              {busy ? "取消中…" : "取消"}
            </button>
          )}
          <button type="button" className="run-link" onClick={onOpenRecords}>记录</button>
          {!view.live && <button type="button" className="run-link" onClick={onDismiss}>收起</button>}
        </div>
      </div>
      {view.live ? (
        <>
          <div className="run-steps">
            {view.stages.map((stage, index) => (
              <span
                key={`${stage.label}-${index}`}
                className={cn("run-step", stage.state === "done" && "is-done", stage.state === "active" && "is-active")}
              >
                <i>{stage.state === "done" ? <Check size={9} strokeWidth={3} /> : index + 1}</i>
                {stage.label}
              </span>
            ))}
          </div>
          <div className="run-bar"><span style={{ width: `${Math.round(view.percent)}%` }} /></div>
          <div className="run-meta">
            <span>{view.meta}</span>
            {view.latest && (
              <span className="run-latest" title={view.latest}>
                {view.latestAt} · {truncate(view.latest, 48)}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="run-compact-line">
          <span>{view.meta}</span>
          {view.latest && (
            <span className="run-latest" title={view.latest}>
              {view.latestAt} · {truncate(view.latest, 56)}
            </span>
          )}
        </div>
      )}
      {jobs.length > 1 && (
        <div className="run-groups">
          {jobs.map((job) => (
            <span key={job.id} className={cn("run-group", `is-${job.status}`)} title={jobStatusLabel(job.status)}>
              {job.group_name}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

export function SendPage({
  dashboard,
  notify,
  onOpenGroups,
  onOpenRecords,
  initialDraftId,
  onDraftConsumed
}: {
  dashboard: Dashboard | null;
  notify: Notify;
  onOpenGroups: () => void;
  onOpenRecords: () => void;
  initialDraftId?: string | null;
  onDraftConsumed?: () => void;
}) {
  const [items, setItems] = useState<DraftItem[]>([]);
  const [groups, setGroups] = useState<TargetGroup[]>([]);
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => new Set());
  const [storageLoaded, setStorageLoaded] = useState(false);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [textDraft, setTextDraft] = useState("");
  const [textOpen, setTextOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [preview, setPreview] = useState<DraftItem | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [executionMode, setExecutionMode] = useState<"simulated" | "live">("simulated");
  const [lastBatch, setLastBatch] = useState<Batch | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [runBatch, setRunBatch] = useState<Batch | null>(null);
  const [runEvents, setRunEvents] = useState<EventRecord[]>([]);
  const [runClock, setRunClock] = useState(() => Date.now());
  const [cancellingRun, setCancellingRun] = useState(false);
  const dismissedRuns = useRef<Set<string>>(new Set());
  const fileRef = useRef<HTMLInputElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);

  const allowLive = dashboard?.allow_live_send ?? false;
  const segments = displaySegments(items);
  const liveAgents = dashboard?.online_live_agents ?? 0;
  const enabledGroups = groups.filter((group) => group.enabled);
  const selectedGroupList = enabledGroups.filter((group) => selectedGroups.has(group.id));
  const runLive = !!runBatch && LIVE_STATUSES.includes(runBatch.status);

  useEffect(() => {
    if (!dashboard) return;
    const recent = dashboard.recent_batches ?? [];
    const active = recent.find(
      (batch) => LIVE_STATUSES.includes(batch.status) && !dismissedRuns.current.has(batch.id)
    );
    if (active) {
      if (active.id !== runId) {
        setRunId(active.id);
        setRunBatch(active);
      }
      return;
    }
    if (runId) return;
    const newest = recent[0];
    if (!newest || dismissedRuns.current.has(newest.id)) return;
    if (!["done", "partial", "cancelled"].includes(newest.status)) return;
    const finishedAt = Date.parse(newest.completed_at || "");
    if (!Number.isFinite(finishedAt) || Date.now() - finishedAt > 10 * 60 * 1000) return;
    setRunId(newest.id);
    setRunBatch(newest);
  }, [dashboard, runId]);

  useEffect(() => {
    if (!runId) return;
    let stopped = false;
    const load = async () => {
      try {
        const [batch, events] = await Promise.all([api.batch(runId), api.batchEvents(runId, 60)]);
        if (stopped) return;
        setRunBatch(batch);
        setRunEvents(events.items);
        setRunClock(Date.now());
      } catch {
        // Keep the last known progress; the next tick retries.
      }
    };
    void load();
    const wake = () => {
      if (document.visibilityState !== "hidden") void load();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    if (!runLive) {
      return () => {
        stopped = true;
        window.removeEventListener("focus", wake);
        document.removeEventListener("visibilitychange", wake);
      };
    }
    const timer = window.setInterval(() => void load(), 1500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [runId, runLive]);

  useEffect(() => {
    if (!runLive) return;
    const timer = window.setInterval(() => setRunClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runLive]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      pane.storage.get(TRAY_KEY),
      pane.storage.get(GROUPS_KEY),
      pane.storage.get(DISMISSED_KEY)
    ])
      .then(([trayRaw, groupsRaw, dismissedRaw]) => {
        if (cancelled) return;
        setItems(parseTray(trayRaw));
        setSelectedGroups(new Set(parseGroups(groupsRaw)));
        dismissedRuns.current = parseDismissedRuns(dismissedRaw);
        setStorageLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setStorageLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!groups.length) return;
    const enabled = new Set(groups.filter((group) => group.enabled).map((group) => group.id));
    setSelectedGroups((current) => new Set([...current].filter((id) => enabled.has(id))));
  }, [groups]);

  useEffect(() => {
    if (!storageLoaded) return;
    // Data URLs would blow the host storage quota; keep ids and rehydrate on load.
    const saved = items.map((item) =>
      item.asset ? { ...item, asset: { ...item.asset, url: "" } } : item
    );
    void pane.storage.set(TRAY_KEY, JSON.stringify(saved)).catch(() => {
      // A full quota must not break the basket in memory.
    });
  }, [items, storageLoaded]);

  const trayHydrated = useRef(false);
  useEffect(() => {
    if (!storageLoaded || trayHydrated.current) return;
    trayHydrated.current = true;
    const missing = [
      ...new Set(
        items
          .filter((item) => item.type === "image" && item.asset?.id && !item.asset.url)
          .map((item) => item.asset!.id)
      )
    ];
    if (!missing.length) return;
    void api
      .assetUrls(missing)
      .then((urls) =>
        setItems((current) =>
          current.map((item) =>
            item.asset && urls[item.asset.id]
              ? { ...item, asset: { ...item.asset, url: urls[item.asset.id] } }
              : item
          )
        )
      )
      .catch(() => {
        // Expired assets stay as name-only rows; the user can re-add them.
      });
  }, [items, storageLoaded]);

  useEffect(() => {
    if (!storageLoaded) return;
    void pane.storage.set(GROUPS_KEY, JSON.stringify([...selectedGroups])).catch(() => {});
  }, [selectedGroups, storageLoaded]);

  const loadGroups = useCallback(async () => {
    try {
      const result = await groupsWithAvatars();
      setGroups(result.items);
      setSelectedGroups((current) => {
        const enabled = new Set(result.items.filter((group) => group.enabled).map((group) => group.id));
        return new Set([...current].filter((id) => enabled.has(id)));
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : "群列表载入失败", "error");
    } finally {
      setGroupsLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadGroups();
    const timer = window.setInterval(() => void loadGroups(), 10000);
    const wake = () => {
      if (document.visibilityState !== "hidden") void loadGroups();
    };
    window.addEventListener("focus", wake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
    };
  }, [loadGroups]);

  useEffect(() => {
    if (!initialDraftId) return;
    let stopped = false;
    void (async () => {
      try {
        const draft = await api.draft(initialDraftId);
        if (stopped) return;
        const next = draft.items
          .filter((item) => (item.type === "text" ? !!item.text?.trim() : !!item.asset))
          .map((item) =>
            item.type === "image"
              ? {
                  id: newItemId(),
                  type: "image" as const,
                  asset_id: item.asset!.id,
                  asset: item.asset!,
                  mode: itemMode(item)
                }
              : { id: newItemId(), type: "text" as const, text: item.text, mode: itemMode(item) }
          );
        if (next.length) {
          setItems(next);
          notify(`「${draft.title}」已放进这一趟`, "success");
        }
      } catch (error) {
        notify(error instanceof Error ? error.message : "拾图内容载入失败", "error");
      } finally {
        if (!stopped) onDraftConsumed?.();
      }
    })();
    return () => {
      stopped = true;
    };
  }, [initialDraftId, notify, onDraftConsumed]);

  const addTextValue = useCallback((value: string, quiet = false) => {
    const text = value.trim();
    if (!text) return;
    setItems((current) => [...current, { id: newItemId(), type: "text", text, mode: "merge" }]);
    if (!quiet) notify("文字已经放进这一趟", "success");
  }, [notify]);

  const addFiles = useCallback(async (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (!images.length) {
      notify("这里只收图片；文字可以直接粘贴", "error");
      return;
    }
    setUploading(true);
    try {
      const result = await api.uploadImages(images);
      const next = result.items
        .filter((clip) => clip.asset)
        .map((clip) => ({
          id: newItemId(),
          type: "image" as const,
          asset_id: clip.asset!.id,
          asset: clip.asset!,
          mode: "merge" as const
        }));
      setItems((current) => [...current, ...next]);
      if (next.length) notify(`收下 ${next.length} 张图片`, "success");
      const warnings = await Promise.all(
        next.map(async (item) => {
          const hash = item.asset?.content_hash;
          if (!hash) return "";
          try {
            const matched = await api.harvestMatches(hash);
            const hit = matched.items[0];
            if (!hit) return "";
            const where = hit.groups.length ? `「${hit.groups.slice(0, 2).join("、")}」` : "";
            return `这张图${where}已经有人发过${hit.seen_count > 1 ? `（${hit.seen_count} 次）` : ""}`;
          } catch {
            return "";
          }
        })
      );
      const warning = warnings.find(Boolean);
      if (warning) notify(warning, "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "图片没有收进来", "error");
    } finally {
      setUploading(false);
    }
  }, [notify]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const files = Array.from(event.clipboardData?.files || []);
      const text = event.clipboardData?.getData("text/plain")?.trim() || "";
      if (!files.length && !text) return;
      event.preventDefault();
      if (files.length) void addFiles(files);
      if (text) addTextValue(text, files.length > 0);
      if (text && files.length) notify("图片和文字都收进来了", "success");
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [addFiles, addTextValue, notify]);

  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  // One window-level file-drop handler. Once the tray has rows, the thumbnails
  // and text fields swallow the drop, so a second/third drag felt broken.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types || []).includes("Files");
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragActive(false);
    };
    const onFileDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth = 0;
      setDragActive(false);
      const files = Array.from(event.dataTransfer?.files || []);
      if (files.length) void addFilesRef.current(files);
    };
    window.addEventListener("dragenter", onDragEnter, true);
    window.addEventListener("dragover", onDragOver, true);
    window.addEventListener("dragleave", onDragLeave, true);
    window.addEventListener("drop", onFileDrop, true);
    return () => {
      window.removeEventListener("dragenter", onDragEnter, true);
      window.removeEventListener("dragover", onDragOver, true);
      window.removeEventListener("dragleave", onDragLeave, true);
      window.removeEventListener("drop", onFileDrop, true);
    };
  }, []);

  const addText = () => {
    if (!textDraft.trim()) return;
    addTextValue(textDraft);
    setTextDraft("");
    setTextOpen(false);
  };

  const removeItem = (id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  };

  const updateText = (id: string, text: string) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, text } : item)));
  };

  const toggleMode = (id: string) => {
    setItems((current) =>
      current.map((item) =>
        item.id === id ? { ...item, mode: itemMode(item) === "merge" ? "single" : "merge" } : item
      )
    );
  };

  const setAllModes = (mode: "merge" | "single") => {
    setItems((current) => current.map((item) => ({ ...item, mode })));
  };

  const setSegmentMode = (segment: { mode: "merge" | "single"; items: DraftItem[] }, mode: "merge" | "single") => {
    const ids = new Set(segment.items.map((item) => item.id));
    setItems((current) => current.map((item) => (ids.has(item.id) ? { ...item, mode } : item)));
  };

  const moveItem = (index: number, delta: number) => {
    setItems((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const dropAt = (index: number) => {
    if (dragIndex === null || dragIndex === index) {
      setDragIndex(null);
      return;
    }
    setItems((current) => {
      const next = [...current];
      const [moved] = next.splice(dragIndex, 1);
      next.splice(index, 0, moved);
      return next;
    });
    setDragIndex(null);
  };

  const toggleGroup = (group: TargetGroup) => {
    if (!group.enabled) return;
    setSelectedGroups((current) => {
      const next = new Set(current);
      if (next.has(group.id)) next.delete(group.id);
      else next.add(group.id);
      return next;
    });
  };

  const canSend =
    items.length > 0 &&
    selectedGroupList.length > 0 &&
    (executionMode === "simulated" || allowLive) &&
    !sending;

  const doSend = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const payloadItems: QuickSendPayload["items"] = [];
      for (const item of items) {
        const mode = itemMode(item);
        if (item.type === "text" && item.text?.trim()) {
          payloadItems.push({ type: "text", text: item.text.trim(), mode });
        } else if (item.type === "image" && item.asset?.id) {
          payloadItems.push({ type: "image", asset_id: item.asset.id, mode });
        }
      }
      if (!payloadItems.length) throw new Error("这一趟里没有可发送的内容");
      const batch = await api.send({
        items: payloadItems,
        group_ids: selectedGroupList.map((group) => group.id),
        execution_mode: executionMode,
        title: trayTitle(items),
        settings: {
          item_delay_ms: [700, 1600],
          group_gap_ms: [12000, 26000]
        }
      });
      setItems([]);
      setConfirmOpen(false);
      setLastBatch(batch);
      setRunId(batch.id);
      setRunBatch(batch);
      setRunEvents([]);
      setRunClock(Date.now());
      notify(
        executionMode === "simulated"
          ? "已开始模拟演练，不会操作微信"
          : liveAgents > 0
            ? "已交给微信端，正在按顺序发送"
            : "微信端离线，任务已排队",
        "success"
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "没有发出去", "error");
    } finally {
      setSending(false);
    }
  };

  const cancelRun = async () => {
    if (!runBatch) return;
    if (!window.confirm("取消这一趟？已经发出的内容不会撤回。")) return;
    setCancellingRun(true);
    try {
      const batch = await api.cancelBatch(runBatch.id);
      setRunBatch(batch);
      notify("这一趟已取消", "info");
    } catch (error) {
      notify(error instanceof Error ? error.message : "取消失败", "error");
    } finally {
      setCancellingRun(false);
    }
  };

  const dismissRun = () => {
    if (runBatch) {
      dismissedRuns.current.add(runBatch.id);
      void pane.storage
        .set(DISMISSED_KEY, JSON.stringify([...dismissedRuns.current].slice(-30)))
        .catch(() => {
          // Collapsing still works for this session.
        });
    }
    setRunId(null);
    setRunBatch(null);
    setRunEvents([]);
  };

  const buttonLabel = sending
    ? "正在送出…"
    : !items.length
      ? "先放点内容"
      : !selectedGroupList.length
        ? "先选群"
        : executionMode === "live" && !allowLive
          ? "真实发送未开启"
          : executionMode === "simulated"
            ? `演练到 ${selectedGroupList.length} 个群`
            : `发到 ${selectedGroupList.length} 个群`;

  const statusText = !dashboard
    ? "正在连接控制台"
    : executionMode === "simulated"
      ? "演练模式 · 不会操作微信"
      : !allowLive
        ? "服务端未开启真实发送"
      : liveAgents > 0
        ? "微信端在线"
        : "微信端离线，可以先排队";

  return (
    <>
      <aside className="shell-sidebar" aria-label="发往的群">
        <div className="shell-sidebar-inner">
          <div className="side-nav">
            <div className="side-head">
          <div className="side-title-row">
            <span className="side-title">发往</span>
            <span className="side-count">{selectedGroupList.length}/{enabledGroups.length}</span>
          </div>
          {!!enabledGroups.length && (
            <button
              type="button"
              className="side-link"
              onClick={() => {
                if (selectedGroupList.length === enabledGroups.length) setSelectedGroups(new Set());
                else setSelectedGroups(new Set(enabledGroups.map((group) => group.id)));
              }}
            >
              {selectedGroupList.length === enabledGroups.length ? "取消" : "全选"}
            </button>
          )}
        </div>

        <div className="side-scroll">
          {groupsLoading ? (
            <Spinner label="载入群列表" />
          ) : enabledGroups.length ? (
            enabledGroups.map((group) => {
              const active = selectedGroups.has(group.id);
              return (
                <button
                  type="button"
                  key={group.id}
                  className={cn("pick-row", active && "is-selected")}
                  onClick={() => toggleGroup(group)}
                >
                  <span className="pick-check">{active && <Check size={11} strokeWidth={3} />}</span>
                  <GroupAvatar url={group.avatar_url} name={group.name} size={26} />
                  <span className="pick-copy">
                    <strong>{group.name}</strong>
                    {group.note && group.note !== "从微信会话自动同步" && <small>{group.note}</small>}
                  </span>
                </button>
              );
            })
          ) : (
            <div className="side-empty">
              <p>还没有启用的群。</p>
              <Button size="sm" onClick={onOpenGroups}>去添加</Button>
            </div>
          )}
        </div>

        <div className="side-foot">
          <div className={cn("send-status", allowLive && liveAgents > 0 ? "is-online" : "is-idle")}>
            <span className="status-dot" />
            <span>{statusText}</span>
          </div>
          <Button
            variant="primary"
            className="send-submit"
            disabled={!canSend}
            onClick={() => setConfirmOpen(true)}
          >
            <Send size={15} />
            {buttonLabel}
          </Button>
          {!runBatch && lastBatch ? (
            <button type="button" className="last-receipt" onClick={onOpenRecords}>
              <span>上一趟 · {batchStatusLabel(lastBatch.status)}</span>
              <ArrowRight size={12} />
            </button>
          ) : !runBatch ? (
            <p className="side-hint">发出前会再确认一次。</p>
          ) : null}
            </div>
          </div>
        </div>
      </aside>

      <main className="shell-main">
        <div className="shell-main-frame">
          <div
            className={cn("shell-view", dragActive && "is-file-drag")}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
              setDragActive(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDragActive(false);
              }
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.files.length) return;
              event.preventDefault();
              event.stopPropagation();
              setDragActive(false);
              void addFiles(Array.from(event.dataTransfer.files));
            }}
          >
            <header className="view-head send-head">
            <div>
              <h1>转发</h1>
              <p>先收内容，再核对目标与发送方式。默认合成一条，也可以逐条单发。</p>
            </div>
            <div className="view-actions">
              <div className="send-mode-switch" role="group" aria-label="发送方式">
                <button
                  type="button"
                  className={cn(executionMode === "simulated" && "is-active")}
                  onClick={() => setExecutionMode("simulated")}
                  title="只记录演练，不操作微信"
                >
                  演练
                </button>
                <button
                  type="button"
                  className={cn(executionMode === "live" && "is-active")}
                  onClick={() => setExecutionMode("live")}
                  disabled={!allowLive}
                  title={allowLive ? "真实操作微信客户端" : "先在「群」页开启真实发送总开关"}
                >
                  真实
                </button>
              </div>
              <button type="button" className="tool-link" onClick={() => fileRef.current?.click()} disabled={uploading}>
                <ImagePlus size={15} />
                {uploading ? "收图中" : "图片"}
              </button>
              <button type="button" className="tool-link" onClick={() => setTextOpen(true)}>
                <Type size={15} />
                文字
              </button>
              {!!items.length && (
                <>
                  <button
                    type="button"
                    className="tool-link is-muted"
                    onClick={() => setAllModes(items.every((item) => itemMode(item) === "single") ? "merge" : "single")}
                  >
                    {items.every((item) => itemMode(item) === "single") ? "全部合并" : "全部单发"}
                  </button>
                <button type="button" className="tool-link is-muted" onClick={() => setItems([])}>
                  清空
                </button>
                </>
              )}
            </div>
          </header>

          {dragActive && (
            <div className="file-drop-overlay" aria-hidden="true">
              <div className="file-drop-card">
                <span className="file-drop-icon"><ImagePlus size={22} /></span>
                <strong>松手，收进这一趟</strong>
                <p>图片会按当前顺序加入素材篮，发送前仍可逐条调整。</p>
              </div>
            </div>
          )}

          <div className="send-workspace">
            <div className="view-scroll send-scroll">
              <div className={cn("view-body send-body", !items.length && "is-empty")}>
            {runBatch && (
              <RunCard
                batch={runBatch}
                events={runEvents}
                now={runClock}
                busy={cancellingRun}
                onCancel={() => void cancelRun()}
                onDismiss={dismissRun}
                onOpenRecords={onOpenRecords}
              />
            )}
            <input
              ref={fileRef}
              hidden
              type="file"
              accept="image/*"
              multiple
              onChange={(event) => {
                const files = Array.from(event.target.files || []);
                event.target.value = "";
                if (files.length) void addFiles(files);
              }}
            />

            <div
              ref={zoneRef}
              className={cn("tray-zone", dragActive && "is-drag-over")}
              onDragOver={(event) => {
                event.preventDefault();
                if (event.dataTransfer.types.includes("Files")) setDragActive(true);
              }}
              onDragLeave={(event) => {
                if (!zoneRef.current?.contains(event.relatedTarget as Node | null)) setDragActive(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDragActive(false);
                if (event.dataTransfer.files.length) return;
                const index = Number(event.dataTransfer.getData("text/plain"));
                if (Number.isInteger(index) && dragIndex !== null) dropAt(index);
              }}
            >
              {!items.length ? (
                <div className="composer-start">
                  <div
                    className="composer-drop"
                    role="button"
                    tabIndex={0}
                    onClick={() => fileRef.current?.click()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") fileRef.current?.click();
                    }}
                  >
                    <div className="composer-drop-main">
                      <div className="composer-drop-lead">
                        <div className="composer-drop-icon"><Clipboard size={22} /></div>
                        <div className="composer-drop-copy">
                          <span className="composer-kicker">新的一趟</span>
                          <strong>把要转发的内容放进来</strong>
                          <p>直接粘贴 QQ / 微信里的图文，或把图片拖到窗口任意位置。</p>
                        </div>
                      </div>
                      <div className="composer-drop-actions">
                        <button
                          type="button"
                          className="is-primary"
                          onClick={(event) => { event.stopPropagation(); fileRef.current?.click(); }}
                        >
                          <UploadCloud size={15} /> 选图片
                        </button>
                        <button
                          type="button"
                          onClick={(event) => { event.stopPropagation(); setTextOpen(true); }}
                        >
                          <Type size={15} /> 写文字
                        </button>
                        <kbd>Ctrl V</kbd>
                      </div>
                      <p className="composer-drop-note">图片和文字会按顺序排好，发送前仍可逐条调整。</p>
                    </div>

                    <div className="composer-preview" aria-hidden="true">
                      <div className="composer-preview-head">
                        <span>素材篮</span>
                        <em>待编排</em>
                      </div>
                      <div className="composer-preview-row">
                        <span className="composer-preview-icon"><ImagePlus size={15} /></span>
                        <span><b>图片与截图</b><small>拖入 / 选择文件</small></span>
                      </div>
                      <div className="composer-preview-row">
                        <span className="composer-preview-icon"><Type size={15} /></span>
                        <span><b>文字片段</b><small>粘贴 / 手动输入</small></span>
                      </div>
                      <div className="composer-preview-foot">
                        <span className="composer-preview-dot" />
                        <span>默认合并成一条</span>
                      </div>
                    </div>
                  </div>

                  <aside className="composer-guide" aria-label="发送流程">
                    <div className="composer-guide-head">
                      <ListChecks size={15} />
                      <strong>发送流程</strong>
                    </div>
                    <ol>
                      <li>
                        <span>01</span>
                        <div><strong>收集</strong><p>图片、截图和文字先放进素材篮。</p></div>
                      </li>
                      <li>
                        <span>02</span>
                        <div><strong>编排</strong><p>拖动排序，决定合并还是逐条单发。</p></div>
                      </li>
                      <li>
                        <span>03</span>
                        <div><strong>核对</strong><p>选好群和执行方式，发出前再确认。</p></div>
                      </li>
                    </ol>
                  </aside>
                </div>
              ) : (
                <>
                  <div className="tray-list">
                    {segments.map((segment) => (
                      <div className={cn("tray-seg", segment.mode === "single" && "is-single")} key={`seg-${segment.items[0].id}`}>
                        {segments.length > 1 && (
                          <div className="tray-seg-head">
                            <span className="tray-seg-label">{segmentLabel(segment)}</span>
                            {!(segment.mode === "merge" && segment.items.length === 1) && (
                              <button
                                type="button"
                                className="tray-seg-switch"
                                onClick={() => setSegmentMode(segment, segment.mode === "merge" ? "single" : "merge")}
                              >
                                {segment.mode === "merge" ? "改为逐条" : "改回合集"}
                              </button>
                            )}
                          </div>
                        )}
                        {segment.items.map((item) => {
                          const index = items.findIndex((candidate) => candidate.id === item.id);
                          return (
                      <article
                        className={cn(
                          "tray-row",
                          itemMode(item) === "single" && "is-single",
                          dragIndex === index && "is-dragging"
                        )}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          if (event.dataTransfer.files.length) return;
                          event.preventDefault();
                          dropAt(index);
                        }}
                      >
                        <span
                          className="drag-handle"
                          draggable
                          onDragStart={(event) => {
                            setDragIndex(index);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", String(index));
                          }}
                          onDragEnd={() => setDragIndex(null)}
                          title="拖动排序"
                        >
                          <GripVertical size={15} />
                        </span>
                        <span className="tray-number">{String(index + 1).padStart(2, "0")}</span>

                        {item.type === "image" && item.asset ? (
                          <>
                            <button
                              type="button"
                              className="tray-thumb"
                              onClick={() => setPreview(item)}
                              title="查看图片"
                            >
                              <img src={item.asset.url} alt={item.asset.original_name} draggable={false} />
                            </button>
                            <div className="tray-copy">
                              <strong>{truncate(item.asset.original_name, 42)}</strong>
                              <span>{formatBytes(item.asset.size)} · 图片</span>
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="tray-text-mark"><MessageSquareText size={16} /></span>
                            <textarea
                              className="tray-text-field"
                              value={item.text || ""}
                              onChange={(event) => updateText(item.id, event.target.value)}
                              rows={2}
                              placeholder="写点什么…"
                            />
                          </>
                        )}

                        <div className="row-actions">
                          {segment.mode === "merge" && (
                            <button
                              type="button"
                              className="tray-mode"
                              onClick={() => toggleMode(item.id)}
                              title="把这一条单独发出去"
                            >
                              单独发
                            </button>
                          )}
                          <IconButton label="上移" onClick={() => moveItem(index, -1)} disabled={index === 0}>
                            <ArrowUp size={13} />
                          </IconButton>
                          <IconButton label="下移" onClick={() => moveItem(index, 1)} disabled={index === items.length - 1}>
                            <ArrowDown size={13} />
                          </IconButton>
                          <IconButton label="移除" onClick={() => removeItem(item.id)}>
                            <Trash2 size={13} />
                          </IconButton>
                        </div>
                      </article>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                  <div className="tray-foot">
                    <span>{itemSummary(items)} · {planSummary(items)}</span>
                    <span>{items.every((item) => itemMode(item) === "merge") ? "悬停某条可单独发" : "拖动左侧把手调整顺序"}</span>
                  </div>
                  <div className="tray-drop-hint">
                    <ImagePlus size={13} />
                    <span>继续拖入图片，或按 Ctrl+V 粘贴</span>
                  </div>
                </>
              )}
              </div>
            </div>
            </div>

            <aside className="send-inspector" aria-label="发送检查">
              <div className="inspector-head">
                <div>
                  <span>发送检查</span>
                  <strong>{items.length ? "这一趟已成形" : "等待内容"}</strong>
                </div>
                <em className={cn("inspector-mode", executionMode === "live" ? "is-live" : "is-sim")}>
                  {executionMode === "live" ? "真实" : "演练"}
                </em>
              </div>

              {items.length ? (
                <section className="inspector-section">
                  <h3>这一趟</h3>
                  <dl className="inspector-facts">
                    <div><dt>内容</dt><dd>{itemSummary(items)}</dd></div>
                    <div><dt>方式</dt><dd>{planSummary(items)}</dd></div>
                    <div><dt>目标</dt><dd>{selectedGroupList.length ? `${selectedGroupList.length} 个群` : "未选群"}</dd></div>
                  </dl>
                </section>
              ) : (
                <section className="inspector-empty-block">
                  <span>这一趟</span>
                  <strong>还没有素材</strong>
                  <p>放入内容后，这里会显示条数、发送方式和已选目标。</p>
                </section>
              )}

              <section className="inspector-section">
                <h3>目标群</h3>
                {selectedGroupList.length ? (
                  <div className="inspector-chips">
                    {selectedGroupList.map((group) => <span key={group.id}>{group.name}</span>)}
                  </div>
                ) : (
                  <p className="inspector-empty">在左侧勾选要发的群。</p>
                )}
              </section>

              <section className="inspector-section">
                <h3>发送前</h3>
                <ul className="inspector-checks">
                  <li className={cn(items.length > 0 && "is-ok")}>
                    <CheckCircle2 size={13} />
                    <span>内容已就位</span>
                    <em>{items.length} 项</em>
                  </li>
                  <li className={cn(selectedGroupList.length > 0 && "is-ok")}>
                    <CheckCircle2 size={13} />
                    <span>目标已选</span>
                    <em>{selectedGroupList.length} 群</em>
                  </li>
                  <li className={cn(executionMode === "simulated" || allowLive ? "is-ok" : "is-warn")}>
                    <ShieldCheck size={13} />
                    <span>{executionMode === "simulated" ? "演练模式" : "真实发送"}</span>
                    <em>{executionMode === "simulated" ? "不操作微信" : allowLive ? "已开启" : "未开启"}</em>
                  </li>
                  <li className={cn(liveAgents > 0 ? "is-ok" : "is-warn")}>
                    <Radio size={13} />
                    <span>执行端</span>
                    <em>{liveAgents > 0 ? `${liveAgents} 在线` : "离线会排队"}</em>
                  </li>
                </ul>
              </section>

              <div className="inspector-foot">
                <p>内容和目标准备好后，从左侧按钮送出。发出前还会再确认一次。</p>
              </div>
            </aside>
          </div>
        </div>
      </div>
      </main>

      <Modal
        open={textOpen}
        title="加一段文字"
        onClose={() => setTextOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTextOpen(false)}>取消</Button>
            <Button variant="primary" onClick={addText} disabled={!textDraft.trim()}>放进去</Button>
          </>
        }
      >
        <textarea
          className="modal-textarea"
          value={textDraft}
          onChange={(event) => setTextDraft(event.target.value)}
          placeholder="群里看到的一段话、聊天记录里的重点…"
          autoFocus
          rows={7}
        />
      </Modal>

      <Modal
        open={!!preview}
        title={preview?.asset?.original_name || "图片"}
        onClose={() => setPreview(null)}
        width={900}
      >
        {preview?.asset && (
          <AssetImage asset={preview.asset} alt={preview.asset.original_name} className="preview-image" />
        )}
      </Modal>

      <Modal
        open={confirmOpen}
        title="确认发过去？"
        description={`微信端会按你标的顺序发送：${planSummary(items)}。`}
        onClose={() => !sending && setConfirmOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={sending}>再看看</Button>
            <Button variant="primary" onClick={() => void doSend()} disabled={sending || !canSend}>
              {sending ? "正在送出…" : `确认发到 ${selectedGroupList.length} 个群`}
            </Button>
          </>
        }
      >
        <div className="confirm-summary">
          <div><span>内容</span><strong>{itemSummary(items)}</strong></div>
          <div><span>方式</span><strong>{planSummary(items)}</strong></div>
          <div><span>发给</span><strong>{selectedGroupList.length} 个群</strong></div>
          <div><span>时间</span><strong>{formatTime(new Date().toISOString())}</strong></div>
        </div>
        <div className="confirm-groups">
          {selectedGroupList.map((group) => <span key={group.id}>{group.name}</span>)}
        </div>
        <div className="confirm-preview">
          {items.slice(0, 5).map((item) =>
            item.type === "image" && item.asset ? (
              <img key={item.id} src={item.asset.url} alt="" draggable={false} />
            ) : (
              <span key={item.id} className="confirm-text-chip">{truncate(item.text || "", 44)}</span>
            )
          )}
          {items.length > 5 && <span className="confirm-more">+{items.length - 5}</span>}
        </div>
      </Modal>
    </>
  );
}
