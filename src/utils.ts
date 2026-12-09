import type { BatchStatus, JobStatus } from "./types";

export function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export function formatClock(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}

export function relativeTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 20) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} 小时前`;
  return formatTime(value);
}

export function batchStatusLabel(status: BatchStatus): string {
  return (
    {
      ready: "待确认",
      scheduled: "已预约",
      queued: "排队中",
      running: "发送中",
      paused: "已暂停",
      done: "已完成",
      partial: "部分失败",
      cancelled: "已取消"
    }[status] || status
  );
}

export function jobStatusLabel(status: JobStatus): string {
  return (
    {
      draft: "未开始",
      scheduled: "等待中",
      queued: "排队中",
      sending: "发送中",
      sent: "已送达",
      failed: "失败",
      paused: "已暂停",
      cancelled: "已取消"
    }[status] || status
  );
}

export function groupSourceLabel(source: string): string {
  return (
    {
      builtin: "安全测试",
      demo: "示例",
      manual: "手动添加",
      wechat: "微信同步"
    }[source] || source
  );
}

export function truncate(value: string, length = 52): string {
  if (value.length <= length) return value;
  return `${value.slice(0, length).trim()}…`;
}

export function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function toIso(localValue: string): string {
  return new Date(localValue).toISOString();
}

export function itemSummary(items: Array<{ type: string }>): string {
  const images = items.filter((item) => item.type === "image").length;
  const texts = items.filter((item) => item.type === "text").length;
  const parts = [];
  if (texts) parts.push(`${texts} 段文字`);
  if (images) parts.push(`${images} 张图`);
  return parts.join(" · ") || "空编排";
}

