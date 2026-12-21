import { useState, type ReactNode } from "react";
import { Bot, Check, Copy, Globe, Pencil, RotateCcw } from "lucide-react";
import { Markdown } from "../lib/markdown.js";
import type { ChatMessage } from "../lib/types.js";
import { copyText, cx } from "../lib/utils.js";
import AttachmentView from "./AttachmentView.js";
import SearchSources from "./SearchSources.js";

const toolbarClass =
  "absolute -top-3.5 z-10 flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-900 p-0.5 opacity-0 shadow-lg transition group-hover:opacity-100 focus-within:opacity-100";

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
      className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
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
        <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden />
      )}
    </ActionButton>
  );
}

function TypingDots() {
  return (
    <div className="flex items-center gap-1 py-1.5" aria-label="Generating">
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-500"
          style={{ animationDelay: `${index * 0.15}s` }}
        />
      ))}
    </div>
  );
}

function SearchingWeb() {
  return (
    <div
      className="flex items-center gap-2 py-1.5 text-xs text-slate-400"
      aria-label="Searching web"
    >
      <Globe className="h-3.5 w-3.5 animate-pulse text-emerald-400" aria-hidden />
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
          <div className={cx(toolbarClass, "right-0")}>
            <CopyMessageButton text={message.content} />
            {onEdit && (
              <ActionButton
                label="Edit & resend"
                onClick={() => onEdit(message.id)}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </ActionButton>
            )}
          </div>
          <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-emerald-600/15 px-4 py-2.5 text-sm text-slate-100 ring-1 ring-emerald-500/20">
            {message.content}
            {message.attachments && message.attachments.length > 0 && (
              <AttachmentView attachments={message.attachments} />
            )}
          </div>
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
        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-800 ring-1 ring-slate-700"
        aria-hidden
      >
        <Bot className="h-4 w-4 text-emerald-400" />
      </div>
      <div className="relative min-w-0 flex-1">
        <div className={cx(toolbarClass, "left-0")}>
          <CopyMessageButton text={message.content} />
          {onRegenerate && !isStreaming && (
            <ActionButton
              label="Regenerate"
              onClick={() => onRegenerate(message.id)}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            </ActionButton>
          )}
        </div>

        {label && (
          <div className="mb-1 text-[11px] text-slate-600">{label}</div>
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
              <div className="mt-2 rounded-lg border border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
                <span className="font-semibold">Stream error:</span>{" "}
                {message.error}
              </div>
            )}
            {message.searchSources && message.searchSources.length > 0 && (
              <SearchSources sources={message.searchSources} />
            )}
          </>
        )}
      </div>
    </div>
  );
}
