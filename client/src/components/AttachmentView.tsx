import { useEffect, useState } from "react";
import { ExternalLink, FileText, X } from "lucide-react";
import { attachmentUrl } from "../lib/api.js";
import type { AttachmentInfo } from "../lib/types.js";
import { cx, formatBytes } from "../lib/utils.js";

/**
 * Attachment chips rendered inside a sent user message bubble. Images show a
 * thumbnail that opens a lightbox; documents open their extracted text
 * (text/plain) in a new tab.
 */
export default function AttachmentView({
  attachments,
}: {
  attachments: AttachmentInfo[];
}) {
  const [lightbox, setLightbox] = useState<AttachmentInfo | null>(null);

  // Close the lightbox on Escape.
  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightbox]);

  if (attachments.length === 0) return null;

  return (
    <>
      <div
        className="mt-2 flex flex-wrap gap-1.5"
        aria-label="Attached files"
      >
        {attachments.map((attachment) =>
          attachment.kind === "image" ? (
            <button
              key={attachment.id}
              type="button"
              onClick={() => setLightbox(attachment)}
              className="group/img relative overflow-hidden rounded-xl ring-1 ring-hairline transition hover:ring-accent/60"
              title={`${attachment.filename} (${formatBytes(attachment.size)}) — click to preview`}
              aria-label={`Preview ${attachment.filename}`}
            >
              <img
                src={attachmentUrl(attachment.id)}
                alt={attachment.filename}
                loading="lazy"
                className="h-20 w-20 object-cover"
              />
              <span className="absolute inset-x-0 bottom-0 truncate bg-[var(--oc-overlay)] px-1 text-[10px] text-white">
                {attachment.filename}
              </span>
            </button>
          ) : (
            <a
              key={attachment.id}
              href={attachmentUrl(attachment.id)}
              target="_blank"
              rel="noopener noreferrer"
              className={cx(
                "flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 text-xs text-ink-soft",
                "transition hover:border-ink-faint hover:text-ink",
              )}
              title={`${attachment.filename} (${formatBytes(attachment.size)}) — open extracted text`}
            >
              <FileText className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden />
              <span className="max-w-40 truncate">{attachment.filename}</span>
              <span className="text-ink-faint">{formatBytes(attachment.size)}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-ink-faint" aria-hidden />
            </a>
          ),
        )}
      </div>

      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setLightbox(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`Preview of ${lightbox.filename}`}
        >
          <button
            type="button"
            onClick={() => setLightbox(null)}
            aria-label="Close preview"
            className="absolute right-4 top-4 rounded-full p-2 text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
          <figure className="max-h-full max-w-4xl" onClick={(event) => event.stopPropagation()}>
            <img
              src={attachmentUrl(lightbox.id)}
              alt={lightbox.filename}
              className="max-h-[85vh] rounded-xl object-contain shadow-2xl"
            />
            <figcaption className="mt-2 text-center text-xs text-slate-400">
              {lightbox.filename} · {formatBytes(lightbox.size)}
            </figcaption>
          </figure>
        </div>
      )}
    </>
  );
}