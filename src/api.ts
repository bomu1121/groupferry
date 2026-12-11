import { pane } from "./lib/pane";
import type {
  Agent,
  Batch,
  Clip,
  Dashboard,
  Draft,
  ExecutionMode,
  EventRecord,
  HarvestImage,
  HarvestOverview,
  QuickSendPayload,
  SystemStatus,
  TargetGroup,
  WatchGroup,
  WeChatLocalStatus
} from "./types";import { chunkIds } from "./lib/avatarBatches";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

type Capability = "groupferry.read" | "groupferry.write" | "groupferry.runner";

async function rawCall<T>(
  capability: Capability,
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  try {
    return await pane.call<T>(capability, method, params);
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : "宿主调用失败");
  }
}

interface LooseObject {
  [key: string]: unknown;
}

function isObject(value: unknown): value is LooseObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAsset(value: LooseObject): boolean {
  return (
    typeof value.id === "string" &&
    typeof value.original_name === "string" &&
    typeof value.sha256 === "string" &&
    typeof value.mime === "string"
  );
}

function walkAssets(value: unknown, visit: (asset: LooseObject) => void): void {
  if (Array.isArray(value)) {
    value.forEach((item) => walkAssets(item, visit));
    return;
  }
  if (!isObject(value)) return;
  if (isAsset(value)) {
    visit(value);
    return;
  }
  Object.values(value).forEach((item) => walkAssets(item, visit));
}

/**
 * Host assets carry bytes, not URLs. Fill `asset.url` with a 480px JPEG data
 * URL so the existing list/draft markup keeps working without filesystem or
 * loopback access. Full-size bytes are fetched only for the preview modal.
 */
async function hydrateAssets<T>(value: T): Promise<T> {
  const ids = new Set<string>();
  walkAssets(value, (asset) => ids.add(String(asset.id)));
  if (!ids.size) return value;
  const data = await rawCall<Record<string, { mime?: string; base64?: string }>>(
    "groupferry.read",
    "assetsData",
    { ids: [...ids], variant: "thumb" }
  );
  walkAssets(value, (asset) => {
    const item = data[String(asset.id)];
    if (item?.base64) {
      asset.url = `data:${item.mime || String(asset.mime)};base64,${item.base64}`;
    }
  });
  return value;
}

async function call<T>(
  capability: Capability,
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  return hydrateAssets(await rawCall<T>(capability, method, params));
}

function read(capability: Capability = "groupferry.read") {
  return <T>(method: string, params: Record<string, unknown> = {}) => call<T>(capability, method, params);
}

const readCall = read("groupferry.read");
const writeCall = read("groupferry.write");
const runnerCall = read("groupferry.runner");

function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : "");
    };
    reader.onerror = () => reject(new ApiError("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

export interface RunnerInfo {
  url: string;
  port: number;
  agent_token: string;
  allow_live_send: boolean;
  online_live_agents: number;
  agents: Agent[];
  command: string;
  setup_command: string;
  relay: RelayInfo;
}

export interface RelayInfo {
  enabled: boolean;
  url: string;
  room: string;
  runner_code: string;
  connected?: boolean;
  last_ok_at?: string;
  last_error?: string;
  expires_at?: string;
  expires_in_seconds?: number;
  agent_online?: boolean;
  agent_last_seen_at?: string;
  agent_name?: string;
  agent_mode?: string;
  agent_login?: boolean;
  remote_command: string;
}

export interface LoginStatus {
  session_id: string;
  status:
    | "idle"
    | "waiting_agent"
    | "starting_wechat"
    | "qr_ready"
    | "scanned"
    | "logged_in"
    | "expired"
    | "failed"
    | "cancelled";
  message: string;
  active: boolean;
  has_image: boolean;
  image_base64: string;
  image_hash: string;
  width: number;
  height: number;
  agent_id: string;
  started_at: string;
  updated_at: string;
  expires_in_seconds: number;
}

export const api = {
  health: () => readCall<{ ok: boolean; version: string; allow_live_send: boolean }>("health"),
  dashboard: () => readCall<Dashboard>("dashboard"),
  systemStatus: () => readCall<SystemStatus>("systemStatus"),
  wechatLocal: async (): Promise<WeChatLocalStatus> => {
    const status = await readCall<SystemStatus>("systemStatus");
    return (
      status.wechat_local ?? {
        enabled: false,
        available: false,
        state: "disabled",
        last_error: "宿主没有返回本地微信群状态；请刷新页面或检查宿主日志。"
      }
    );
  },
  runnerInfo: () => runnerCall<RunnerInfo>("runnerInfo"),
  setAllowLive: (enabled: boolean) =>
    runnerCall<{ allow_live_send: boolean }>("setAllowLive", { enabled }),
  regenerateToken: () => runnerCall<{ agent_token: string }>("regenerateToken"),
  loginStatus: () => runnerCall<LoginStatus>("loginStatus"),
  loginStart: () => runnerCall<LoginStatus>("loginStart"),
  loginCancel: () => runnerCall<LoginStatus>("loginCancel"),
  configureRelay: (url: string, enabled: boolean) =>
    runnerCall<RelayInfo>("configureRelay", { url, enabled }),
  createPairing: (name: string) =>
    runnerCall<RelayInfo>("createPairing", { name }),

  clips: () => readCall<{ items: Clip[] }>("clips"),
  addTextClip: (text: string) =>
    writeCall<Clip>("addTextClip", { text, source: "manual" }),
  uploadImages: async (files: File[]) => {
    const payload = await Promise.all(
      files.map(async (file) => ({ name: file.name, data: await fileBase64(file) }))
    );
    return writeCall<{ items: Clip[] }>("addImageClips", { files: payload });
  },
  deleteClip: (id: string) => writeCall<{ ok: boolean }>("deleteClip", { id }),
  assetUrl: async (id: string, variant: "full" | "thumb" = "full"): Promise<string> => {
    const data = await rawCall<{ mime: string; base64: string }>("groupferry.read", "assetData", {
      id,
      variant
    });
    return `data:${data.mime};base64,${data.base64}`;
  },
  assetUrls: async (ids: string[], variant: "full" | "thumb" = "thumb") => {
    const data = await rawCall<Record<string, { mime: string; base64: string }>>(
      "groupferry.read",
      "assetsData",
      { ids, variant }
    );
    const urls: Record<string, string> = {};
    for (const [id, item] of Object.entries(data)) {
      urls[id] = `data:${item.mime};base64,${item.base64}`;
    }
    return urls;
  },

  drafts: () => readCall<{ items: Draft[] }>("drafts"),
  draft: (id: string) => readCall<Draft>("draft", { id }),
  createDraft: (payload: { title?: string; note?: string; items?: unknown[]; settings?: unknown }) =>
    writeCall<Draft>("createDraft", payload as Record<string, unknown>),
  draftFromClips: (clipIds: string[], title = "") =>
    writeCall<Draft>("draftFromClips", { clip_ids: clipIds, title }),
  updateDraft: (id: string, payload: unknown) =>
    writeCall<Draft>("updateDraft", { id, ...(payload as Record<string, unknown>) }),
  duplicateDraft: (id: string) => writeCall<Draft>("duplicateDraft", { id }),
  deleteDraft: (id: string) => writeCall<{ ok: boolean }>("deleteDraft", { id }),

  groups: () => readCall<{ items: TargetGroup[] }>("groups"),
  createGroup: (payload: { name: string; note?: string; enabled?: boolean }) =>
    writeCall<TargetGroup>("createGroup", payload),
  updateGroup: (id: string, payload: Partial<Pick<TargetGroup, "name" | "note" | "enabled">>) =>
    writeCall<TargetGroup>("updateGroup", { id, ...payload }),
  deleteGroup: (id: string) => writeCall<{ ok: boolean }>("deleteGroup", { id }),
  groupAvatars: (ids: string[]) =>
    rawCall<Record<string, { mime: string; base64: string }>>("groupferry.read", "avatarsData", {
      ids
    }),
  syncGroups: () => writeCall<WeChatLocalStatus>("syncGroups"),

  harvest: (params?: { group?: string; scope?: "all" | "new"; limit?: number }) =>
    readCall<HarvestOverview>("harvest", {
      group: params?.group ?? "",
      scope: params?.scope ?? "all",
      limit: params?.limit ?? 100
    }),
  addWatchGroup: (name: string, intervalMinutes = 8) =>
    writeCall<WatchGroup>("addWatchGroup", { name, interval_minutes: intervalMinutes }),
  updateWatchGroup: (id: string, payload: { enabled?: boolean; interval_minutes?: number }) =>
    writeCall<WatchGroup>("updateWatchGroup", { id, ...payload }),
  deleteWatchGroup: (id: string) => writeCall<{ ok: boolean }>("deleteWatchGroup", { id }),
  setHarvestEnabled: (enabled: boolean) =>
    writeCall<{ enabled: boolean }>("setHarvestEnabled", { enabled }),
  scanHarvest: (groupId?: string) =>
    writeCall<{ ok: boolean; queued: number }>("scanHarvest", { group_id: groupId ?? null }),
  hideHarvestImage: (id: string) => writeCall<HarvestImage>("hideHarvestImage", { id }),
  harvestToDraft: (imageIds: string[], title = "") =>
    writeCall<Draft>("harvestToDraft", { image_ids: imageIds, title }),
  harvestMatches: (hash: string) =>
    readCall<{ items: HarvestImage[] }>("harvestMatches", { hash, limit: 8 }),

  batches: (includeJobs = false) =>
    readCall<{ items: Batch[] }>("batches", { include_jobs: includeJobs, limit: 200 }),
  batch: (id: string) => readCall<Batch>("batch", { id }),
  batchEvents: (id: string, limit = 60) =>
    readCall<{ items: EventRecord[] }>("batchEvents", { id, limit }),
  createBatch: (payload: {
    draft_id: string;
    group_ids: string[];
    settings: unknown;
    execution_mode: ExecutionMode;
  }) => writeCall<Batch>("createBatch", payload),
  startBatch: (id: string, scheduledAt: string | null) =>
    writeCall<Batch>("startBatch", { id, scheduled_at: scheduledAt }),
  pauseBatch: (id: string) => writeCall<Batch>("pauseBatch", { id }),
  resumeBatch: (id: string) => writeCall<Batch>("resumeBatch", { id }),
  cancelBatch: (id: string) => writeCall<Batch>("cancelBatch", { id }),
  retryBatch: (id: string) => writeCall<Batch>("retryBatch", { id }),
  rebuildBatch: (id: string, mode: "keep" | "merge" | "single" = "keep") =>
    writeCall<Batch>("rebuildBatch", { id, mode }),
  pauseAll: () => writeCall<{ ok: boolean; paused_batches: number }>("pauseAll"),

  send: (payload: QuickSendPayload) => writeCall<Batch>("send", payload as unknown as Record<string, unknown>),

  events: (limit = 80) => readCall<{ items: EventRecord[] }>("events", { limit }),
  agents: () => readCall<{ items: Agent[] }>("agents")
};

/**
 * Load the group list and hydrate cached avatars in one round.
 *
 * Avatar failures must never hide the list, so this falls back to initials.
 */
const avatarCache = new Map<string, { version: string; url: string }>();

export async function groupsWithAvatars(): Promise<{ items: TargetGroup[] }> {
  const result = await api.groups();
  const versionOf = (group: TargetGroup) => group.avatar_updated_at ?? "";
  const pending = result.items.filter((group) => {
    if (!group.has_avatar) return false;
    const cached = avatarCache.get(group.id);
    return !cached || cached.version !== versionOf(group);
  });
  if (!pending.length) {
    return {
      items: result.items.map((group) => {
        const cached = group.has_avatar ? avatarCache.get(group.id) : undefined;
        return cached ? { ...group, avatar_url: cached.url } : group;
      })
    };
  }
  try {
    const data: Record<string, { mime: string; base64: string }> = {};
    for (const batch of chunkIds(pending.map((group) => group.id))) {
      Object.assign(data, await api.groupAvatars(batch));
    }
    for (const group of pending) {
      const avatar = data[group.id];
      if (avatar?.base64) {
        avatarCache.set(group.id, {
          version: versionOf(group),
          url: `data:${avatar.mime};base64,${avatar.base64}`
        });
      }
    }
    return {
      items: result.items.map((group) => {
        const cached = group.has_avatar ? avatarCache.get(group.id) : undefined;
        return cached ? { ...group, avatar_url: cached.url } : group;
      })
    };
  } catch {
    return result;
  }
}
