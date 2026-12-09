import { History, Images, MessageCircle, Send, UsersRound } from "lucide-react";
import type { ViewKey } from "../types";
import { cn } from "../utils";

const NAV = [
  { key: "send" as const, label: "转发", icon: Send, shortcut: "1" },
  { key: "harvest" as const, label: "拾图", icon: Images, shortcut: "4" },
  { key: "records" as const, label: "记录", icon: History, shortcut: "2" },
  { key: "groups" as const, label: "群", icon: UsersRound, shortcut: "3" }
];

export function NavRail({
  view,
  onNavigate,
  pending,
  harvestNew,
  connectionTone,
  connectionLabel,
  liveAgents
}: {
  view: ViewKey;
  onNavigate: (view: ViewKey) => void;
  pending: number;
  harvestNew: number;
  connectionTone: string;
  connectionLabel: string;
  liveAgents: number;
}) {
  return (
    <nav className="shell-rail" aria-label="主导航">
      <div className="shell-rail-group">
        {NAV.map((item) => {
          const Icon = item.icon;
          const active = view === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={cn("shell-rail-item", active && "is-active")}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              onClick={() => onNavigate(item.key)}
            >
              <Icon size={20} strokeWidth={1.7} />
              <span className="shell-rail-tip">{item.label}<kbd>Ctrl {item.shortcut}</kbd></span>
              {item.key === "records" && pending > 0 && (
                <span className="shell-rail-dot is-pending" aria-hidden="true" />
              )}
              {item.key === "harvest" && harvestNew > 0 && (
                <span className="shell-rail-dot is-pending" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
      <div className="shell-rail-fill" />
      <div className="shell-rail-sep" />
      <button
        type="button"
        className={cn("shell-rail-item", view === "groups" && "is-active")}
        aria-label={connectionLabel}
        onClick={() => onNavigate("groups")}
      >
        <span className="shell-rail-wechat">
          <MessageCircle size={20} strokeWidth={1.7} />
          <span className={cn("shell-rail-dot", connectionTone === "is-offline" && "is-error", connectionTone === "is-pending" && "is-pending")} aria-hidden="true" />
        </span>
        <span className="shell-rail-tip">
          {connectionLabel}
          {liveAgents > 0 ? ` · ${liveAgents} 个执行端` : ""}
        </span>
      </button>
    </nav>
  );
}
