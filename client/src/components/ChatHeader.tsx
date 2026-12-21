import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Menu, Plus, SquarePen } from "lucide-react";
import { PROVIDER_TYPE_LABELS, type ProviderType } from "../lib/providers.js";
import { cx } from "../lib/utils.js";

export interface ModelGroup {
  id: string;
  label: string;
  type: ProviderType;
  models: string[];
}

interface ModelDropdownProps {
  groups: ModelGroup[];
  providerId: string | null;
  model: string | null;
  onSetModel: (groupId: string, model: string) => void;
  onOpenSettings: () => void;
}

/** Provider/model picker for the chat header, grouped by enabled provider. */
function ModelDropdown({
  groups,
  providerId,
  model,
  onSetModel,
  onOpenSettings,
}: ModelDropdownProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeGroup = groups.find((group) => group.id === providerId);
  const buttonLabel =
    groups.length === 0
      ? "Set up providers…"
      : providerId && model && activeGroup
        ? `${activeGroup.label} · ${model}`
        : "Select model…";

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() =>
          groups.length === 0 ? onOpenSettings() : setOpen((value) => !value)
        }
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex max-w-[240px] items-center gap-1 rounded-full border border-hairline bg-canvas px-3 py-1.5 text-xs text-ink-soft transition hover:border-ink-faint hover:text-ink"
      >
        <span className="truncate">{buttonLabel}</span>
        {groups.length > 0 && (
          <ChevronDown
            className={cx(
              "h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform duration-150",
              open && "rotate-180",
            )}
            aria-hidden
          />
        )}
      </button>

      {open && groups.length > 0 && (
        <div
          role="listbox"
          aria-label="Model"
          className="absolute left-0 z-50 mt-2 max-h-80 w-72 overflow-y-auto rounded-2xl border border-hairline bg-canvas py-1.5 shadow-xl"
        >
          {groups.map((group) => (
            <div key={group.id}>
              <div className="flex items-baseline gap-1.5 px-3.5 pb-1 pt-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                  {group.label}
                </span>
                <span className="text-[10px] text-ink-faint/70">
                  {PROVIDER_TYPE_LABELS[group.type]}
                </span>
              </div>
              {group.models.length === 0 ? (
                <p className="px-3.5 py-1.5 text-xs text-ink-faint">
                  No models cached — test this provider in Settings.
                </p>
              ) : (
                group.models.map((modelName) => {
                  const selected = group.id === providerId && modelName === model;
                  return (
                    <button
                      key={`${group.id}:${modelName}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSetModel(group.id, modelName);
                        setOpen(false);
                      }}
                      className={cx(
                        "mx-1.5 flex w-[calc(100%-0.75rem)] items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition",
                        selected
                          ? "text-accent"
                          : "text-ink-soft hover:bg-row-hover hover:text-ink",
                      )}
                    >
                      <Check
                        className={cx(
                          "h-3.5 w-3.5 shrink-0",
                          selected ? "opacity-100" : "opacity-0",
                        )}
                        aria-hidden
                      />
                      <span className="truncate">{modelName}</span>
                    </button>
                  );
                })
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface ChatHeaderProps {
  title: string;
  groups: ModelGroup[];
  providerId: string | null;
  model: string | null;
  hasSystemPrompt: boolean;
  onToggleSidebar: () => void;
  onSetModel: (groupId: string, model: string) => void;
  onEditSystemPrompt: () => void;
  onOpenSettings: () => void;
  onNewChat: () => void;
}

export default function ChatHeader({
  title,
  groups,
  providerId,
  model,
  hasSystemPrompt,
  onToggleSidebar,
  onSetModel,
  onEditSystemPrompt,
  onOpenSettings,
  onNewChat,
}: ChatHeaderProps) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-hairline bg-canvas/85 px-3 backdrop-blur-md">
      <button
        type="button"
        onClick={onToggleSidebar}
        aria-label="Toggle sidebar"
        title="Toggle sidebar"
        className="rounded-full p-1.5 text-ink-soft transition hover:bg-row-hover hover:text-ink"
      >
        <Menu className="h-4 w-4" aria-hidden />
      </button>

      <ModelDropdown
        groups={groups}
        providerId={providerId}
        model={model}
        onSetModel={onSetModel}
        onOpenSettings={onOpenSettings}
      />

      <h1
        className="min-w-0 flex-1 truncate px-1 text-sm font-medium text-ink-soft"
        title={title}
      >
        {title}
      </h1>

      <button
        type="button"
        onClick={onEditSystemPrompt}
        aria-label="Edit system prompt"
        title="Edit system prompt"
        className="relative rounded-full p-1.5 text-ink-soft transition hover:bg-row-hover hover:text-ink"
      >
        <SquarePen className="h-4 w-4" aria-hidden />
        {hasSystemPrompt && (
          <span
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent"
            aria-hidden
          />
        )}
      </button>

      <button
        type="button"
        onClick={onNewChat}
        aria-label="New chat"
        title="New chat"
        className="rounded-full p-1.5 text-ink-soft transition hover:bg-row-hover hover:text-ink md:hidden"
      >
        <Plus className="h-4 w-4" aria-hidden />
      </button>
    </header>
  );
}