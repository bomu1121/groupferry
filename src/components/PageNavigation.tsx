import type { ReactNode } from "react";
import { History, Images, Send, UsersRound } from "lucide-react";
import { cn } from "../utils";
import type { Dashboard, ViewKey } from "../types";

const ITEMS: Array<{
  key: ViewKey;
  label: string;
  icon: typeof Send;
  shortcut: string;
}> = [
  { key: "send", label: "转发", icon: Send, shortcut: "1" },
  { key: "harvest", label: "拾图", icon: Images, shortcut: "2" },
  { key: "records", label: "记录", icon: History, shortcut: "3" },
  { key: "groups", label: "群", icon: UsersRound, shortcut: "4" }
];

export function pageNavigation(
  view: ViewKey,
  dashboard: Dashboard | null,
  onNavigate: (view: ViewKey) => void
): ReactNode {
  return (
    <nav className="wf-sidebar-nav gf-page-nav" aria-label="群渡工作区">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const active = view === item.key;
        const count =
          item.key === "records"
            ? dashboard?.pending_batches ?? 0
            : item.key === "harvest"
              ? dashboard?.harvest_new ?? 0
              : 0;
        return (
          <button
            key={item.key}
            type="button"
            className={cn("wf-sidebar-row", active && "is-active")}
            aria-current={active ? "page" : undefined}
            title={`${item.label} (Ctrl+${item.shortcut})`}
            onClick={() => onNavigate(item.key)}
          >
            <Icon size={14} strokeWidth={1.8} />
            <span>{item.label}</span>
            {count > 0 && (
              <span className="wf-sidebar-count">{count > 99 ? "99+" : count}</span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
