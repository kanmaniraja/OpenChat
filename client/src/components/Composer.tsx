import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type Ref,
} from "react";
import {
  ArrowUp,
  FileText,
  Globe,
  Image as ImageIcon,
  Paperclip,
  Square,
  X,
} from "lucide-react";
import {
  deleteAttachment,
  uploadFile,
  attachmentUrl,
} from "../lib/api.js";
import type { AttachmentInfo } from "../lib/types.js";
import { cx, formatBytes, uid } from "../lib/utils.js";

export interface ComposerHandle {
  focus: () => void;
}

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: (text: string, attachments: AttachmentInfo[]) => void;
  streaming: boolean;
  onStop: () => void;
  /** Whether a search provider is configured server-side. */
  webSearchReady: boolean;
  /** Whether the user toggled web search on for the next send. */
  webSearchOn: boolean;
  onToggleWebSearch: () => void;
  ref?: Ref<ComposerHandle>;
}

const MAX_TEXTAREA_HEIGHT = 200;
const MAX_FILES = 10;

/** Client-side mirror of the server's allowlist (server still validates). */
const ACCEPT =
  ".txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.log,.yaml,.yml,.xml,.html,.css,.sql,.sh,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.rb,.go,.rs,.java,.c,.h,.cpp,.cs,.php,.swift,.toml,.ini,.pdf,image/png,image/jpeg,image/webp";

/** One chip above the textarea: uploading -> ready | error. */
interface PendingAttachment {
  key: string;
  filename: string;
  size: number;
  mimeType: string;
  kind: "text" | "image";
  progress: number;
  error: string | null;
  /** Set once the server accepted the upload. */
  attachment?: AttachmentInfo;
  /** Object URL for instant image thumbnails (revoked on remove). */
  previewUrl?: string;
}

export default function Composer({
  value,
  onChange,
  onSend,
  streaming,
  onStop,
  webSearchReady,
  webSearchOn,
  onToggleWebSearch,
  ref,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [dragging, setDragging] = useState(false);

  useImperativeHandle(ref, () => ({ focus: () => textareaRef.current?.focus() }), []);

  // Auto-grow up to MAX_TEXTAREA_HEIGHT, then scroll internally.
  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
    element.style.overflowY =
      element.scrollHeight > MAX_TEXTAREA_HEIGHT ? "auto" : "hidden";
  }, [value]);

  /** Upload each file immediately; chips show progress, errors stay removable. */
  const addFiles = (files: FileList | File[]) => {
    const incoming = [...files].slice(0, MAX_FILES);
    if (incoming.length === 0) return;
    for (const file of incoming) {
      const key = uid();
      const isImage = /^image\/(png|jpeg|webp)$/.test(file.type);
      const entry: PendingAttachment = {
        key,
        filename: file.name,
        size: file.size,
        mimeType: file.type || "application/octet-stream",
        kind: isImage ? "image" : "text",
        progress: 0,
        error: null,
        previewUrl: isImage ? URL.createObjectURL(file) : undefined,
      };
      setPending((current) => [...current, entry]);
      uploadFile(file, (fraction) =>
        setPending((current) =>
          current.map((item) =>
            item.key === key ? { ...item, progress: fraction } : item,
          ),
        ),
      )
        .then((attachment) =>
          setPending((current) =>
            current.map((item) =>
              item.key === key ? { ...item, attachment, progress: 1 } : item,
            ),
          ),
        )
        .catch((error: Error) =>
          setPending((current) =>
            current.map((item) =>
              item.key === key ? { ...item, error: error.message } : item,
            ),
          ),
        );
    }
  };

  const removePending = (key: string) => {
    setPending((current) => {
      const target = current.find((item) => item.key === key);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      // Clean up server-side rows for chips removed before sending.
      if (target?.attachment) {
        void deleteAttachment(target.attachment.id).catch(() => {});
      }
      return current.filter((item) => item.key !== key);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (canSend) doSend();
    }
  };

  const canSend = value.trim().length > 0 && !streaming;

  const handleDragOver = (event: DragEvent) => {
    event.preventDefault();
    setDragging(true);
  };
  const handleDragLeave = (event: DragEvent) => {
    // Only clear when leaving the composer box itself, not child elements.
    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
    setDragging(false);
  };
  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) addFiles(event.dataTransfer.files);
  };

  const doSend = () => {
    const attachments = pending
      .map((item) => item.attachment)
      .filter((attachment): attachment is AttachmentInfo => !!attachment);
    // Chips are consumed by this send: clear them (and revoke previews).
    for (const item of pending) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setPending([]);
    onSend(value.trim(), attachments);
  };

  return (
    <div className="relative shrink-0">
      {/* Gentle fade so scrolling text disappears softly behind the composer */}
      <div
        className="pointer-events-none absolute inset-x-0 -top-10 h-10 bg-gradient-to-t from-canvas to-transparent"
        aria-hidden
      />
      <div className="bg-canvas px-3 pb-3 pt-0.5 md:px-4">
        <div className="mx-auto w-full max-w-3xl">
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={cx(
              "rounded-3xl border bg-canvas shadow-sm transition-all duration-150",
              dragging
                ? "border-accent/60 ring-2 ring-accent/25"
                : "border-hairline focus-within:border-accent/40 focus-within:ring-2 focus-within:ring-accent/15",
            )}
          >
            {/* Pending attachment chips (upload progress + remove) */}
            {pending.length > 0 && (
              <div
                className="flex flex-wrap gap-1.5 px-3.5 pt-3"
                aria-label="Pending attachments"
              >
                {pending.map((item) => (
                  <div
                    key={item.key}
                    data-state={item.error ? "error" : item.attachment ? "ready" : "uploading"}
                    data-filename={item.filename}
                    className={cx(
                      "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition",
                      item.error
                        ? "bg-danger-soft text-danger"
                        : "bg-sidebar text-ink-soft",
                    )}
                    title={item.error ?? `${item.filename} (${formatBytes(item.size)})`}
                  >
                    {item.kind === "image" && (item.previewUrl || item.attachment) ? (
                      <img
                        src={item.previewUrl ?? attachmentUrl(item.attachment!.id)}
                        alt=""
                        className="h-5 w-5 rounded-full object-cover"
                      />
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden />
                    )}
                    <span className="max-w-40 truncate">{item.filename}</span>
                    <span className="text-ink-faint">{formatBytes(item.size)}</span>
                    {item.error ? (
                      <span className="max-w-32 truncate" title={item.error}>
                        {item.error}
                      </span>
                    ) : item.attachment ? (
                      <ImageIcon className="h-3 w-3 text-accent" aria-hidden />
                    ) : (
                      <span
                        className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-faint"
                        aria-hidden
                      />
                    )}
                    {!item.attachment && !item.error && (
                      <span className="text-ink-faint">{Math.round(item.progress * 100)}%</span>
                    )}
                    <button
                      type="button"
                      onClick={() => removePending(item.key)}
                      aria-label={`Remove ${item.filename}`}
                      className="rounded-full p-0.5 text-ink-faint transition hover:bg-row-hover hover:text-ink"
                    >
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              onKeyDown={handleKeyDown}
              rows={1}
              aria-label="Message"
              placeholder="Message OpenChat…  (Enter to send, Shift+Enter for a new line)"
              className="block w-full resize-none bg-transparent px-4 pt-3 text-[15px] text-ink placeholder:text-ink-faint focus:outline-none"
            />

            <div className="flex items-center gap-1 px-2.5 pb-2.5">
              <button
                type="button"
                onClick={webSearchReady ? onToggleWebSearch : undefined}
                disabled={!webSearchReady}
                title={
                  webSearchReady
                    ? webSearchOn
                      ? "Web search ON — the next message searches the web for sources"
                      : "Search the web before replying"
                    : "Web search not configured — open Settings"
                }
                aria-label="Toggle web search"
                aria-pressed={webSearchOn}
                className={cx(
                  "rounded-full p-2 transition",
                  !webSearchReady
                    ? "cursor-not-allowed text-ink-faint/50"
                    : webSearchOn
                      ? "bg-accent-soft text-accent hover:bg-accent-soft/70"
                      : "text-ink-faint hover:bg-row-hover hover:text-ink",
                )}
              >
                <Globe className="h-4 w-4" aria-hidden />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPT}
                className="hidden"
                aria-label="Attach files"
                onChange={(event) => {
                  if (event.target.files) addFiles(event.target.files);
                  event.target.value = ""; // allow re-picking the same file
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach files (or drag & drop onto the composer)"
                aria-label="Attach files"
                className="rounded-full p-2 text-ink-faint transition hover:bg-row-hover hover:text-ink"
              >
                <Paperclip className="h-4 w-4" aria-hidden />
              </button>

              <span className="ml-2 hidden text-[11px] text-ink-faint sm:inline">
                Enter to send · Shift+Enter for a new line
              </span>

              <div className="ml-auto">
                {streaming ? (
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="Stop generating"
                    title="Stop generating"
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-danger-soft text-danger transition hover:opacity-80"
                  >
                    <Square className="h-3 w-3 fill-current" aria-hidden />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => canSend && doSend()}
                    disabled={!canSend}
                    aria-label="Send message"
                    title="Send message"
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-solid text-on-accent transition hover:bg-accent-solid-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowUp className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}