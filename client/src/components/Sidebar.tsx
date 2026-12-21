import { useMemo, useState } from "react";
import {
  MessageSquare,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash,
  X,
} from "lucide-react";
import type { Conversation } from "../lib/types.js";
import { useTheme } from "../lib/theme.js";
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
  const { theme, toggle } = useTheme();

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
          "fixed inset-0 z-30 bg-black/50 transition-opacity duration-200 md:hidden",
          open ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onClick={onToggle}
        aria-hidden
      />

      <aside
        className={cx(
          "fixed inset-y-0 left-0 z-40 flex w-[260px] max-w-[85vw] flex-col border-r border-hairline bg-sidebar transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)]",
          "md:static md:z-auto md:shrink-0 md:translate-x-0 md:transition-none",
          open
            ? "translate-x-0"
            : "pointer-events-none -translate-x-full md:hidden",
        )}
        aria-label="Conversations"
      >
        {/* Brand + collapse toggle */}
        <div className="flex h-14 shrink-0 items-center gap-2 px-4">
          <span
            className="flex h-6 w-6 items-center justify-center rounded-lg bg-accent-soft text-accent"
            aria-hidden
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden />
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-ink">
            OpenChat
          </span>
          <button
            type="button"
            onClick={onToggle}
            className="ml-auto rounded-full p-1.5 text-ink-faint transition hover:bg-row-hover hover:text-ink"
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
        <div className="space-y-2.5 px-3 pb-3">
          <button
            type="button"
            onClick={onNewChat}
            className="flex w-full items-center justify-center gap-1.5 rounded-full bg-accent-solid px-3 py-2 text-sm font-medium text-on-accent transition hover:bg-accent-solid-hover"
          >
            <Plus className="h-4 w-4" aria-hidden />
            New Chat
          </button>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search conversations…"
              aria-label="Search conversations"
              className="w-full rounded-full border border-hairline bg-canvas py-1.5 pl-8 pr-3 text-sm text-ink transition placeholder:text-ink-faint focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/15"
            />
          </div>
        </div>

        {/* Conversation list, grouped by day */}
        <nav
          className="flex-1 overflow-y-auto px-2 pb-2"
          aria-label="Past conversations"
        >
          {conversations.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-ink-faint">
              {query.trim()
                ? "No conversations match your search."
                : "No conversations yet."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.label} className="mb-1">
                <h3 className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                  {group.label}
                </h3>
                <ul className="space-y-px">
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
                          className="w-full rounded-lg border border-accent/50 bg-canvas px-2.5 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/15"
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
                            "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition",
                            c.id === activeId
                              ? "bg-accent-soft text-ink"
                              : "text-ink-soft hover:bg-row-hover hover:text-ink",
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate pr-14 text-sm">
                            {c.title}
                          </span>
                          <span className="shrink-0 text-[11px] text-ink-faint group-hover:opacity-0">
                            {timeAgo(c.updatedAt)}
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
                            className="rounded-md p-1.5 text-ink-faint transition hover:bg-row-hover hover:text-ink"
                            aria-label={`Rename "${c.title}"`}
                            title="Rename conversation"
                          >
                            <SquarePen className="h-3.5 w-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDelete(c.id)}
                            className="rounded-md p-1.5 text-ink-faint transition hover:bg-row-hover hover:text-danger"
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

        {/* Footer: theme toggle, settings, connection status */}
        <div className="shrink-0 space-y-0.5 border-t border-hairline p-2">
          <button
            type="button"
            onClick={toggle}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-ink-soft transition hover:bg-row-hover hover:text-ink"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" aria-hidden />
            ) : (
              <Moon className="h-4 w-4" aria-hidden />
            )}
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-ink-soft transition hover:bg-row-hover hover:text-ink"
          >
            <Settings className="h-4 w-4" aria-hidden />
            Settings
          </button>
          <div className="flex items-center gap-2 px-2.5 py-1.5 text-[11px] text-ink-faint">
            <span
              className={cx(
                "h-1.5 w-1.5 rounded-full",
                health.state === "online"
                  ? "bg-emerald-500"
                  : health.state === "offline"
                    ? "bg-danger"
                    : "animate-pulse bg-ink-faint",
              )}
              aria-hidden
            />
            {health.state === "online"
              ? "API connected"
              : health.state === "offline"
                ? "API unreachable"
                : "Checking API…"}
          </div>
        </div>
      </aside>
    </>
  );
}