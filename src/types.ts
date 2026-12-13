export type ViewKey = "send" | "harvest" | "records" | "groups";

export interface Asset {
  id: string;
  url: string;
  original_name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  sha256: string;
  content_hash?: string;
  created_at?: string;
}

export interface Clip {
  id: string;
  kind: "text" | "image";
  text: string | null;
  source: string;
  created_at: string;
  asset: Asset | null;
}

export interface DraftItem {
  id: string;
  type: "text" | "image";
  text?: string;
  asset_id?: string;
  asset?: Asset;
  /** "merge" joins consecutive items into one chat record; "single" sends alone. */
  mode?: "merge" | "single";
}

export interface DraftSettings {
  item_delay_ms: [number, number];
}

export interface Draft {
  id: string;
  title: string;
  note: string;
  items: DraftItem[];
  settings: DraftSettings;
  created_at: string;
  updated_at: string;
}

export interface TargetGroup {
  id: string;
  name: string;
  note: string;
  enabled: boolean;
  source: string;
  wechat_username?: string;
  has_avatar?: boolean;
  avatar_url?: string;
  avatar_updated_at?: string | null;
  created_at: string;
  last_seen_at: string | null;
}

export interface Agent {
  id: string;
  name: string;
  mode: "simulated" | "live";
  version: string;
  capabilities: Record<string, unknown>;
  status: "online" | "offline";
  last_seen_at: string;
  created_at: string;
}

export type JobStatus =
  | "draft"
  | "scheduled"
  | "queued"
  | "sending"
  | "sent"
  | "failed"
  | "paused"
  | "cancelled";

export type ExecutionMode = "simulated" | "live";

export type BatchStatus =
  | "ready"
  | "scheduled"
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "partial"
  | "cancelled";

export interface Job {
  id: string;
  batch_id: string;
  group_id: string;
  group_name: string;
  status: JobStatus;
  position: number;
  scheduled_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  agent_id: string | null;
  attempts: number;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface Batch {
  id: string;
  draft_id: string;
  title: string;
  group_ids: string[];
  group_names: string[];
  settings: {
    group_gap_ms: [number, number];
    text_delay_ms: [number, number];
    item_delay_ms?: [number, number];
  };
  execution_mode: ExecutionMode;
  status: BatchStatus;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  counts: Partial<Record<JobStatus, number>>;
  total: number;
  sent: number;
  progress: number;
  next_send_at: string | null;
  jobs?: Job[];
  content?: DraftItem[];
}

export interface Dashboard {
  clips: number;
  drafts: number;
  enabled_groups: number;
  pending_batches: number;
  sent_7d: number;
  failed_7d: number;
  online_agents: number;
  online_simulated_agents: number;
  online_live_agents: number;
  harvest_new: number;
  harvest_watching: number;
  recent_batches: Batch[];
  agents: Agent[];
  allow_live_send: boolean;
  server_time: string;
}

export interface WatchGroup {
  id: string;
  name: string;
  enabled: boolean;
  interval_minutes: number;
  last_scan_at: string | null;
  scan_requested_at: string | null;
  last_result: string;
  last_error: string;
  created_at: string;
  new_count: number;
  total_count: number;
}

export interface HarvestImage {
  id: string;
  group_name: string;
  groups: string[];
  sender: string;
  seen_count: number;
  content_hash: string;
  status: "new" | "hidden" | "sent";
  captured_at: string;
  last_seen_at: string;
  forwarded_at: string | null;
  asset: Asset;
}

export interface HarvestOverview {
  settings: { enabled: boolean };
  stats: {
    new: number;
    total: number;
    watching: number;
    last_capture_at: string | null;
  };
  groups: WatchGroup[];
  images: HarvestImage[];
}

export interface QuickSendPayload {
  items: Array<
    | { type: "text"; text: string; mode?: "merge" | "single" }
    | { type: "image"; asset_id: string; mode?: "merge" | "single" }
  >;
  group_ids: string[];
  execution_mode: ExecutionMode;
  title?: string;
  settings?: {
    item_delay_ms?: [number, number];
    group_gap_ms?: [number, number];
  };
}

export interface EventRecord {
  id: number;
  batch_id: string | null;
  job_id: string | null;
  level: "info" | "warning" | "error" | string;
  type: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface SystemStatus {
  version: string;
  allow_live_send: boolean;
  agent_token: string;
  data_dir: string;
  server_time: string;
  safety: Record<string, boolean>;
  wechat_local?: WeChatLocalStatus;
}

export interface WeChatLocalStatus {
  enabled: boolean;
  available: boolean;
  state: "idle" | "reading" | "watching" | "error" | "disabled" | string;
  group_count?: number;
  avatar_count?: number;
  last_sync?: string | null;
  last_error?: string;
  complete?: boolean;
  key_source?: string;
  poll_seconds?: number;
  running?: boolean;
}

