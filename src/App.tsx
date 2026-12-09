import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
  CheckCircle2,
  Clock3,
  History,
  Images,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Send,
  UsersRound,
  X,
  XCircle
} from "lucide-react";
import { api } from "./api";
import { pane } from "./lib/pane";
import { cn } from "./utils";
import type { Dashboard, ViewKey } from "./types";
import { SendPage } from "./pages/SendPage";
import { HarvestPage } from "./pages/HarvestPage";
import { RecordsPage } from "./pages/RecordsPage";
import { GroupsPage } from "./pages/GroupsPage";

type ToastKind = "success" | "error" | "info";

interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

const PAGE_TABS = [
  { key: "send" as const, label: "转发", icon: Send, shortcut: "1" },
  { key: "harvest" as const, label: "拾图", icon: Images, shortcut: "4" },
  { key: "records" as const, label: "记录", icon: History, shortcut: "2" },
  { key: "groups" as const, label: "群", icon: UsersRound, shortcut: "3" }
];

const SIDEBAR_KEY = "groupferry.shell.sidebar";
const SIDEBAR_WIDTH_KEY = "groupferry.shell.sidebar.width";
const SIDEBAR_MIN = 220;
const SIDEBAR_MAX = 380;
const SIDEBAR_DEFAULT = 256;

function initialView(): ViewKey {
  if (window.location.hash.includes("records")) return "records";
  if (window.location.hash.includes("harvest")) return "harvest";
  if (window.location.hash.includes("groups")) return "groups";
  return "send";
}

function readSidebar(): boolean {
  try {
    if (window.innerWidth <= 820) return false;
    return window.localStorage.getItem(SIDEBAR_KEY) !== "collapsed";
  } catch {
    return true;
  }
}

function readSidebarWidth(): number {
  try {
    const value = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(value) && value >= SIDEBAR_MIN && value <= SIDEBAR_MAX
      ? value
      : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

export default function App() {
  const [view, setView] = useState<ViewKey>(initialView);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(readSidebar);
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(true);
  const [forwardDraftId, setForwardDraftId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const sidebarResize = useRef<{ startX: number; startWidth: number } | null>(null);
  const narrowRef = useRef(window.innerWidth <= 820);

  const bodyStyle = {
    "--shell-sidebar-width": `${sidebarWidth}px`
  } as CSSProperties;

  const notify = useCallback((message: string, kind: ToastKind = "info") => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-2), { id, message, kind }]);
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id));
    }, kind === "error" ? 6200 : 3200);
  }, []);

  const refreshDashboard = useCallback(async () => {
    try {
      const data = await api.dashboard();
      setDashboard(data);
      setBootError(null);
    } catch (error) {
      setBootError(error instanceof Error ? error.message : "无法连接控制台");
    }
  }, []);

  useEffect(() => {
    void refreshDashboard();
    if (!active) return;
    const timer = window.setInterval(() => void refreshDashboard(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshDashboard, active]);

  useEffect(
    () =>
      pane.onActive((next) => {
        setActive(next);
        if (next) void refreshDashboard();
      }),
    [refreshDashboard]
  );

  useEffect(() => {
    window.location.hash = `/${view}`;
  }, [view]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_KEY, sidebarOpen ? "open" : "collapsed");
    } catch {
      // Preference is optional.
    }
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(sidebarWidth)));
    } catch {
      // Preference is optional.
    }
  }, [sidebarWidth]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setSidebarOpen((open) => !open);
      }
      if ((event.ctrlKey || event.metaKey) && ["1", "2", "3", "4"].includes(event.key)) {
        event.preventDefault();
        setView(({ "1": "send", "2": "records", "3": "groups", "4": "harvest" } as Record<string, ViewKey>)[event.key]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth <= 820;
      if (narrow && !narrowRef.current) setSidebarOpen(false);
      narrowRef.current = narrow;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const navigate = (next: ViewKey) => {
    setView(next);
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const liveAgents = dashboard?.online_live_agents ?? 0;
  const connectionTone = !dashboard
    ? "is-pending"
    : dashboard.allow_live_send && liveAgents > 0
      ? "is-online"
      : "is-offline";
  const connectionLabel = !dashboard
    ? "正在连接"
    : !dashboard.allow_live_send
      ? "微信未开启 · 可演练"
      : liveAgents > 0
        ? "微信端在线"
        : "微信端离线";

  const startSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    sidebarResize.current = { startX: event.clientX, startWidth: sidebarWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = sidebarResize.current;
    if (!state) return;
    const next = Math.round(
      Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, state.startWidth + event.clientX - state.startX))
    );
    setSidebarWidth(next);
  };

  const endSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!sidebarResize.current) return;
    sidebarResize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    event.currentTarget.blur();
  };

  return (
    <div
      className={cn(
        "shell-app gf-workbench",
        `is-view-${view}`,
        !sidebarOpen && "is-sidebar-collapsed"
      )}
      data-view={view}
    >
      <header className="shell-titlebar">
        <nav className="pane-tabs" aria-label="群渡页面">
          {PAGE_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = view === tab.key;
            const count =
              tab.key === "records"
                ? dashboard?.pending_batches ?? 0
                : tab.key === "harvest"
                  ? dashboard?.harvest_new ?? 0
                  : 0;
            return (
              <button
                key={tab.key}
                type="button"
                className={cn("pane-tab", active && "is-active")}
                aria-current={active ? "page" : undefined}
                title={`${tab.label} (Ctrl+${tab.shortcut})`}
                onClick={() => navigate(tab.key)}
              >
                <Icon size={14} strokeWidth={1.8} />
                <span>{tab.label}</span>
                {count > 0 && <span className="pane-tab-count">{count > 99 ? "99+" : count}</span>}
              </button>
            );
          })}
        </nav>

        <div className="pane-toolbar-right">
          <button
            type="button"
            className={cn("shell-conn", connectionTone)}
            onClick={() => navigate("groups")}
            title="查看微信端与群"
          >
            <span className="shell-conn-dot" />
            <span>{connectionLabel}</span>
          </button>
          <button
            type="button"
            className="shell-icon-btn"
            aria-label={sidebarOpen ? "收起侧栏" : "展开侧栏"}
            title={sidebarOpen ? "收起侧栏 (Ctrl+B)" : "展开侧栏 (Ctrl+B)"}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            {sidebarOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          </button>
          <div className="shell-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className={cn("shell-icon-btn", menuOpen && "is-active")}
              title="更多"
              aria-label="更多操作"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MoreHorizontal size={16} />
            </button>
            {menuOpen && (
              <div className="shell-menu" role="menu" aria-label="更多操作">
                <div className="shell-menu-section">群渡</div>
                <button type="button" role="menuitem" onClick={() => void refreshDashboard()}>
                  <RefreshCw size={14} /><span>刷新状态</span>
                </button>
                <button type="button" role="menuitem" onClick={() => navigate("groups")}>
                  <UsersRound size={14} /><span>微信端与群</span>
                </button>
                <div className="shell-menu-sep" />
                <div className="shell-menu-section">界面</div>
                <button type="button" role="menuitem" onClick={() => setSidebarOpen((open) => !open)}>
                  {sidebarOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
                  <span>{sidebarOpen ? "收起侧栏" : "展开侧栏"}</span><kbd>Ctrl B</kbd>
                </button>
              </div>
            )}
          </div>
        </div>

      </header>

      <div className="shell-body" style={bodyStyle}>
        {view === "send" && (
          <SendPage
            dashboard={dashboard}
            notify={notify}
            onOpenGroups={() => navigate("groups")}
            onOpenRecords={() => navigate("records")}
            initialDraftId={forwardDraftId}
            onDraftConsumed={() => setForwardDraftId(null)}
          />
        )}
        {view === "harvest" && (
          <HarvestPage
            dashboard={dashboard}
            notify={notify}
            refreshDashboard={refreshDashboard}
            onForward={(draftId) => {
              setForwardDraftId(draftId);
              navigate("send");
            }}
          />
        )}
        {view === "records" && (
          <RecordsPage
            dashboard={dashboard}
            notify={notify}
            refreshDashboard={refreshDashboard}
          />
        )}
        {view === "groups" && (
          <GroupsPage
            dashboard={dashboard}
            notify={notify}
            refreshDashboard={refreshDashboard}
          />
        )}

        {sidebarOpen && (
          <button
            type="button"
            className="gf-scrim"
            aria-label="收起侧栏"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {sidebarOpen && (
          <div
            className="shell-sidebar-resizer"
            style={{ left: "var(--shell-sidebar-width)" }}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧栏宽度"
            aria-valuemin={SIDEBAR_MIN}
            aria-valuemax={SIDEBAR_MAX}
            aria-valuenow={Math.round(sidebarWidth)}
            tabIndex={0}
            title="拖动调整宽度，双击复位"
            onPointerDown={startSidebarResize}
            onPointerMove={moveSidebarResize}
            onPointerUp={endSidebarResize}
            onPointerCancel={endSidebarResize}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                setSidebarWidth((width) => Math.max(SIDEBAR_MIN, width - 8));
              } else if (event.key === "ArrowRight") {
                event.preventDefault();
                setSidebarWidth((width) => Math.min(SIDEBAR_MAX, width + 8));
              } else if (event.key === "Home") {
                event.preventDefault();
                setSidebarWidth(SIDEBAR_DEFAULT);
              }
            }}
          />
        )}
      </div>

      {bootError && (
        <div className="boot-error" role="alert">
          <span>控制台没有响应：{bootError}</span>
          <button type="button" onClick={() => void refreshDashboard()}>重试</button>
        </div>
      )}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={cn("toast", `toast-${toast.kind}`)}>
            {toast.kind === "success" && <CheckCircle2 size={15} />}
            {toast.kind === "error" && <XCircle size={15} />}
            {toast.kind === "info" && <Clock3 size={15} />}
            <span>{toast.message}</span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setToasts((current) => current.filter((item) => item.id !== toast.id))}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
