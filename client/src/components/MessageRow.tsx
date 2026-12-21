import { useState, type ReactNode } from "react";
import { Bot, Check, Copy, Globe, Pencil, RotateCcw } from "lucide-react";
import { Markdown } from "../lib/markdown.js";
import type { ChatMessage } from "../lib/types.js";
import { copyText, cx } from "../lib/utils.js";
import AttachmentView from "./AttachmentView.js";
import SearchSources from "./SearchSources.js";

/** Hover action bar: low-contrast icons that fade in below a message. */
function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
      {children}
    </div>
  );
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="rounded-full p-1.5 text-ink-faint transition hover:bg-row-hover hover:text-ink"
    >
      {children}
    </button>
  );
}

function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <ActionButton
      label={copied ? "Copied" : "Copy message"}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (ok) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }
        });
      }}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden />
      )}
    </ActionButton>
  );
}

/** Calm pulsing dots while the first tokens are in flight. */
function TypingDots() {
  return (
    <div className="flex items-center gap-1 py-2" aria-label="Generating">
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-faint"
          style={{ animationDelay: `${index * 0.2}s` }}
        />
      ))}
    </div>
  );
}

function SearchingWeb() {
  return (
    <div
      className="flex items-center gap-2 py-2 text-xs text-ink-soft"
      aria-label="Searching web"
    >
      <Globe className="h-3.5 w-3.5 animate-pulse text-accent" aria-hidden />
      Searching web…
    </div>
  );
}

export interface MessageRowProps {
  message: ChatMessage;
  /** True while this assistant message is actively receiving stream chunks. */
  isStreaming: boolean;
  /** True while the server is still running the web search (pre-tokens). */
  searchingWeb?: boolean;
  /** Provider/model label shown above assistant messages. */
  modelLabel?: string;
  onEdit?: (id: string) => void;
  onRegenerate?: (id: string) => void;
}

export default function MessageRow({
  message,
  isStreaming,
  searchingWeb,
  modelLabel,
  onEdit,
  onRegenerate,
}: MessageRowProps) {
  if (message.role === "user") {
    return (
      <div className="group flex justify-end">
        <div className="relative max-w-[85%]">
          <div className="whitespace-pre-wrap break-words rounded-3xl bg-usermsg px-4 py-2.5 text-[15px] leading-relaxed text-ink">
            {message.content}
            {message.attachments && message.attachments.length > 0 && (
              <AttachmentView attachments={message.attachments} />
            )}
          </div>
          <ActionBar>
            <CopyMessageButton text={message.content} />
            {onEdit && (
              <ActionButton label="Edit & resend" onClick={() => onEdit(message.id)}>
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </ActionButton>
            )}
          </ActionBar>
        </div>
      </div>
    );
  }

  const label =
    message.stopped && message.content
      ? `${modelLabel ?? "assistant"} · stopped`
      : modelLabel;

  return (
    <div className="group flex gap-3">
      <div
        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"
        aria-hidden
      >
        <Bot className="h-4 w-4" />
      </div>
      <div className="relative min-w-0 flex-1">
        {label && (
          <div className="mb-1 text-[11px] text-ink-faint">{label}</div>
        )}

        {message.content === "" && isStreaming ? (
          searchingWeb ? (
            <SearchingWeb />
          ) : (
            <TypingDots />
          )
        ) : (
          <>
            {message.content !== "" && <Markdown content={message.content} />}
            {message.error && (
              <div className="mt-2 rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger">
                <span className="font-semibold">Stream error:</span>{" "}
                {message.error}
              </div>
            )}
            {message.searchSources && message.searchSources.length > 0 && (
              <SearchSources sources={message.searchSources} />
            )}
            <ActionBar>
              <CopyMessageButton text={message.content} />
              {onRegenerate && !isStreaming && (
                <ActionButton
                  label="Regenerate"
                  onClick={() => onRegenerate(message.id)}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                </ActionButton>
              )}
            </ActionBar>
          </>
        )}
      </div>
    </div>
  );
}