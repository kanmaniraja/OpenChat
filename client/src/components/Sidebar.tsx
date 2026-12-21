import { useMemo, useState } from "react";
import {
  MessageSquare,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  SquarePen,
  Trash,
  X,
} from "lucide-react";
import type { Conversation } from "../lib/types.js";
import type { HealthState } from "../lib/useHealth.js";
import { useMediaQuery } from "../lib/useMediaQuery.js";
import { cx, timeAgo } from "../lib/utils.js";

export interface SidebarProps {
  open: boolean;
  /** Conversations to display — App owns search filtering/grouping input. */
  conversations: Conversation[];
  activeId: string | null;
  query: string;
  onQueryChange: (query: string) => void;
  health: HealthState;
  onToggle: () => void;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

interface DayGroup {
  label: string;
  conversations: Conversation[];
}

/** Group conversations into Today / Yesterday / Previous 7 Days / Older. */
function groupByDay(conversations: Conversation[]): DayGroup[] {
  const today = startOfDay(Date.now());
  const yesterday = today - 86_400_000;
  const weekAgo = today - 6 * 86_400_000;

  const groups: DayGroup[] = [
    { label: "Today", conversations: [] },
    { label: "Yesterday", conversations: [] },
    { label: "Previous 7 Days", conversations: [] },
    { label: "Older", conversations: [] },
  ];
  for (const c of conversations) {
    const day = startOfDay(c.updatedAt);
    if (day >= today) groups[0].conversations.push(c);
    else if (day >= yesterday) groups[1].conversations.push(c);
    else if (day >= weekAgo) groups[2].conversations.push(c);
    else groups[3].conversations.push(c);
  }
  return groups.filter((g) => g.conversations.length > 0);
}

export default function Sidebar({
  open,
  conversations,
  activeId,
  query,
  onQueryChange,
  health,
  onToggle,
  onNewChat,
  onSelect,
  onRename,
  onDelete,
  onOpenSettings,
}: SidebarProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const isDesktop = useMediaQuery("(min-width: 768px)");

  const groups = useMemo(() => groupByDay(conversations), [conversations]);

  const commitRename = (id: string) => {
    const title = renameDraft.trim();
    setRenamingId(null);
    if (title) onRename(id, title);
  };

  return (
    <>
      {/* Mobile slide-over backdrop */}
      <div
        className={cx(
          "fixed inset-0 z-30 bg-black/60 transition-opacity md:hidden",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onClick={onToggle}
        aria-hidden
      />

      <aside
        className={cx(
          "fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col border-r border-slate-800 bg-slate-900 transition-transform duration-200",
          "md:static md:z-auto md:shrink-0 md:translate-x-0 md:transition-none",
          open
            ? "translate-x-0"
            : "pointer-events-none -translate-x-full md:hidden",
        )}
        aria-label="Conversations"
      >
        {/* Brand + collapse toggle */}
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-800 px-3">
          <MessageSquare className="h-5 w-5 text-emerald-400" aria-hidden />
          <span className="font-semibold tracking-tight">OpenChat</span>
          <button
            type="button"
            onClick={onToggle}
            className="ml-auto rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            aria-label={isDesktop ? "Collapse sidebar" : "Close sidebar"}
            title={isDesktop ? "Collapse sidebar" : "Close"}
          >
            {isDesktop ? (
              <PanelLeftClose className="h-4 w-4" aria-hidden />
            ) : (
              <X className="h-4 w-4" aria-hidden />
            )}
          </button>
        </div>

        {/* New chat + search */}
        <div className="space-y-2 border-b border-slate-800 p-3">
          <button
            type="button"
            onClick={onNewChat}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-emerald-500"
          >
            <Plus className="h-4 w-4" aria-hidden />
            New Chat
          </button>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search conversations…"
              className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pl-8 pr-2 text-sm text-slate-200 placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Conversation list, grouped by day */}
        <nav
          className="flex-1 overflow-y-auto p-2"
          aria-label="Past conversations"
        >
          {conversations.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-slate-600">
              {query.trim()
                ? "No conversations match your search."
                : "No conversations yet."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.label} className="mb-2">
                <h3 className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-600">
                  {group.label}
                </h3>
                <ul className="space-y-0.5">
                  {group.conversations.map((c) => (
                    <li key={c.id} className="group relative">
                      {renamingId === c.id ? (
                        <input
                          type="text"
                          value={renameDraft}
                          autoFocus
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => commitRename(c.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(c.id);
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Rename "${c.title}"`}
                          className="w-full rounded-lg border border-emerald-500/50 bg-slate-950 px-2.5 py-2 text-sm text-slate-100 focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => onSelect(c.id)}
                          onDoubleClick={() => {
                            setRenameDraft(c.title);
                            setRenamingId(c.id);
                          }}
                          className={cx(
                            "flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-left transition",
                            c.id === activeId
                              ? "bg-slate-800 text-slate-100"
                              : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200",
                          )}
                        >
                          <span className="w-full truncate pr-12 text-sm font-medium">
                            {c.title}
                          </span>
                          <span className="text-[11px] text-slate-600">
                            {timeAgo(c.updatedAt)} ·{" "}
                            {c.messageCount ?? c.messages.length}{" "}
                            {(c.messageCount ?? c.messages.length) === 1
                              ? "msg"
                              : "msgs"}
                          </span>
                        </button>
                      )}
                      {renamingId !== c.id && (
                        <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={() => {
                              setRenameDraft(c.title);
                              setRenamingId(c.id);
                            }}
                            className="rounded-md p-1.5 text-slate-500 transition hover:bg-slate-700 hover:text-slate-200"
                            aria-label={`Rename "${c.title}"`}
                            title="Rename conversation"
                          >
                            <SquarePen className="h-3.5 w-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDelete(c.id)}
                            className="rounded-md p-1.5 text-slate-500 transition hover:bg-slate-700 hover:text-rose-400"
                            aria-label={`Delete "${c.title}"`}
                            title="Delete conversation"
                          >
                            <Trash className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </nav>

        {/* Footer: connection status + settings */}
        <div className="shrink-0 space-y-1 border-t border-slate-800 p-2">
          <div className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-slate-500">
            <span
              className={cx(
                "h-2 w-2 rounded-full",
                health.state === "online"
                  ? "bg-emerald-400"
                  : health.state === "offline"
                    ? "bg-rose-500"
                    : "animate-pulse bg-slate-600",
              )}
              aria-hidden
            />
            {health.state === "online"
              ? "API connected"
              : health.state === "offline"
                ? "API unreachable"
                : "Checking API…"}
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-slate-400 transition hover:bg-slate-800/50 hover:text-slate-200"
          >
            <Settings className="h-4 w-4" aria-hidden />
            Settings
          </button>
        </div>
      </aside>
    </>
  );
}